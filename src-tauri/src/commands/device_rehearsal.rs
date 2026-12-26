//! M2.0+ fixture only. All inputs are synthetic databases with the same schema.
use super::*;
use crate::commands::mute::rules_of;

fn preferences(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS muted_tags(name TEXT PRIMARY KEY NOT NULL, created_at TEXT);
         CREATE TABLE IF NOT EXISTS muted_users(pixiv_user_id INTEGER PRIMARY KEY, name TEXT, created_at TEXT);
         CREATE TABLE IF NOT EXISTS upgrades(step TEXT PRIMARY KEY);",
    )?;
    Ok(conn)
}

// Called only on explicit upgrade of this installation. No library or account key.
fn upgrade_device(path: &Path, original: &Path) -> AppResult<()> {
    let mut conn = preferences(path)?;
    conn.execute("ATTACH DATABASE ?1 AS legacy", [original.to_str().unwrap()])?;
    let tx = conn.transaction()?;
    if tx.execute(
        "INSERT OR IGNORE INTO upgrades VALUES('device-mutes-v1')",
        [],
    )? == 1
    {
        tx.execute_batch(
            "INSERT INTO main.muted_tags(name,created_at)
             SELECT name,created_at FROM legacy.muted_tags WHERE true ON CONFLICT(name) DO NOTHING;
             INSERT INTO main.muted_users(pixiv_user_id,name,created_at)
             SELECT pixiv_user_id,name,created_at FROM legacy.muted_users WHERE true
             ON CONFLICT(pixiv_user_id) DO NOTHING;",
        )?;
    }
    tx.commit()?;
    Ok(())
}

#[test]
fn failed_upgrade_rolls_back_then_merges_once() -> AppResult<()> {
    let tmp = tempfile::tempdir()?;
    let data = tmp.path().join("device");
    seed(&data, &tmp.path().join("images"), "original")?;
    let original = data.join("library.db");
    let path = data.join("preferences.db");
    let conn = preferences(&path)?;
    conn.execute_batch(
        "INSERT INTO muted_tags(name) VALUES('local');
         INSERT INTO muted_users(pixiv_user_id,name) VALUES(55,'local name');
         CREATE TRIGGER fail_user BEFORE INSERT ON muted_users BEGIN
             SELECT RAISE(ABORT,'injected failure'); END;",
    )?;
    assert!(upgrade_device(&path, &original).is_err());
    assert_eq!(rules_of(&conn)?.tags, ["local"]);
    assert_eq!(
        conn.query_row("SELECT count(*) FROM upgrades", [], |r| r.get::<_, i64>(0))?,
        0
    );
    conn.execute_batch("DROP TRIGGER fail_user")?;
    upgrade_device(&path, &original)?;
    let rules = rules_of(&conn)?;
    assert_eq!(rules.tags, ["hidden", "local"]);
    assert_eq!(rules.users[0].name.as_deref(), Some("local name"));
    conn.execute("DELETE FROM muted_tags WHERE name='hidden'", [])?;
    upgrade_device(&path, &original)?;
    assert_eq!(rules_of(&conn)?.tags, ["local"]);
    assert_eq!(rules_of(&Connection::open(original)?)?.tags, ["hidden"]);
    Ok(())
}

fn project_library(original: &Path, root: &Path, target: &Path) -> AppResult<()> {
    fs::create_dir_all(target)?;
    let mut conn = db::init(&target.join("library.db"))?;
    // Drop empty legacy tables BEFORE copying any rows. No private pages in the new file.
    conn.execute_batch(
        "DROP TABLE muted_tags; DROP TABLE muted_users;
                        DROP TABLE bookmark_subs; DROP TABLE download_queue;
                        DROP TABLE IF EXISTS sub_downloads;",
    )?;
    conn.execute("ATTACH DATABASE ?1 AS legacy", [original.to_str().unwrap()])?;
    let tx = conn.transaction()?;
    for table in [
        "authors",
        "artworks",
        "tags",
        "artwork_tags",
        "images",
        "favorites",
        "favorite_artworks",
    ] {
        tx.execute_batch(&format!(
            "INSERT INTO main.{table} SELECT * FROM legacy.{table}"
        ))?;
    }
    tx.commit()?;
    conn.execute_batch("DETACH DATABASE legacy")?;
    convert_copy(&mut conn, root)?;
    Ok(())
}

fn first_visible(library: &Path, device: &Path) -> AppResult<i64> {
    let conn = Connection::open_with_flags(library, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.execute("ATTACH DATABASE ?1 AS prefs", [device.to_str().unwrap()])?;
    Ok(conn.query_row(
        "SELECT a.pixiv_id FROM main.artworks a WHERE a.pixiv_id>0
         AND NOT EXISTS (SELECT 1 FROM main.artwork_tags x JOIN main.tags t ON t.id=x.tag_id
             JOIN prefs.muted_tags m ON m.name=t.name COLLATE NOCASE OR m.name=t.translated_name COLLATE NOCASE
             WHERE x.artwork_id=a.id)
         AND NOT EXISTS (SELECT 1 FROM main.authors u JOIN prefs.muted_users m
             ON m.pixiv_user_id=u.pixiv_user_id WHERE u.id=a.author_id)
         ORDER BY a.id LIMIT 1", [], |r| r.get(0),
    )?)
}

#[test]
fn portable_backup_keeps_favorites_and_separates_devices() -> AppResult<()> {
    let tmp = tempfile::tempdir()?;
    let data = tmp.path().join("device-a");
    let root = tmp.path().join("images");
    seed(&data, &root, "offline")?;
    let original = data.join("library.db");
    let a = data.join("preferences.db");
    let b = tmp.path().join("device-b.db");
    upgrade_device(&a, &original)?;
    assert_eq!(rules_of(&preferences(&a)?)?.users[0].user_id, 55);
    let other = preferences(&b)?;
    let stage = tmp.path().join("stage");
    project_library(&original, &root, &stage)?;
    let zip = tmp.path().join("portable.zip");
    write_bundle(&stage, &zip)?;
    let restore = root.join(".pixowo");
    let staged = tmp.path().join("restore-staging");
    read_bundle(&staged, &zip, false)?;
    std::fs::rename(&staged, &restore)?;
    let library = restore.join("library.db");
    let conn = Connection::open(&library)?;
    assert_eq!(validate_database(&conn)?, (3, 4));
    assert!(!conn.prepare("PRAGMA foreign_key_check")?.exists([])?);
    assert!(
        !conn
            .prepare(
                "SELECT 1 FROM sqlite_schema WHERE name IN
        ('muted_tags','muted_users','bookmark_subs','download_queue','sub_downloads','upgrades')"
            )?
            .exists([])?
    );
    assert!(
        conn.prepare(
            "SELECT 1 FROM favorite_artworks f JOIN favorites v ON v.id=f.favorite_id
        WHERE v.name='offline' AND f.artwork_id=1"
        )?
        .exists([])?
    );
    assert!(rules_of(&other)?.tags.is_empty() && rules_of(&other)?.users.is_empty());
    preferences(&a)?.execute("INSERT INTO muted_tags(name) VALUES('标签')", [])?;
    for db in [stage.join("library.db"), library.clone()] {
        assert_eq!(first_visible(&db, &a)?, 102);
        assert_eq!(first_visible(&db, &b)?, 101);
    }
    other.execute("INSERT INTO muted_users(pixiv_user_id) VALUES(88)", [])?;
    assert_eq!(first_visible(&library, &b)?, 102);
    assert_eq!(rules_of(&preferences(&a)?)?.users.len(), 1);
    Ok(())
}
