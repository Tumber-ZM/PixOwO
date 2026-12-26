//! Offline M2.1c-3. Never publish, register or start jobs from a staged database.
use super::{
    media::MediaRoot,
    probe::{self, entry, Probe},
};
use crate::{
    db::{access::open_probe, schema},
    error::{AppError, AppResult},
    migration::{snapshot_database, validate_database},
    platform::paths::DevicePaths,
};
use rusqlite::{params_from_iter, types::Value, Connection};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
};
use tempfile::TempDir;
use uuid::Uuid;

pub(super) fn init_portable(tx: &Connection) -> AppResult<()> {
    tx.execute_batch(schema::SCHEMA_SQL)?;
    tx.execute_batch("DROP TABLE muted_tags; DROP TABLE muted_users; DROP TABLE bookmark_subs; DROP TABLE download_queue;")?;
    Ok(())
}

pub(super) fn write_manifest(internal: &Path, id: Uuid, name: &str) -> AppResult<()> {
    let manifest = serde_json::json!({"format":"pixowo-library","format_version":1,"library_id":id,"name":name.trim()});
    fs::write(internal.join("library.json"), manifest.to_string())?;
    Ok(())
}

pub(super) const TABLES: [&str; 7] = [
    "authors",
    "artworks",
    "images",
    "tags",
    "artwork_tags",
    "favorites",
    "favorite_artworks",
];

pub(crate) struct Stage {
    pub dir: TempDir,
    pub counts: HashMap<String, usize>,
    pub assets: HashMap<String, usize>,
    pub unassigned: Vec<PathBuf>,
    pub missing: Vec<String>,
}

pub(crate) fn hash(path: &Path) -> AppResult<String> {
    let mut digest = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

pub(crate) fn offline(path: &Path) -> AppResult<fs::Metadata> {
    for suffix in ["library.db-wal", "library.db-shm", "library.db-journal"] {
        if entry(&path.with_file_name(suffix))?.is_some() {
            return Err(AppError::invalid("请关闭旧库，保留日志并使用完整静止副本"));
        }
    }
    entry(path)?
        .filter(|m| m.is_file() && m.len() > 0)
        .ok_or_else(|| AppError::invalid("缺少旧库"))
}

fn ids(db: &Connection, sql: &str) -> AppResult<HashSet<i64>> {
    let mut stmt = db.prepare(sql)?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn asset_id(file: &Path, folder: &str) -> Option<i64> {
    let ext = file.extension()?.to_str()?.to_ascii_lowercase();
    let stem = file.file_stem()?.to_str()?;
    let digits = stem
        .strip_prefix("local-")
        .or_else(|| stem.strip_prefix('-'))
        .unwrap_or(stem);
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    match folder {
        "avatars" if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") => {
            stem.parse::<i64>().ok().filter(|n| *n > 0)
        }
        "thumbnails" if ext == "jpg" => match stem.strip_prefix("local-") {
            Some(id) => id.parse::<i64>().ok().filter(|n| *n > 0)?.checked_neg(),
            None => stem.parse().ok(),
        },
        "raw" | "metadata" if ext == "json" => stem.parse().ok(),
        _ => None,
    }
}

fn assets(stage: &mut Stage, src: &Connection, device: &DevicePaths) -> AppResult<()> {
    let works = ids(src, "SELECT pixiv_id FROM artworks")?;
    let authors = ids(src, "SELECT pixiv_user_id FROM authors")?;
    for folder in ["thumbnails", "avatars", "raw", "metadata"] {
        let from = device.0.join(folder);
        let to = stage.dir.path().join(".pixowo").join(folder);
        fs::create_dir(&to)?;
        let count = stage.assets.entry(folder.into()).or_default();
        if entry(&from)?.is_none() {
            continue;
        }
        let allowed = if folder == "avatars" {
            &authors
        } else {
            &works
        };
        let mut names = HashSet::new();
        for item in fs::read_dir(from)? {
            let file = item?.path();
            if !entry(&file)?.is_some_and(|m| m.is_file() && m.len() > 0) {
                return Err(AppError::invalid("图库资源为空或类型异常"));
            }
            if !asset_id(&file, folder).is_some_and(|id| allowed.contains(&id)) {
                stage.unassigned.push(file);
                continue;
            }
            let name = file.file_name().unwrap();
            if !names.insert(name.to_string_lossy().to_lowercase()) {
                return Err(AppError::invalid("资源文件名冲突"));
            }
            let dest = to.join(name);
            let expected = hash(&file)?;
            fs::copy(&file, &dest)?;
            if hash(&dest)? != expected {
                return Err(AppError::invalid("资源复制校验失败"));
            }
            *count += 1;
        }
    }
    Ok(())
}

// Use the app's own schema and column names. Never transfer legacy triggers, free pages or device data.
fn copy_table(src: &Connection, dst: &Connection, table: &str) -> AppResult<usize> {
    let cols = schema::table_columns(dst, table)?;
    let old = schema::table_columns(src, table)?;
    if old.len() != cols.len() || !cols.iter().all(|name| old.contains(name)) {
        return Err(AppError::invalid(format!(
            "旧表 {table} 字段不兼容，请先检查旧库版本"
        )));
    }
    let fields = cols.join(",");
    let values = vec!["?"; cols.len()].join(",");
    let mut read = src.prepare(&format!("SELECT {fields} FROM {table}"))?;
    let mut write = dst.prepare(&format!("INSERT INTO {table}({fields}) VALUES({values})"))?;
    let mut rows = read.query([])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let data = (0..cols.len())
            .map(|i| row.get::<_, Value>(i))
            .collect::<Result<Vec<_>, _>>()?;
        count += write.execute(params_from_iter(data))?;
    }
    Ok(count)
}

