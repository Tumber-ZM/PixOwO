//! Device preferences are initialized before imports and library upgrades.
//! Only the original installation database may seed the device, never a selected library.
use crate::error::{AppError, AppResult};
use crate::platform::paths::{self, DevicePaths};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use std::path::Path;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS muted_tags(
    name TEXT PRIMARY KEY NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS muted_users(
    pixiv_user_id INTEGER PRIMARY KEY, name TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS upgrades(step TEXT PRIMARY KEY NOT NULL);";
const STEP: &str = "device-mutes-v1";

pub(crate) fn initialize(device: &DevicePaths) -> AppResult<()> {
    let mut db = Connection::open(device.preferences())?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    match version {
        0 => {
            tx.execute_batch(SCHEMA)?;
            if !completed(&tx)? {
                copy_original(&tx, &device.legacy_db())?;
                tx.execute("INSERT INTO upgrades(step) VALUES(?1)", [STEP])?;
            }
            tx.pragma_update(None, "user_version", 1)?;
        }
        1 => {}
        _ => return Err(AppError::invalid("设备偏好数据库版本不兼容")),
    }
    check(&tx)?;
    tx.commit()?;
    Ok(())
}

fn completed(db: &Connection) -> AppResult<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM upgrades WHERE step=?1)",
        [STEP],
        |r| r.get(0),
    )?)
}

fn check(db: &Connection) -> AppResult<()> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version != 1 || !completed(db)? {
        return Err(AppError::invalid(
            "设备偏好未完成初始化，请检查数据目录并重启",
        ));
    }
    db.prepare("SELECT name,created_at FROM muted_tags")?;
    db.prepare("SELECT pixiv_user_id,name,created_at FROM muted_users")?;
    Ok(())
}

pub(crate) fn open() -> AppResult<Connection> {
    let path = DevicePaths(paths::data_dir()?).preferences();
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    check(&db)?;
    Ok(db)
}

fn copy_original(target: &Connection, path: &Path) -> AppResult<()> {
    if !path.try_exists()? {
        return Ok(());
    }
    // A read transaction includes committed WAL rows and pins both tables to one snapshot.
    let mut source = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    source.execute_batch("PRAGMA trusted_schema=OFF")?;
    let snapshot = source.transaction()?;
    // The legacy source must be a recognizable archive even if it has mute tables.
    snapshot.prepare(
        "SELECT a.pixiv_id,i.page,i.path FROM artworks a
         JOIN images i ON i.artwork_id=a.id LIMIT 0",
    )?;
    let count: i64 = snapshot.query_row(
        "SELECT count(*) FROM sqlite_schema
         WHERE type='table' AND name IN ('muted_tags','muted_users')",
        [],
        |r| r.get(0),
    )?;
    if count == 0 {
        return Ok(());
    }
    if count != 2 {
        return Err(AppError::invalid("旧版屏蔽规则表不完整，未完成迁移"));
    }
    let mut tags = snapshot.prepare("SELECT name,created_at FROM muted_tags")?;
    let mut rows = tags.query([])?;
    let mut add = target.prepare(
        "INSERT INTO muted_tags(name,created_at) VALUES(?1,?2) ON CONFLICT(name) DO NOTHING",
    )?;
    while let Some(row) = rows.next()? {
        add.execute(rusqlite::params![
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?
        ])?;
    }
    let mut users = snapshot.prepare("SELECT pixiv_user_id,name,created_at FROM muted_users")?;
    let mut rows = users.query([])?;
    let mut add = target.prepare(
        "INSERT INTO muted_users(pixiv_user_id,name,created_at)
         VALUES(?1,?2,?3) ON CONFLICT(pixiv_user_id) DO NOTHING",
    )?;
    while let Some(row) = rows.next()? {
        add.execute(rusqlite::params![
            row.get::<_, i64>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?
        ])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
