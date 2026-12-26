"""M2.1c-0: read-only inventory of an offline PixOwO device directory (Python 3.11+)."""

import argparse
from collections import Counter
from contextlib import closing
import json
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import sqlite3
import stat
import sys

TABLES = {
    'artworks': 'id pixiv_id author_id local_path page_count',
    'images': 'id artwork_id page path',
    'authors': 'id pixiv_user_id',
    'tags': 'id name translated_name',
    'artwork_tags': 'artwork_id tag_id',
    'favorites': 'id name',
    'favorite_artworks': 'favorite_id artwork_id',
}
TASKS = ('bookmark_subs', 'download_queue', 'sub_downloads')
ASSETS = {
    'thumbnails': r'(local-\d+|-?\d+)\.jpg',
    'raw': r'(-?\d+)\.json',
    'metadata': r'(-?\d+)\.json',
    'avatars': r'(\d+)\.(?:png|jpg|jpeg|webp)',
}


def inspect_path(path):
    """Walk components without following symlinks or Windows junctions."""
    for part in [*reversed(path.parents), path]:
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f'路径包含链接或重解析点：{part}')
    return info


def exists(path):
    try:
        path.lstat()
        return True
    except FileNotFoundError:
        return False


def fingerprint(db):
    for suffix in ('-wal', '-shm', '-journal'):
        if exists(db.with_name(db.name + suffix)):
            raise ValueError(f'发现 {suffix}，请关闭程序并使用完整的静止副本，勿手动删除日志')
    info = inspect_path(db)
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise ValueError('library.db 缺失、为空或文件类型异常')
    return info.st_ino, info.st_size, info.st_mtime_ns


def classify(root, raw):
    if not isinstance(raw, str) or not raw.strip() or '\0' in raw:
        return 'invalid', None
    win = PureWindowsPath(raw)
    if raw.startswith(('\\\\', '//')) or '..' in win.parts:
        return 'unsafe', None
    if win.drive and not win.is_absolute():
        return 'unsafe', None
    for part in win.parts[1 if win.anchor else 0:]:
        if (part.casefold() == '.pixowo' or part.endswith((' ', '.'))
                or re.search(r'[<>:"|?*\x00-\x1f]', part)
                or re.fullmatch(r'(?i)(con|aux|prn|nul|com\d|lpt\d)(\..*)?', part)):
            return 'unsafe', None
    path = Path(raw)
    if not path.is_absolute():
        return 'ambiguous_relative', None
    if not path.is_relative_to(root):
        return 'external', None  # Never probe arbitrary external paths from a DB.
    try:
        info = inspect_path(path)
    except FileNotFoundError:
        return 'missing', None
    except ValueError:
        return 'unsafe', None
    except OSError:
        return 'unreadable', None
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        return 'invalid_file', None
    return 'ok', path.relative_to(root).as_posix()


def inventory(conn, root, issue):
    if conn.execute('PRAGMA quick_check(1)').fetchone() != ('ok',):
        raise ValueError('数据库 quick_check 未通过')
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
    for table, required in TABLES.items():
        columns = {row[1] for row in conn.execute('SELECT * FROM pragma_table_info(?)', (table,))}
        if table not in tables or not set(required.split()) <= columns:
            raise ValueError(f'缺失或不兼容的表结构：{table}')
    counts = {t: conn.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0]
              for t in (*TABLES, *TASKS) if t in tables}
    for table, row, parent, _ in conn.execute('PRAGMA foreign_key_check'):
        issue('foreign_key', table=table, row=row, parent=parent)
    # Some legacy databases never declared all foreign keys.
    for table, column, parent in (
        ('artworks', 'author_id', 'authors'), ('artwork_tags', 'artwork_id', 'artworks'),
        ('artwork_tags', 'tag_id', 'tags'), ('favorite_artworks', 'favorite_id', 'favorites'),
        ('favorite_artworks', 'artwork_id', 'artworks'),
    ):
        sql = f'''SELECT DISTINCT s.{column} FROM {table} s LEFT JOIN {parent} p
                  ON p.id=s.{column} WHERE s.{column} IS NOT NULL AND p.id IS NULL'''
        for key, in conn.execute(sql):
            issue('orphan_reference', table=table, column=column, key=key)
    for work, page in conn.execute('SELECT artwork_id,page FROM images GROUP BY artwork_id,page HAVING count(*)>1'):
        issue('duplicate_page', artwork_id=work, page=page)
    for row, in conn.execute('SELECT i.id FROM images i LEFT JOIN artworks a ON a.id=i.artwork_id WHERE a.id IS NULL'):
        issue('orphan_image', row=row)
    for pid, in conn.execute('SELECT pixiv_id FROM artworks GROUP BY pixiv_id HAVING count(*)>1'):
        issue('duplicate_work', pixiv_id=pid)
    ids = {r[0] for r in conn.execute('SELECT pixiv_id FROM artworks')}
    authors = {r[0] for r in conn.execute('SELECT pixiv_user_id FROM authors')}
    paths = {'images': Counter(), 'covers': Counter()}
    owners = {}
    external = Counter()
    for source, sql in (
        ('images', 'SELECT artwork_id,page,path FROM images'),
        ('covers', 'SELECT id,NULL,local_path FROM artworks WHERE local_path IS NOT NULL'),
    ):
        for work, page, raw in conn.execute(sql):
            code, rel = classify(root, raw)
            paths[source][code] += 1
            if code != 'ok':
                issue(code, source=source, artwork_id=work, page=page, path=raw)
                if code == 'external':
                    external[str(Path(raw).parent)] += 1
                continue
            first = owners.setdefault(rel.casefold(), (work, page, rel))
            if first[0] != work or first[2] != rel or (source == 'images' and first[1] != page):
                issue('path_collision', artwork_id=work, page=page, relative=rel, first=first)
    empty = 0
    for work, expected, actual, low, high in conn.execute('''
            SELECT a.id,a.page_count,count(i.id),min(i.page),max(i.page)
            FROM artworks a LEFT JOIN images i ON i.artwork_id=a.id GROUP BY a.id'''):
        if not actual:
            empty += 1
        elif low != 0 or high != actual - 1 or (expected and actual != expected):
            issue('page_gap', artwork_id=work, expected=expected, actual=actual)
    return dict(tables=counts, paths=paths, external_groups=external, works_without_pages=empty,
                local_works=sum(pid < 0 for pid in ids), indexes=conn.execute(
                    "SELECT count(*) FROM sqlite_schema WHERE type='index'").fetchone()[0]), ids, authors