fn rebase(
    src: &Connection,
    db: &Connection,
    root: &Path,
    missing: &mut Vec<String>,
) -> AppResult<()> {
    let media = MediaRoot::new(root)?;
    let mut seen = HashMap::new();
    let mut pages = HashSet::new();
    let queries = [
        ("images","path","SELECT id,artwork_id,page,path,sha256 FROM images ORDER BY id"),
        ("artworks","local_path","SELECT id,id,NULL,local_path,NULL FROM artworks WHERE local_path IS NOT NULL ORDER BY id")
    ];
    for (table, column, sql) in queries {
        let mut read = src.prepare(sql)?;
        let mut update = db.prepare(&format!("UPDATE {table} SET {column}=?1 WHERE id=?2"))?;
        let mut rows = read.query([])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let work: i64 = row.get(1)?;
            let page: Option<i64> = row.get(2)?;
            if let Some(p) = page {
                if p < 0 || !pages.insert((work, p)) {
                    return Err(AppError::invalid("作品页码异常或重复"));
                }
            }
            let raw: String = row.get(3)?;
            let path = Path::new(&raw);
            if !path.is_absolute() || raw.starts_with("\\\\") || raw.starts_with("//") {
                return Err(AppError::invalid(format!("{table} #{id} 路径来源不明确")));
            }
            let checked = media.resolve(path, false)?;
            let relative = checked
                .strip_prefix(root)
                .map_err(|_| AppError::invalid("路径越界"))?
                .to_str()
                .ok_or_else(|| AppError::invalid("路径编码异常"))?
                .replace('\\', "/");
            for part in relative.split('/') {
                let base = part
                    .split('.')
                    .next()
                    .unwrap_or("")
                    .trim_end()
                    .to_ascii_uppercase();
                let reserved = matches!(
                    base.as_str(),
                    "CON" | "PRN" | "NUL" | "AUX" | "CONIN$" | "CONOUT$"
                ) || (base.starts_with("LPT") || base.starts_with("COM"))
                    && base.len() == 4
                    && base.as_bytes()[3].is_ascii_digit();
                if reserved
                    || part
                        .chars()
                        .any(|c| c.is_control() || "<>\"|?*".contains(c))
                {
                    return Err(AppError::invalid(format!("{table} #{id} 文件名无效")));
                }
            }
            let key = relative.to_lowercase();
            if let Some((owner, original)) = seen.get(&key) {
                if page.is_some() || *owner != work || original != &relative {
                    return Err(AppError::invalid(format!("{table} #{id} 文件路径冲突")));
                }
            } else {
                seen.insert(key, (work, relative.clone()));
            }
            match entry(&checked)? {
                None => {
                    if !missing.contains(&relative) {
                        missing.push(relative.clone());
                    }
                }
                Some(m) if m.is_file() && m.len() > 0 && media.relative(path)? == relative => {
                    if let Some(expected) = row.get::<_, Option<String>>(4)? {
                        if !expected.is_empty() && !hash(&checked)?.eq_ignore_ascii_case(&expected)
                        {
                            return Err(AppError::invalid(format!("图片 #{id} SHA-256 不匹配")));
                        }
                    }
                }
                _ => {
                    return Err(AppError::invalid(format!(
                        "{table} #{id} 文件类型或大小异常"
                    )))
                }
            }
            update.execute(rusqlite::params![relative, id])?;
        }
    }
    Ok(())
}

