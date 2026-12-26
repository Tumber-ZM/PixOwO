//! M2.0 legacy backup control and M2.0+ device separation under a tempdir.
//! Never use data_dir(), user settings or the live relink target here.
#[path = "device_rehearsal.rs"]
mod device_rehearsal;

use super::{read_bundle, write_bundle};
use crate::{
    commands::sub_downloads,
    db,
    error::{AppError, AppResult},
    migration::validate_database,
};
use rusqlite::{Connection, params};
use std::{
    fs,
    path::{Component, Path},
};

const FILES: [&str; 4] = [
    "作者 A/同名.jpg",
    "作者 A/第二页.png",
    "作者 B/同名.jpg",
    "动画/本地.webm",
];

fn seed(data: &Path, root: &Path, name: &str) -> AppResult<()> {
    fs::create_dir_all(data)?;
    let conn = db::init(&data.join("library.db"))?;
    sub_downloads::init(&conn)?;
    conn.execute_batch("
        INSERT INTO authors(id,pixiv_user_id,name) VALUES(1,88,'作者 A');
        INSERT INTO artworks(id,pixiv_id,author_id,page_count,description) VALUES
            (1,101,1,2,'已删除作品的说明'), (2,102,NULL,1,NULL), (3,-3,NULL,1,NULL);
        INSERT INTO tags(id,name,translated_name) VALUES(1,'tag','标签');
        INSERT INTO artwork_tags VALUES(1,1);
        INSERT INTO bookmark_subs(pixiv_user_id,last_pid,restrict) VALUES(88,101,'private');
        INSERT INTO download_queue(pixiv_id,attempts) VALUES(999,2);
        INSERT INTO sub_downloads(pixiv_id,source_id,source,title,status) VALUES(999,88,'test','待下载','pending');
        INSERT INTO muted_tags(name) VALUES('hidden');
        INSERT INTO muted_users(pixiv_user_id) VALUES(55);
    ")?;
    conn.execute("INSERT INTO favorites(id,name) VALUES(1,?1)", [name])?;
    conn.execute(
        "INSERT INTO favorite_artworks(favorite_id,artwork_id) VALUES(1,1)",
        [],
    )?;
    for (i, file) in FILES.iter().enumerate() {
        let path = root.join(file);
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(&path, format!("{name}-{i}"))?;
        let (work, page) = [(1, 0), (1, 1), (2, 0), (3, 0)][i];
        conn.execute(
            "INSERT INTO images(artwork_id,page,path) VALUES(?1,?2,?3)",
            params![work, page, path.to_str()],
        )?;
        if page == 0 {
            conn.execute(
                "UPDATE artworks SET local_path=?1 WHERE id=?2",
                params![path.to_str(), work],
            )?;
        }
    }
    for file in [
        "metadata/101.json",
        "raw/101.json",
        "thumbnails/101.jpg",
        "avatars/88.png",
    ] {
        let path = data.join(file);
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(path, name)?;
    }
    for file in ["settings.json", "remote.json", "online_history.sqlite"] {
        fs::write(data.join(file), "device-only")?;
    }
    Ok(())
}

// Strict migration policy for this rehearsal. Don't guess a missing path by basename.
fn relative(root: &Path, input: &str) -> AppResult<String> {
    let path = Path::new(input);
    let rel = path.strip_prefix(root).unwrap_or(path);
    let mut parts = Vec::new();
    for part in rel.components() {
        let Component::Normal(name) = part else {
            return Err(AppError::invalid("图库路径越界"));
        };
        let name = name
            .to_str()
            .ok_or_else(|| AppError::invalid("不可移植的文件名"))?;
        if name.eq_ignore_ascii_case(".pixowo") || name.contains([':', '\\']) {
            return Err(AppError::invalid("保留文件路径"));
        }
        parts.push(name);
    }
    let file = root.join(rel).canonicalize()?;
    let base = root.canonicalize()?;
    if !file.is_file()
        || !file.starts_with(&base)
        || file.strip_prefix(&base).unwrap().components().any(|c| {
            c.as_os_str()
                .to_string_lossy()
                .eq_ignore_ascii_case(".pixowo")
        })
    {
        return Err(AppError::invalid("非图库文件"));
    }
    Ok(parts.join("/"))
}

fn convert_copy(conn: &mut Connection, root: &Path) -> AppResult<()> {
    let tx = conn.transaction()?;
    for (table, column) in [("images", "path"), ("artworks", "local_path")] {
        let mut read = tx.prepare(&format!(
            "SELECT id,{column} FROM {table} WHERE {column} IS NOT NULL ORDER BY id"
        ))?;
        let mut update = tx.prepare(&format!("UPDATE {table} SET {column}=?1 WHERE id=?2"))?;
        let mut rows = read.query([])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let before: String = row.get(1)?;
            let after = relative(root, &before)?;
            if before != after {
                update.execute(params![after, id])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

fn verify(root: &Path, name: &str) -> AppResult<()> {
    let data = root.join(".pixowo");
    let conn = Connection::open_with_flags(
        data.join("library.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    assert_eq!(validate_database(&conn)?, (3, 4));
    assert!(!conn.prepare("PRAGMA foreign_key_check")?.exists([])?);
    let favorite: String = conn.query_row(
        "
        SELECT f.name FROM favorites f JOIN favorite_artworks fa ON fa.favorite_id=f.id
        JOIN artworks a ON a.id=fa.artwork_id JOIN authors au ON au.id=a.author_id
        JOIN artwork_tags at ON at.artwork_id=a.id JOIN tags t ON t.id=at.tag_id
        WHERE au.pixiv_user_id=88 AND a.pixiv_id=101 AND a.description='已删除作品的说明'
        AND t.translated_name='标签' AND a.page_count=2",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(favorite, name);
    for query in [
        "SELECT 1 FROM bookmark_subs WHERE last_pid=101 AND restrict='private'",
        "SELECT 1 FROM download_queue q JOIN sub_downloads s USING(pixiv_id) WHERE q.attempts=2 AND s.source_id=88",
        "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN ('muted_tags','muted_users'))",
        "SELECT 1 FROM artworks WHERE pixiv_id=-3",
    ] {
        assert!(conn.prepare(query)?.exists([])?);
    }
    let mut stmt=conn.prepare("SELECT i.path,a.local_path,i.page FROM images i JOIN artworks a ON i.artwork_id=a.id ORDER BY a.id,i.page")?;
    let mut rows = stmt.query([])?;
    for (i, file) in FILES.iter().enumerate() {
        let row = rows.next()?.unwrap();
        assert_eq!(row.get::<_, String>(0)?, *file);
        if row.get::<_, i64>(2)? == 0 {
            assert_eq!(row.get::<_, String>(1)?, *file);
        }
        assert_eq!(fs::read_to_string(root.join(file))?, format!("{name}-{i}"));
    }
    for file in ["metadata/101.json", "raw/101.json", "thumbnails/101.jpg"] {
        assert_eq!(fs::read_to_string(data.join(file))?, name);
    }
    for file in ["settings.json", "remote.json", "online_history.sqlite"] {
        assert!(!data.join(file).exists());
    }
    Ok(())
}

#[test]
fn backup_relocate_reopen_and_switch_isolated_libraries() -> AppResult<()> {
    let dir = tempfile::tempdir()?;
    for name in ["日常", "归档"] {
        let data = dir.path().join(format!("旧数据 {name}"));
        let root = dir.path().join(format!("旧位置 {name}"));
        seed(&data, &root, name)?;
        let backup = dir.path().join(format!("{name}.zip"));
        let original = db::open(&data.join("library.db"))?;
        original.execute(
            "UPDATE artworks SET title='备份前最后一次提交' WHERE id=1",
            [],
        )?;
        write_bundle(&data, &backup)?;
        assert!(original.prepare("SELECT 1 FROM muted_tags WHERE name='hidden'")?.exists([])?);
        assert!(original.prepare("SELECT 1 FROM muted_users WHERE pixiv_user_id=55")?.exists([])?);
        // Restore and convert off-line before publishing the reserved live path.
        let target = dir.path().join(format!("暂存 {name}"));
        read_bundle(&target, &backup, false)?;
        {
            let mut copy = db::open(&target.join("library.db"))?;
            assert!(
                copy.prepare("SELECT 1 FROM artworks WHERE title='备份前最后一次提交'")?
                    .exists([])?
            );
            convert_copy(&mut copy, &root)?;
            let changes = copy.total_changes();
            convert_copy(&mut copy, &root)?;
            assert_eq!(copy.total_changes(), changes);
        }
        assert_eq!(
            original.query_row("SELECT path FROM images WHERE id=1", [], |r| r
                .get::<_, String>(0))?,
            root.join(FILES[0]).to_str().unwrap()
        );
        drop(original);
        fs::rename(&target, root.join(".pixowo"))?;
        fs::rename(&root, dir.path().join(name))?;
        // Restore the original absolute-path backup to another empty directory.
        let restore = dir.path().join(format!("恢复 {name}"));
        read_bundle(&restore, &backup, false)?;
        let old = db::open(&restore.join("library.db"))?;
        assert_eq!(
            old.query_row("SELECT path FROM images WHERE id=1", [], |r| r
                .get::<_, String>(0))?,
            root.join(FILES[0]).to_str().unwrap()
        );
    }
    for name in ["日常", "归档", "日常"] {
        verify(&dir.path().join(name), name)?;
    }
    Ok(())
}

#[test]
fn failed_path_conversion_rolls_back_and_busy_database_blocks_replacement() -> AppResult<()> {
    let dir = tempfile::tempdir()?;
    let data = dir.path().join("data");
    let root = dir.path().join("图库");
    seed(&data, &root, "test")?;
    let path = data.join("library.db");
    let mut conn = db::open(&path)?;
    assert!(db::ExclusiveLibrary::acquire(&path).is_err());
    for bad in [
        data.join("library.db"),
        root.join("missing.jpg"),
        root.join(".PIXOWO/hidden.jpg"),
        root.join("../data/library.db"),
    ] {
        conn.execute("UPDATE images SET path=?1 WHERE id=4", [bad.to_str()])?;
        assert!(convert_copy(&mut conn, &root).is_err());
        let first: String =
            conn.query_row("SELECT path FROM images WHERE id=1", [], |r| r.get(0))?;
        assert_eq!(first, root.join(FILES[0]).to_str().unwrap());
    }
    drop(conn);
    let _exclusive = db::ExclusiveLibrary::acquire(&path)?;
    assert!(db::open(&path).is_err());
    Ok(())
}