def resources(data, ids, authors, issue):
    result = {}
    for name, pattern in ASSETS.items():
        folder = data / name
        record = result[name] = dict(matched=0, unassigned=0, bytes=0)
        if not exists(folder):
            continue
        inspect_path(folder)
        for path in folder.iterdir():
            match = re.fullmatch(pattern, path.name, re.I)
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                issue('unsafe_asset', path=str(path))
                continue
            record['bytes'] += info.st_size
            if not info.st_size:
                issue('empty_asset', path=str(path))
            if not match or int(match[1].lower().replace('local-', '-')) not in (authors if name == 'avatars' else ids):
                record['unassigned'] += 1
                issue('unassigned_asset', path=str(path))
            else:
                record['matched'] += 1
    return result


def preflight(data, root=None):
    data = Path(data).absolute()
    inspect_path(data)
    db = data / 'library.db'
    before = fingerprint(db)
    if root is None:
        settings = data / 'settings.json'
        inspect_path(settings)
        root = json.loads(settings.read_text(encoding='utf-8-sig')).get('image_source_dir')
    if not root or not Path(root).is_absolute():
        raise ValueError('请明确指定图片根目录的绝对路径')
    root = Path(root)
    if str(root).startswith(('\\\\', '//')) or '.pixowo' in (part.casefold() for part in root.parts):
        raise ValueError('预检只支持本地图片根目录，不能选取网络路径或图库内部目录')
    if '..' in root.parts or not stat.S_ISDIR(inspect_path(root).st_mode):
        raise ValueError('图片根目录不可用')
    if data.is_relative_to(root):
        raise ValueError('图片根目录包含设备数据，需先分离账号和设备目录')
    issues = []
    def issue(code, **details):
        issues.append(dict(code=code, **details))

    if exists(root / '.pixowo'):
        issue('existing_target')
    for parent in root.parents:
        if exists(parent / '.pixowo'):
            issue('nested_root', parent=str(parent))
    if not os.access(root, os.W_OK):
        issue('target_not_writable')
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro&immutable=1', uri=True)) as conn:
        conn.execute('PRAGMA query_only=ON')
        conn.execute('PRAGMA trusted_schema=OFF')
        conn.execute('PRAGMA temp_store=MEMORY')
        report, ids, authors = inventory(conn, root, issue)
    assets = resources(data, ids, authors, issue)
    # Budget a full DB each for the recovery snapshot, task copy and target DB.
    # All candidate assets count towards space even if ownership needs review.
    volumes = {}
    for path, size in [(data, 2 * before[1]), (root, before[1] + sum(a['bytes'] for a in assets.values()))]:
        entry = volumes.setdefault(str(path.stat().st_dev), dict(paths=[], estimated_bytes=0,
                                                                  free_bytes=shutil.disk_usage(path).free))
        entry['paths'].append(str(path))
        entry['estimated_bytes'] += size
    for volume in volumes.values():
        if volume['estimated_bytes'] > volume['free_bytes']:
            issue('insufficient_space', paths=volume['paths'])
    if fingerprint(db) != before:
        raise ValueError('预检期间数据库发生变化，请在停写后重试')
    return dict(status='review' if issues else 'clean', root=str(root), **report, assets=assets,
                volumes=list(volumes.values()), counts=Counter(i['code'] for i in issues), issues=issues)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('data', type=Path, help='包含 library.db 的设备数据目录')
    parser.add_argument('--root', type=Path, help='显式指定图片根目录，默认读取设置')
    args = parser.parse_args()
    try:
        result = preflight(args.data, args.root)
    except (OSError, ValueError, sqlite3.Error, TypeError, AttributeError) as error:
        result = dict(status='blocked', error=str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2, default=str))
    sys.exit({'clean': 0, 'review': 1, 'blocked': 2}[result['status']])