// Caller supplies a private scratch directory on the target volume and holds the offline lock.
// Only .pixowo is a candidate for later publication. Dropping Stage removes the scratch files.
pub(crate) fn convert(
    device: &DevicePaths,
    root: &Path,
    scratch: &Path,
    id: Uuid,
    name: &str,
) -> AppResult<Stage> {
    validate_location(device, root, scratch, id, name)?;
    let backup = tempfile::Builder::new()
        .prefix(".pixowo-stage-")
        .tempdir_in(scratch)?;
    let snapshot = backup.path().join("library.db");
    offline(&device.legacy_db())?;
    snapshot_database(&open_probe(&device.legacy_db())?, &snapshot)?;
    from_snapshot(device, root, scratch, id, name, &snapshot)
}

fn validate_location(
    device: &DevicePaths,
    root: &Path,
    scratch: &Path,
    id: Uuid,
    name: &str,
) -> AppResult<()> {
    if id.is_nil() || name.trim().is_empty() {
        return Err(AppError::invalid("图库标识或名称无效"));
    }
    for base in [device.0.as_path(), root, scratch] {
        for parent in base.ancestors() {
            if !entry(parent)?.is_some_and(|m| m.is_dir()) {
                return Err(AppError::invalid("目录无效"));
            }
        }
    }
    MediaRoot::new(root)?;
    if device.0.canonicalize()?.starts_with(root.canonicalize()?) {
        return Err(AppError::invalid("图片目录包含设备数据"));
    }
    for parent in root.ancestors() {
        if entry(&parent.join(".pixowo"))?.is_some() {
            return Err(AppError::invalid("目标图库已存在或嵌套"));
        }
    }
    Ok(())
}

