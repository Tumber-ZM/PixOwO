//! Activation of a registered library. The registry replacement is the only
//! commit point. Do not expose this via IPC until the webview is fenced too.
use super::{
    catalog, convert,
    probe::{self, Probe},
    registry::Registry,
    runtime,
    upgrade::{self, Phase},
    LibraryContext,
};
use crate::{
    db::access::open_probe,
    error::{AppError, AppResult},
    platform::paths::DevicePaths,
};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use uuid::Uuid;

/// The activation changes even on a round trip A -> B -> A. Pre-switch
/// registries deserialize with no token until their first switch.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Selection {
    pub id: Option<Uuid>,
    pub activation: Option<Uuid>,
}

fn stale() -> AppError {
    AppError::invalid("当前图库已变化，请刷新后重试")
}

impl Selection {
    pub(crate) fn read(d: &DevicePaths) -> AppResult<Self> {
        Ok(Registry::load(d)
            .map_err(catalog::registry_error)?
            .selection())
    }

    // For queued jobs. Acquire before checking so a switch cannot race the write.
    pub(crate) fn hold(self, d: &DevicePaths) -> AppResult<fs::File> {
        let path = runtime::active(d)?
            .map(|a| a.root.join(".pixowo/library.db"))
            .unwrap_or_else(|| d.legacy_db());
        let guard = runtime::lease(d, &path)?;
        if Self::read(d)? != self {
            return Err(stale());
        }
        Ok(guard)
    }
}

// New installations can have an already initialized, empty database. Never
// treat unreadable data, uncheckpointed pages or orphaned task rows as empty.
fn require_empty_legacy(d: &DevicePaths) -> AppResult<()> {
    let path = d.legacy_db();
    if probe::entry(&path)?.is_none() {
        for suffix in ["library.db-wal", "library.db-shm", "library.db-journal"] {
            if probe::entry(&d.0.join(suffix))?.is_some() {
                return Err(AppError::invalid("旧数据库存在未处理的日志，请先恢复旧库"));
            }
        }
        return Ok(());
    }
    convert::offline(&path)?;
    let db = open_probe(&path)?;
    crate::migration::validate_database(&db)?;
    if has_legacy_data(&db)? {
        return Err(AppError::invalid(
            "旧库仍有作品、收藏或任务，请先完成图库升级",
        ));
    }
    Ok(())
}

