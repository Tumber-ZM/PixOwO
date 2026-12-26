use super::*;
use crate::commands::{artworks, browse, favorites, mute};
use crate::db::schema::SCHEMA_SQL;
use crate::models::ListQuery;

fn setup() -> (tempfile::TempDir, DevicePaths) {
    let dir = tempfile::tempdir().unwrap();
    let paths = DevicePaths(dir.path().to_owned());
    (dir, paths)
}

fn legacy(device: &DevicePaths) -> Connection {
    let db = Connection::open(device.legacy_db()).unwrap();
    db.execute_batch(SCHEMA_SQL).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
        INSERT INTO muted_tags(name,created_at) VALUES('Tag','then');
        INSERT INTO muted_users(pixiv_user_id,name) VALUES(42,'old');",
    )
    .unwrap();
    db
}

#[test]
fn merge_committed_wal_once_and_preserve_local_edits() -> AppResult<()> {
    let (_dir, d) = setup();
    let old = legacy(&d);
    let prefs = Connection::open(d.preferences())?;
    prefs.execute_batch(SCHEMA)?;
    prefs.execute_batch(
        "INSERT INTO muted_users VALUES(42,'device','earlier');
                         INSERT INTO muted_tags(name) VALUES('keep');",
    )?;
    initialize(&d)?;
    check(&prefs)?;
    assert_eq!(
        prefs.query_row(
            "SELECT created_at FROM muted_tags WHERE name='Tag'",
            [],
            |r| r.get::<_, String>(0)
        )?,
        "then"
    );
    let rules = mute::rules_of(&prefs)?;
    assert_eq!(rules.tags, ["keep", "Tag"]);
    assert_eq!(rules.users[0].name.as_deref(), Some("device"));
    prefs.execute_batch("DELETE FROM muted_tags WHERE name='Tag'; DELETE FROM muted_users;")?;
    initialize(&d)?;
    assert_eq!(mute::rules_of(&prefs)?.tags, ["keep"]);
    assert!(mute::rules_of(&prefs)?.users.is_empty());
    assert_eq!(mute::rules_of(&old)?.tags, ["Tag"]);
    assert_eq!(mute::rules_of(&old)?.users[0].name.as_deref(), Some("old"));
    Ok(())
}

#[test]
fn failed_user_insert_rolls_back_tags_and_marker_then_retries() -> AppResult<()> {
    let (_dir, d) = setup();
    let _old = legacy(&d);
    let prefs = Connection::open(d.preferences())?;
    prefs.execute_batch(SCHEMA)?;
    prefs.execute_batch(
        "CREATE TRIGGER fail BEFORE INSERT ON muted_users BEGIN SELECT RAISE(ABORT,'test'); END;",
    )?;
    assert!(initialize(&d).is_err());
    assert!(!completed(&prefs)?);
    assert!(mute::rules_of(&prefs)?.tags.is_empty());
    prefs.execute_batch("DROP TRIGGER fail")?;
    initialize(&d)?;
    assert!(completed(&prefs)?);
    assert_eq!(mute::rules_of(&prefs)?.tags, ["Tag"]);
    Ok(())
}

#[test]
fn fresh_device_never_seeds_from_later_restore() -> AppResult<()> {
    let (_dir, d) = setup();
    initialize(&d)?;
    assert!(!d.legacy_db().exists());
    let _foreign = legacy(&d);
    initialize(&d)?;
    let db = Connection::open(d.preferences())?;
    let rules = mute::rules_of(&db)?;
    assert!(rules.tags.is_empty() && rules.users.is_empty());
    Ok(())
}

#[test]
fn partial_legacy_and_future_preferences_fail_closed() -> AppResult<()> {
    let (_dir, d) = setup();
    let old = legacy(&d);
    old.execute_batch("DROP TABLE muted_users")?;
    assert!(initialize(&d).is_err());
    old.execute_batch("DROP TABLE muted_tags")?;
    initialize(&d)?;
    let db = Connection::open(d.preferences())?;
    assert!(completed(&db)?);
    db.execute_batch("PRAGMA user_version=2")?;
    assert!(initialize(&d).is_err());
    assert!(check(&db).is_err());
    Ok(())
}

fn gallery() -> AppResult<Connection> {
    let db = Connection::open_in_memory()?;
    db.execute_batch(SCHEMA_SQL)?;
    db.execute_batch("
        INSERT INTO authors(id,pixiv_user_id,name) VALUES (1,11,'A'),(2,42,'B');
        INSERT INTO artworks(id,pixiv_id,title,author_id) VALUES
            (1,101,'same',1),(2,102,'same',1),(3,103,'same',2),(4,104,'same',1),(5,105,'same',1);
        INSERT INTO tags(id,name,translated_name) VALUES (1,'原名',' tag '),(2,'TAG',NULL),(3,'visible',NULL);
        INSERT INTO artwork_tags VALUES (1,3),(2,1),(3,3),(4,2),(5,3);
        INSERT INTO favorites(id,name) VALUES(1,'fav');
        INSERT INTO favorite_artworks(favorite_id,artwork_id) SELECT 1,id FROM artworks;
        INSERT INTO muted_tags(name) VALUES('visible');")?;
    Ok(db)
}

#[test]
fn local_browsing_ignores_device_and_legacy_mutes() -> AppResult<()> {
    let (dir, d) = setup();
    let _old = legacy(&d);
    initialize(&d)?;
    let rules = mute::rules_of(&Connection::open(d.preferences())?)?;
    assert_eq!(rules.tags, ["Tag"]);
    assert_eq!(rules.users[0].user_id, 42);
    let conn = gallery()?;
    let mut query = ListQuery {
        page_size: Some(2),
        favorite_id: Some(1),
        q: Some("same".into()),
        ..Default::default()
    };
    let mut ids = Vec::new();
    for page in 1..=3 {
        query.page = Some(page);
        let result = artworks::list_page_with(&conn, &query)?;
        assert_eq!((result.total, result.total_pages), (5, 3));
        ids.extend(result.items.iter().map(|item| item.pixiv_id));
    }
    ids.sort();
    assert_eq!(ids, [101, 102, 103, 104, 105]);
    assert_eq!(favorites::list_with(&conn)?[0].artwork_count, 5);
    assert_eq!(artworks::stats_with(&conn)?.artworks, 5);
    assert_eq!(browse::list_authors_with(&conn, dir.path(), None)?.len(), 2);
    assert_eq!(
        browse::list_tags_with(&conn, dir.path(), &ListQuery::default())?.total,
        3
    );
    Ok(())
}

#[test]
fn separate_devices_keep_independent_rules() -> AppResult<()> {
    let (_a, a) = setup();
    let (_b, b) = setup();
    let _old = legacy(&a);
    initialize(&a)?;
    initialize(&b)?;
    assert_eq!(
        mute::rules_of(&Connection::open(a.preferences())?)?.tags,
        ["Tag"]
    );
    let other = mute::rules_of(&Connection::open(b.preferences())?)?;
    assert!(other.tags.is_empty() && other.users.is_empty());
    Ok(())
}