pub(super) fn from_snapshot(
    device: &DevicePaths,
    root: &Path,
    scratch: &Path,
    id: Uuid,
    name: &str,
    snapshot: &Path,
) -> AppResult<Stage> {
    validate_location(device, root, scratch, id, name)?;
    let db = device.legacy_db();
    let before = offline(&db)?;
    let dir = tempfile::Builder::new()
        .prefix(".pixowo-stage-")
        .tempdir_in(scratch)?;
    let internal = dir.path().join(".pixowo");
    fs::create_dir(&internal)?;
    let mut stage = Stage {
        dir,
        counts: HashMap::new(),
        assets: HashMap::new(),
        unassigned: vec![],
        missing: vec![],
    };
    offline(snapshot)?;
    let src = open_probe(snapshot)?;
    let original = validate_database(&src)?;
    if src.prepare("PRAGMA foreign_key_check")?.exists([])?
        || src
            .prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view') LIMIT 1")?
            .exists([])?
    {
        return Err(AppError::invalid("源库存在外键错误或未支持的触发器、视图"));
    }
    let mut dst = Connection::open(internal.join("library.db"))?;
    // Match the live connection before sealing the rollback digest. Opening a
    // DELETE-mode database in WAL mode would otherwise change its header.
    dst.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;",
    )?;
    let tx = dst.transaction()?;
    init_portable(&tx)?;
    for table in TABLES {
        stage
            .counts
            .insert(table.to_string(), copy_table(&src, &tx, table)?);
    }
    // Preserve AUTOINCREMENT high-water marks even when the last row was deleted.
    for table in ["authors", "artworks", "images", "tags", "favorites"] {
        let seq: Option<i64> = src.query_row(
            "SELECT max(seq) FROM sqlite_sequence WHERE name=?",
            [table],
            |r| r.get(0),
        )?;
        if let Some(value) = seq {
            if tx.execute(
                "UPDATE sqlite_sequence SET seq=max(seq,?1) WHERE name=?2",
                rusqlite::params![value, table],
            )? == 0
            {
                tx.execute(
                    "INSERT INTO sqlite_sequence(name,seq) VALUES(?1,?2)",
                    rusqlite::params![table, value],
                )?;
            }
        }
    }
    rebase(&src, &tx, root, &mut stage.missing)?;
    tx.commit()?;
    if validate_database(&dst)? != original || dst.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err(AppError::invalid("副本数据校验失败"));
    }
    drop(dst);
    assets(&mut stage, &src, device)?;
    let after = offline(&db)?;
    if before.len() != after.len() || before.modified()? != after.modified()? {
        return Err(AppError::invalid("转换期间旧库发生变化"));
    }
    write_manifest(&internal, id, name)?;
    if !matches!(probe::inspect(stage.dir.path(), Some(id)), Probe::Ready(_)) {
        return Err(AppError::invalid("临时图库探测失败"));
    }
    Ok(stage)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    const ID: Uuid = Uuid::from_u128(42);
    fn fixture() -> (TempDir, DevicePaths, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let device = DevicePaths(tmp.path().join("设备"));
        let root = device.0.join("图片");
        fs::create_dir_all(root.join("作者 A")).unwrap();
        let p = root.join("作者 A/图.jpg");
        fs::write(&p, b"image").unwrap();
        let src = Connection::open(device.legacy_db()).unwrap();
        src.execute_batch(schema::SCHEMA_SQL).unwrap();
        src.execute_batch("INSERT INTO artworks(id,pixiv_id,page_count) VALUES(1,-42,2),(2,777,0);
        INSERT INTO favorites(id,name) VALUES(7,'收藏'),(100,'deleted'); DELETE FROM favorites WHERE id=100;
        INSERT INTO favorite_artworks(favorite_id,artwork_id) VALUES(7,1);
        INSERT INTO muted_tags(name) VALUES('private');
        INSERT INTO bookmark_subs(pixiv_user_id) VALUES(7);
        INSERT INTO download_queue(pixiv_id) VALUES(7);
        CREATE TABLE sub_downloads(pixiv_id INTEGER);
        INSERT INTO sub_downloads VALUES(7);").unwrap();
        src.execute("UPDATE artworks SET local_path=? WHERE id=1", [p.to_str()])
            .unwrap();
        src.execute(
            "INSERT INTO images(artwork_id,page,path,sha256) VALUES(1,0,?1,?2),(1,1,?3,NULL)",
            params![
                p.to_str(),
                hash(&p).unwrap(),
                root.join("missing.jpg").to_str()
            ],
        )
        .unwrap();
        fs::create_dir(device.0.join("thumbnails")).unwrap();
        fs::write(device.0.join("thumbnails/local-42.jpg"), b"thumb").unwrap();
        fs::write(device.0.join("thumbnails/123.jpg"), b"other").unwrap();
        (tmp, device, root)
    }

    fn check_private(db: &Connection) {
        let n: i64 = db
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE type='table'
            AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 7);
        for t in TABLES {
            assert!(!schema::table_columns(db, t).unwrap().is_empty());
        }
    }

    #[test]
    fn keeps_shells_missing_pages_favorites_and_only_owned_assets() {
        let (tmp, device, root) = fixture();
        let before = hash(&device.legacy_db()).unwrap();
        for _ in 0..2 {
            let stage = convert(&device, &root, tmp.path(), ID, "测试").unwrap();
            assert_eq!(stage.counts["artworks"], 2);
            assert_eq!(stage.missing, ["missing.jpg"]);
            assert_eq!(stage.unassigned, [device.0.join("thumbnails/123.jpg")]);
            let data = stage.dir.path().join(".pixowo");
            assert_eq!(
                fs::read(data.join("thumbnails/local-42.jpg")).unwrap(),
                b"thumb"
            );
            assert!(!data.join("thumbnails/123.jpg").exists());
            let db = open_probe(&data.join("library.db")).unwrap();
            check_private(&db);
            assert_eq!(
                db.query_row(
                    "SELECT seq FROM sqlite_sequence WHERE name='favorites'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                100
            );
            assert_eq!(
                db.query_row(
                    "SELECT local_path FROM artworks JOIN favorite_artworks ON artwork_id=id
                WHERE favorite_id=7",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "作者 A/图.jpg"
            );
            assert!(db
                .query_row(
                    "SELECT local_path IS NULL FROM artworks WHERE id=2",
                    [],
                    |r| r.get::<_, bool>(0)
                )
                .unwrap());
            assert_eq!(hash(&device.legacy_db()).unwrap(), before);
            assert!(!root.join(".pixowo").exists());
        }
    }

    #[test]
    fn rejects_conflicts_external_relative_hash_mismatch_and_dirty_source() {
        let (tmp, device, root) = fixture();
        for path in [
            root.join("作者 A/图.jpg"),
            root.join("NUL.jpg"),
            root.join("作者 A/图.JPG"),
            device.0.join("outside.jpg"),
            root.join(".pixowo-stage-test/img.jpg"),
            PathBuf::from("unknown.jpg"),
            root.join("../x.jpg"),
        ] {
            Connection::open(device.legacy_db())
                .unwrap()
                .execute("UPDATE images SET path=? WHERE page=1", [path.to_str()])
                .unwrap();
            assert!(convert(&device, &root, tmp.path(), ID, "test").is_err());
            assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
        }
        Connection::open(device.legacy_db())
            .unwrap()
            .execute(
                "UPDATE images SET path=? WHERE page=1",
                [root.join("missing.jpg").to_str()],
            )
            .unwrap();
        fs::write(root.join("作者 A/图.jpg"), b"altered").unwrap();
        assert!(convert(&device, &root, tmp.path(), ID, "test").is_err());
        fs::write(root.join("作者 A/图.jpg"), b"image").unwrap();
        fs::write(device.0.join("library.db-wal"), b"pending").unwrap();
        assert!(convert(&device, &root, tmp.path(), ID, "test").is_err());
        assert_eq!(
            fs::read(device.0.join("library.db-wal")).unwrap(),
            b"pending"
        );
    }

    #[test]
    #[ignore = "requires explicit offline device, image and scratch directories"]
    fn offline_rehearsal() {
        let path = |k: &str| PathBuf::from(std::env::var_os(k).unwrap());
        let device = DevicePaths(path("PIXOWO_SAMPLE_DATA"));
        let root = path("PIXOWO_SAMPLE_ROOT");
        let tmp = tempfile::tempdir_in(path("PIXOWO_SAMPLE_SCRATCH")).unwrap();
        offline(&device.legacy_db()).unwrap();
        let before = hash(&device.legacy_db()).unwrap();
        let stage = convert(&device, &root, tmp.path(), ID, "离线副本").unwrap();
        let db = open_probe(&stage.dir.path().join(".pixowo/library.db")).unwrap();
        check_private(&db);
        let moved = tmp.path().join("搬迁验证");
        fs::create_dir(&moved).unwrap();
        let target = MediaRoot::new(&moved).unwrap();
        let mut total = 0;
        for sql in [
            "SELECT path FROM images",
            "SELECT local_path FROM artworks WHERE local_path IS NOT NULL",
        ] {
            let mut stmt = db.prepare(sql).unwrap();
            for row in stmt.query_map([], |r| r.get::<_, String>(0)).unwrap() {
                let rel = row.unwrap();
                if stage.missing.contains(&rel) {
                    continue;
                }
                let to = target.resolve(Path::new(&rel), true).unwrap();
                let from = root.join(&rel);
                if !to.exists() {
                    fs::create_dir_all(to.parent().unwrap()).unwrap();
                    fs::copy(&from, &to).unwrap();
                }
                assert_eq!(hash(&from).unwrap(), hash(&to).unwrap());
                total += 1;
            }
        }
        drop(db);
        fs::rename(stage.dir.path().join(".pixowo"), moved.join(".pixowo")).unwrap();
        assert!(matches!(probe::inspect(&moved, Some(ID)), Probe::Ready(_)));
        let isolated = DevicePaths(tmp.path().join("device"));
        fs::create_dir(&isolated.0).unwrap();
        snapshot_database(
            &open_probe(&device.legacy_db()).unwrap(),
            &isolated.legacy_db(),
        )
        .unwrap();
        let mut tasks = crate::library::tasks::Tasks::open(&isolated).unwrap();
        assert!(tasks.import_legacy(ID).unwrap());
        let paused = tasks.pending_confirmation(ID).unwrap().len();
        assert_eq!(hash(&device.legacy_db()).unwrap(), before);
        println!("counts={:?} assets={:?} unassigned={} missing={} verified_paths={total} paused={paused}",
            stage.counts,stage.assets,stage.unassigned.len(),stage.missing.len());
    }
}