pub(super) fn has_legacy_data(db: &Connection) -> AppResult<bool> {
    for table in
        convert::TABLES
            .into_iter()
            .chain(["bookmark_subs", "download_queue", "sub_downloads"])
    {
        if db
            .prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'")?
            .exists([table])?
            && db
                .prepare(&format!("SELECT 1 FROM {table} LIMIT 1"))?
                .exists([])?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn preflight(ctx: &LibraryContext) -> AppResult<()> {
    catalog::validate(ctx)?;
    // No implicit create, no user data writes. Check SQLite can reserve a
    // write transaction and release it before the final offline probe.
    let path = ctx.database();
    if fs::metadata(&path)?.permissions().readonly() {
        return Err(AppError::invalid("目标图库数据库只读，无法启用"));
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN IMMEDIATE; ROLLBACK;",
    )
    .map_err(|_| AppError::invalid("无法写入目标图库，请检查文件权限和占用情况"))?;
    Ok(())
}

pub(crate) fn activate(d: &DevicePaths, expected: Selection, target: Uuid) -> AppResult<Selection> {
    activate_with_root(d, expected, target, None).map(|(s, _)| s)
}

pub(super) fn activate_with_root(
    d: &DevicePaths,
    expected: Selection,
    target: Uuid,
    relocation: Option<&Path>,
) -> AppResult<(Selection, std::path::PathBuf)> {
    let _exclusive = upgrade::lock(d)?;
    let reg = Registry::load(d).map_err(catalog::registry_error)?;
    if reg.selection() != expected {
        return Err(stale());
    }
    let phase = upgrade::progress(d)?.map(|(_, p, _, _)| p);
    if !matches!(phase, None | Some(Phase::Reverted | Phase::Active)) {
        return Err(AppError::invalid(
            "上次升级尚未结束，请先继续或放弃本次升级",
        ));
    }
    if expected.id.is_none() {
        if upgrade::completed(d)? || phase == Some(Phase::Active) || expected.activation.is_some() {
            return Err(AppError::invalid(
                "缺少已启用图库的登记信息，请检查设备登记表",
            ));
        }
        require_empty_legacy(d)?;
    }
    if expected.id == Some(target) && relocation.is_none() {
        return Err(AppError::invalid("该图库已经启用"));
    }
    let registered = reg
        .entries()
        .find(|(id, _)| *id == target)
        .map(|(_, p)| p)
        .ok_or_else(|| AppError::invalid("目标图库未登记，请重新加载列表"))?;
    if let Some(root) = relocation {
        if expected.id != Some(target) {
            return Err(stale());
        }
        catalog::check_root(d, root, None, Some(target))?;
    }
    // A root could have been replaced with a junction since registration.
    for part in relocation.unwrap_or(registered).ancestors() {
        if !probe::entry(part)?.is_some_and(|m| m.is_dir()) {
            return Err(catalog::issue(Probe::Offline));
        }
    }
    let status = match relocation {
        Some(root) => probe::inspect(root, Some(target)),
        None => reg.status(target).map_err(catalog::registry_error)?,
    };
    let ctx = match status {
        Probe::Ready(ctx) => ctx,
        other => return Err(catalog::issue(other)),
    };
    preflight(&ctx)?;
    let root = dunce::simplified(ctx.root()).to_owned();
    let selection =
        Registry::select_registered(d, expected, &ctx, super::new_id()?, relocation.is_some())
            .map_err(catalog::registry_error)?;
    Ok((selection, root))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::schema;

    fn fixture() -> (tempfile::TempDir, DevicePaths, Uuid, Uuid) {
        let temp = tempfile::tempdir().unwrap();
        let d = DevicePaths(temp.path().join("device"));
        fs::create_dir(&d.0).unwrap();
        let make = |name: &str| {
            let root = temp.path().join(name);
            fs::create_dir(&root).unwrap();
            let id = catalog::create(&root, name).unwrap();
            Connection::open(root.join(".pixowo/library.db"))
                .unwrap()
                .execute(
                    "INSERT INTO artworks(id,pixiv_id,title) VALUES(1,777,?)",
                    [name],
                )
                .unwrap();
            assert_eq!(Registry::register(&d, &root).unwrap(), id);
            id
        };
        let a = make("A");
        let b = make("B");
        (temp, d, a, b)
    }

    fn title(d: &DevicePaths) -> String {
        let root = runtime::active(d).unwrap().unwrap().root;
        open_probe(&root.join(".pixowo/library.db"))
            .unwrap()
            .query_row("SELECT title FROM artworks WHERE pixiv_id=777", [], |r| {
                r.get(0)
            })
            .unwrap()
    }

    fn reject(d: &DevicePaths, expected: Selection, id: Uuid) {
        let before = fs::read(d.registry()).unwrap();
        assert!(activate(d, expected, id).is_err());
        assert_eq!(fs::read(d.registry()).unwrap(), before);
    }

    #[test]
    fn round_trip_rejects_stale_selection_and_busy_device() -> AppResult<()> {
        let (_tmp, d, a, b) = fixture();
        let first = Selection::read(&d)?;
        assert_eq!(first.id, None);
        let a1 = activate(&d, first, a)?;
        assert_eq!(title(&d), "A");
        assert!(!d.legacy_db().exists());
        let job = a1.hold(&d)?;
        reject(&d, a1, b);
        drop(job);
        let guard = upgrade::lock(&d)?;
        reject(&d, a1, b);
        assert!(a1.hold(&d).is_err());
        drop(guard);
        reject(&d, a1, a);
        reject(&d, a1, Uuid::nil());
        let b1 = activate(&d, a1, b)?;
        assert_eq!(Selection::read(&d)?, b1);
        assert_eq!(title(&d), "B");
        reject(&d, a1, b);
        let a2 = activate(&d, b1, a)?;
        assert_eq!(title(&d), "A");
        assert_ne!(a1, a2);
        assert!(a1.hold(&d).is_err());
        assert!(a2.hold(&d).is_ok());
        reject(&d, a1, b);
        Ok(())
    }

    #[test]
    fn fresh_device_accepts_empty_schema_but_preserves_legacy_data() -> AppResult<()> {
        let (_temp, d, a, _) = fixture();
        let first = Selection::read(&d)?;
        let db = Connection::open(d.legacy_db())?;
        db.execute_batch(schema::SCHEMA_SQL)?;
        db.execute_batch("INSERT INTO artworks(id,pixiv_id) VALUES(1,777)")?;
        drop(db);
        reject(&d, first, a);
        Connection::open(d.legacy_db())?.execute_batch(
            "DELETE FROM artworks; INSERT INTO bookmark_subs(pixiv_user_id) VALUES(4)",
        )?;
        reject(&d, first, a);
        Connection::open(d.legacy_db())?.execute_batch("DELETE FROM bookmark_subs")?;
        let before = convert::hash(&d.legacy_db())?;
        fs::write(d.0.join("library.db-wal"), b"keep")?;
        reject(&d, first, a);
        assert_eq!(fs::read(d.0.join("library.db-wal"))?, b"keep");
        fs::remove_file(d.0.join("library.db-wal"))?;
        activate(&d, first, a)?;
        assert_eq!(convert::hash(&d.legacy_db())?, before);
        Ok(())
    }

    #[test]
    fn bad_target_does_not_replace_working_selection() -> AppResult<()> {
        let (tmp, d, a, b) = fixture();
        let current = activate(&d, Selection::read(&d)?, a)?;
        let root = tmp.path().join("B");
        let dir = root.join(".pixowo");
        let moved = tmp.path().join("moved");
        fs::rename(&root, &moved)?;
        reject(&d, current, b);
        assert!(!root.exists());
        fs::rename(&moved, &root)?;
        let wal = dir.join("library.db-wal");
        fs::write(&wal, b"keep")?;
        reject(&d, current, b);
        assert_eq!(fs::read(&wal)?, b"keep");
        fs::remove_file(wal)?;
        convert::write_manifest(&dir, a, "copy")?;
        reject(&d, current, b);
        convert::write_manifest(&dir, b, "B")?;
        let db = dir.join("library.db");
        Connection::open(&db)?.execute_batch("UPDATE artworks SET local_path='../escape.jpg'")?;
        reject(&d, current, b);
        fs::write(&db, b"bad")?;
        reject(&d, current, b);
        assert_eq!(title(&d), "A");
        Ok(())
    }
}
