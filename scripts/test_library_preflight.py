"""Exercise the offline migration inventory against disposable legacy libraries."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from library_preflight import classify, preflight


class PreflightTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.data = Path(temp.name).resolve() / '设备 #1'
        self.root = self.data / 'pic'
        self.root.mkdir(parents=True)
        self.file = self.root / '图 #1.jpg'
        self.file.write_bytes(b'fixture')
        (self.data / 'settings.json').write_text(json.dumps({
            'image_source_dir': str(self.root), 'token': 'private-fixture'
        }), encoding='utf-8')
        self.db = self.data / 'library.db'
        schema = Path(__file__).resolve().parents[1] / 'src-tauri/src/db/schema.rs'
        sql = schema.read_text(encoding='utf-8').split('r#"', 1)[1].split('"#;', 1)[0]
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.executescript(sql)
            conn.execute("INSERT INTO artworks(id,pixiv_id,page_count,local_path) VALUES(1,101,1,?)", (str(self.file),))
            conn.execute("INSERT INTO images(artwork_id,page,path) VALUES(1,0,?)", (str(self.file),))

    def snapshot(self):
        return {p: (p.stat().st_mtime_ns, p.read_bytes() if p.is_file() else None)
                for p in self.data.rglob('*')}

    def test_read_only_same_volume_and_no_credentials(self):
        before = self.snapshot()
        result = preflight(self.data)
        self.assertEqual(result['status'], 'clean')
        self.assertEqual(len(result['volumes']), 1)
        self.assertEqual(result['volumes'][0]['estimated_bytes'], 3 * self.db.stat().st_size)
        self.assertNotIn('private-fixture', json.dumps(result))
        self.assertEqual(before, self.snapshot())

    def test_nonportable_paths(self):
        for value in ('../a.jpg', r'C:foo', 'image.jpg:stream', 'NUL.jpg', r'\\server\share\a',
                      str(self.root / '.pixowo' / 'a'), str(self.root / 'foo.'), 'a\0b'):
            self.assertIn(classify(self.root, value)[0], ('unsafe', 'invalid'))
        self.assertEqual(classify(self.root, 'a.jpg')[0], 'ambiguous_relative')
        self.assertEqual(classify(self.root, str(self.data / 'pic2' / 'x'))[0], 'external')
        self.assertEqual(classify(self.root, str(self.root / 'absent'))[0], 'missing')

    def test_refuse_sidecars_without_deleting_them(self):
        for suffix in ('-wal', '-shm', '-journal'):
            log = self.db.with_name(self.db.name + suffix)
            log.write_bytes(b'pending')
            with self.assertRaises(ValueError):
                preflight(self.data)
            self.assertEqual(log.read_bytes(), b'pending')
            log.unlink()

    def test_collisions_gaps_and_unassigned_resources(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("INSERT INTO artworks(id,pixiv_id,page_count) VALUES(2,-1,2),(3,202,1)")
            conn.execute("INSERT INTO images(artwork_id,page,path) VALUES(2,1,?)", (str(self.file),))
        (self.data / 'raw').mkdir()
        (self.data / 'raw/999.json').write_text('{}')
        (self.root / '.pixowo').mkdir()
        before = self.snapshot()
        r = preflight(self.data)
        self.assertEqual(r['works_without_pages'], 1)
        self.assertEqual(r['local_works'], 1)
        self.assertEqual(r['status'], 'review')
        for code in ('existing_target', 'unassigned_asset', 'path_collision', 'page_gap'):
            self.assertEqual(r['counts'][code], 1)
        self.assertEqual(before, self.snapshot())

    def test_invalid_database_and_root(self):
        with self.assertRaises(ValueError):
            preflight(self.data, self.data)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute('DROP TABLE images')
        with self.assertRaises(ValueError):
            preflight(self.data)

    def test_low_space(self):
        with patch('library_preflight.shutil.disk_usage') as disk:
            disk.return_value.free = 0
            self.assertEqual(preflight(self.data)['counts']['insufficient_space'], 1)


if __name__ == '__main__':
    unittest.main()
