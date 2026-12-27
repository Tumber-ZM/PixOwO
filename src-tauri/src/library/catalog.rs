//! Local catalog management. Registration never changes the active library.
use super::{
    convert,
    media::MediaRoot,
    probe::{self, Probe},
    registry::{self, Registry},
    runtime, LibraryContext,
};
use crate::{
    commands::settings,
    db::{self, access::open_probe, schema},
    error::{AppError, AppResult},
    platform::paths::{self, DevicePaths},
};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Serialize)]
pub(crate) struct Item {
    id: Uuid,
    root: PathBuf,
    active: bool,
    selection: super::switching::Selection,
    name: Option<String>,
    counts: Option<Counts>,
    error: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
struct Counts {
    works: i64,
    images: i64,
    authors: i64,
}

fn counts(db: &Connection) -> AppResult<Counts> {
    Ok(db.query_row("SELECT (SELECT count(*) FROM artworks),(SELECT count(*) FROM images),(SELECT count(*) FROM authors)",[],|r|Ok(Counts{works:r.get(0)?,images:r.get(1)?,authors:r.get(2)?}))?)
}

pub(super) fn issue(p: Probe) -> AppError {
    AppError::invalid(match p {
        Probe::Offline => "目录未连接或已移动",
        Probe::PendingJournal => "数据库仍有日志，请在原设备正常退出 PixOwO 后再添加",
        Probe::Empty | Probe::Unmanaged | Probe::MissingManifest => {
            "未找到图库，请选择包含 .pixowo 的图片目录"
        }
        Probe::Legacy => "旧版数据库需要先升级",
        Probe::UnsupportedVersion => "图库格式版本不兼容",
        Probe::IdentityMismatch => "目录中的图库编号与登记记录不符",
        Probe::Unreadable(_) | Probe::DatabaseUnavailable => "无法读取图库，请检查权限和设备连接",
        _ => "图库清单或数据库不完整",
    })
}

pub(super) fn registry_error(e: registry::Error) -> AppError {
    match e {
        registry::Error::Duplicate => AppError::invalid("该图库已登记，副本也使用相同的图库编号"),
        registry::Error::Overlap => AppError::invalid("目录与已登记图库重叠"),
        registry::Error::Unavailable(p) => issue(p),
        other => AppError::invalid(format!("无法更新图库登记表，{other}")),
    }
}

fn list(d: &DevicePaths) -> AppResult<Vec<Item>> {
    list_items(d, false)
}

fn list_items(d: &DevicePaths, active_only: bool) -> AppResult<Vec<Item>> {
    let reg = Registry::load(d).map_err(registry_error)?;
    let mut rows = vec![];
    for (id, path) in reg.entries() {
        let active = reg.active_id() == Some(id);
        if active_only && !active {
            continue;
        }
        let mut row = Item {
            id,
            root: dunce::simplified(path).to_owned(),
            active,
            selection: reg.selection(),
            name: reg.display_name(id).map(str::to_owned),
            counts: None,
            error: None,
        };
        let result = (|| -> AppResult<Counts> {
            let probe = if active {
                probe::live(path, id)
            } else {
                probe::inspect(path, Some(id))
            };
            let ctx = match probe {
                Probe::Ready(c) => c,
                other => return Err(issue(other)),
            };
            row.name.get_or_insert_with(|| ctx.name().to_owned());
            if active {
                let conn = db::open(&row.root.join(".pixowo/library.db"))?;
                counts(&conn)
            } else {
                counts(&open_probe(&ctx.database())?)
            }
        })();
        match result {
            Ok(c) => row.counts = Some(c),
            Err(e) => row.error = Some(e.message),
        }
        rows.push(row);
    }
    // Keep switches in registration order across activations.
    Ok(rows)
}

// Validate on disk before registering. Never attach a foreign DB to the running connection.
pub(super) fn validate(ctx: &LibraryContext) -> AppResult<()> {
    let db = open_probe(&ctx.database())?;
    let model = Connection::open_in_memory()?;
    convert::init_portable(&model)?;
    if db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view') LIMIT 1")?
        .exists([])?
        || db.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err(issue(Probe::InvalidDatabase));
    }
    let mut tables = db.prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'",
    )?;
    for table in tables.query_map([], |r| r.get::<_, String>(0))? {
        if !convert::TABLES.contains(&table?.as_str()) {
            return Err(issue(Probe::InvalidDatabase));
        }
    }
    for table in convert::TABLES {
        if schema::table_columns(&model, table)? != schema::table_columns(&db, table)? {
            return Err(AppError::invalid("数据库结构与当前图库版本不兼容"));
        }
    }
    for dir in [ctx.raw(), ctx.avatars(), ctx.thumbnails(), ctx.metadata()] {
        if probe::entry(&dir)?.is_some_and(|m| !m.is_dir()) {
            return Err(issue(Probe::InvalidLayout));
        }
    }
    let media = MediaRoot::new(ctx.root())?;
    let mut q=db.prepare("SELECT path FROM images UNION SELECT local_path FROM artworks WHERE local_path IS NOT NULL")?;
    for path in q.query_map([], |r| r.get::<_, String>(0))? {
        media.resolve(Path::new(&path?), true)?;
    }
    Ok(())
}

fn checked_name(name: &str) -> AppResult<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        return Err(AppError::invalid("图库名称应为 1 至 64 个可见字符"));
    }
    Ok(name)
}

pub(super) fn create(root: &Path, name: &str) -> AppResult<Uuid> {
    let name = checked_name(name)?;
    if fs::read_dir(root)?.next().transpose()?.is_some() {
        return Err(AppError::invalid(
            "新图库需要空目录，已有图库请使用「添加已有图库」",
        ));
    }
    let id = super::new_id()?;
    let stage = tempfile::Builder::new()
        .prefix(".pixowo-stage-")
        .tempdir_in(root)?;
    let internal = stage.path().join(".pixowo");
    fs::create_dir(&internal)?;
    for dir in ["avatars", "raw", "thumbnails", "metadata"] {
        fs::create_dir(internal.join(dir))?;
    }
    let db = Connection::open(internal.join("library.db"))?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;",
    )?;
    convert::init_portable(&db)?;
    drop(db);
    convert::write_manifest(&internal, id, name)?;
    if !matches!(probe::inspect(stage.path(), Some(id)), Probe::Ready(_)) {
        return Err(issue(Probe::InvalidDatabase));
    }
    for item in fs::read_dir(root)? {
        if item?.path() != stage.path() {
            return Err(AppError::invalid("目录内容已改变，请重新选择空目录"));
        }
    }
    fs::rename(internal, root.join(".pixowo"))?;
    Ok(id)
}

fn register(
    d: &DevicePaths,
    root: &Path,
    name: Option<&str>,
    legacy: Option<&Path>,
) -> AppResult<Uuid> {
    let _lock = catalog_lock(d)?;
    check_root(d, root, legacy, None)?;
    register_checked(d, root, name)
}

fn catalog_lock(d: &DevicePaths) -> AppResult<fs::File> {
    probe::entry(&d.0.join("catalog.lock"))?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(d.0.join("catalog.lock"))?;
    lock.try_lock()
        .map_err(|_| AppError::invalid("正在登记图库，请稍后重试"))?;
    Ok(lock)
}

pub(super) fn check_root(
    d: &DevicePaths,
    root: &Path,
    legacy: Option<&Path>,
    replacing: Option<Uuid>,
) -> AppResult<()> {
    MediaRoot::new(root)?;
    for part in root.ancestors() {
        if !probe::entry(part)?.is_some_and(|m| m.is_dir()) {
            return Err(issue(Probe::Offline));
        }
        if part != root && probe::entry(&part.join(".pixowo"))?.is_some() {
            return Err(AppError::invalid("不能在其他图库内部登记图库"));
        }
    }
    let reg = Registry::load(d).map_err(registry_error)?;
    let key = registry::key(root).map_err(registry_error)?;
    let device = registry::key(&d.0).map_err(registry_error)?;
    if device.starts_with(&key) || key.starts_with(&device) {
        return Err(AppError::invalid("图库目录不能与设备数据目录重叠"));
    }
    for other in reg
        .entries()
        .filter(|(id, _)| Some(*id) != replacing)
        .map(|(_, path)| path)
        .chain(legacy)
    {
        let other = registry::key(other).map_err(registry_error)?;
        if key.starts_with(&other) || other.starts_with(&key) {
            return Err(registry_error(registry::Error::Overlap));
        }
    }
    Ok(())
}

fn register_checked(d: &DevicePaths, root: &Path, name: Option<&str>) -> AppResult<Uuid> {
    let expected = if let Some(name) = name {
        Some(create(root, name)?)
    } else {
        None
    };
    let result = (|| {
        let ctx = match probe::inspect(root, expected) {
            Probe::Ready(c) => c,
            p => return Err(issue(p)),
        };
        validate(&ctx)?;
        Registry::register_expected(d, root, Some(ctx.id())).map_err(registry_error)
    })();
    result.map_err(|e| {
        if expected.is_some() {
            AppError::invalid(format!(
                "图库已创建，登记失败。可用「添加已有图库」重试。{}",
                e.message
            ))
        } else {
            e
        }
    })
}

fn legacy_root(d: &DevicePaths) -> AppResult<Option<PathBuf>> {
    if runtime::active(d)?.is_none() {
        return Ok(settings::image_source_dir()?.map(PathBuf::from));
    }
    Ok(None)
}

fn add(root: PathBuf, name: Option<String>) -> AppResult<Uuid> {
    let _lease = runtime::hold_current()?;
    let d = DevicePaths(paths::data_dir()?);
    let legacy = legacy_root(&d)?;
    register(&d, &root, name.as_deref(), legacy.as_deref())
}

fn relocate(d: &DevicePaths, id: Uuid, root: &Path, legacy: Option<&Path>) -> AppResult<()> {
    let _lock = catalog_lock(d)?;
    check_root(d, root, legacy, Some(id))?;
    let ctx = match probe::inspect(root, Some(id)) {
        Probe::Ready(ctx) => ctx,
        other => return Err(issue(other)),
    };
    validate(&ctx)?;
    Registry::relocate(d, id, root).map_err(registry_error)
}

#[tauri::command]
pub(crate) async fn library_relocate(id: Uuid, root: PathBuf) -> AppResult<()> {
    super::worker(move || {
        let _lease = runtime::hold_current()?;
        let d = DevicePaths(paths::data_dir()?);
        relocate(&d, id, &root, legacy_root(&d)?.as_deref())
    })
    .await
}

#[tauri::command]
pub(crate) async fn library_rename(id: Uuid, name: String) -> AppResult<()> {
    super::worker(move || {
        let _lease = runtime::hold_current()?;
        let d = DevicePaths(paths::data_dir()?);
        Registry::rename(&d, id, checked_name(&name)?.to_owned()).map_err(registry_error)
    })
    .await
}

#[tauri::command]
pub(crate) async fn library_detach(id: Uuid) -> AppResult<()> {
    super::worker(move || {
        let _lease = runtime::hold_current()?;
        let d = DevicePaths(paths::data_dir()?);
        Registry::detach(&d, id).map_err(registry_error)
    })
    .await
}

#[tauri::command]
pub(crate) async fn library_list(active_only: Option<bool>) -> AppResult<Vec<Item>> {
    super::worker(move || list_items(&DevicePaths(paths::data_dir()?), active_only.unwrap_or(false)))
        .await
}
#[tauri::command]
pub(crate) async fn library_add(root: PathBuf) -> AppResult<Uuid> {
    super::worker(move || add(root, None)).await
}
#[tauri::command]
pub(crate) async fn library_create(root: PathBuf, name: String) -> AppResult<Uuid> {
    super::worker(move || add(root, Some(name))).await
}

#[cfg(test)]
pub(super) fn check_live_registration(d: &DevicePaths, folder: &Path, id: Uuid) -> Uuid {
    let root = folder.join("unused");
    fs::create_dir(&root).unwrap();
    let new_id = add(root, Some("unused".into())).unwrap();
    let rows = list(d).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].id, id);
    assert!(rows[0].active);
    assert_eq!(rows[0].counts.as_ref().unwrap().works, 1);
    assert_eq!(rows[1].id, new_id);
    assert!(!rows[1].active);
    assert_eq!(rows[1].counts.as_ref().unwrap().works, 0);
    new_id
}

#[cfg(test)]
mod tests {
    use super::*;
    fn folder(base: &Path, name: &str) -> PathBuf {
        let p = base.join(name);
        fs::create_dir(&p).unwrap();
        p
    }
    #[test]
    fn maintain_libraries_without_moving_or_deleting_files() -> AppResult<()> {
        use super::super::switching::{activate, activate_with_root};
        let tmp = tempfile::tempdir()?;
        let base = tmp.path();
        let d = DevicePaths(folder(base, "device"));
        let a = folder(base, "A");
        let b = folder(base, "B");
        let first = register(&d, &a, Some("A"), None)?;
        let second = register(&d, &b, Some("B"), None)?;
        let selected = activate(&d, list(&d)?[0].selection, first)?;
        assert!(Registry::detach(&d, first).is_err());
        assert!(checked_name("  ").is_err());
        Registry::rename(&d, first, "Custom".into()).unwrap();
        assert_eq!(runtime::active(&d)?.unwrap().name, "Custom");
        let before = fs::read(d.registry())?;
        assert!(relocate(&d, second, &a, None).is_err());
        let wrong = folder(base, "wrong");
        create(&wrong, "wrong")?;
        assert!(relocate(&d, second, &wrong, None).is_err());
        assert!(activate_with_root(&d, selected, first, Some(&wrong)).is_err());
        assert_eq!(fs::read(d.registry())?, before);
        let moved = base.join("moved");
        fs::rename(a, &moved)?;
        assert!(relocate(&d, first, &moved, None).is_err());
        let (next, _) = activate_with_root(&d, selected, first, Some(&moved))?;
        assert_ne!(next, selected);
        assert_eq!(runtime::active(&d)?.unwrap().name, "Custom");
        let moved_b = base.join("moved-b");
        fs::rename(b, &moved_b)?;
        relocate(&d, second, &moved_b, None)?;
        let manifest = moved_b.join(".pixowo/library.json");
        let original = fs::read(&manifest)?;
        Registry::rename(&d, second, "Local".into()).unwrap();
        assert_eq!(list(&d)?[1].name.as_deref(), Some("Local"));
        Registry::detach(&d, second).unwrap();
        assert_eq!(fs::read(manifest)?, original);
        assert_eq!(register(&d, &moved_b, None, None)?, second);
        assert_eq!(list(&d)?[1].name.as_deref(), Some("B"));
        Ok(())
    }

    #[test]
    fn activation_keeps_registration_order() -> AppResult<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path();
        let d = DevicePaths(folder(base, "device"));
        let a = register(&d, &folder(base, "A"), Some("A"), None)?;
        let b = register(&d, &folder(base, "B"), Some("B"), None)?;
        let selected = super::super::switching::activate(&d, list(&d)?[1].selection, b)?;
        let rows = list(&d)?;
        let current = list_items(&d, true)?;
        assert_eq!(current.len(), 1);
        assert_eq!(current[0].id, b);
        assert_eq!((rows[0].id, rows[1].id), (a, b));
        assert!(!rows[0].active && rows[1].active);
        assert!(rows.iter().all(|row| row.selection == selected));
        Ok(())
    }

    #[test]
    fn create_add_and_list_without_activation() -> AppResult<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path();
        let d = DevicePaths(folder(base, "device"));
        let a = folder(base, "图 A");
        let id = register(&d, &a, Some("  第一库  "), None)?;
        let rows = list(&d)?;
        assert_eq!(rows[0].name.as_deref(), Some("第一库"));
        assert_eq!(
            rows[0].counts,
            Some(Counts {
                works: 0,
                images: 0,
                authors: 0
            })
        );
        assert!(!rows[0].active);
        assert!(!d.tasks().exists() && !d.legacy_db().exists());
        let b = folder(base, "B");
        let second = create(&b, "existing")?;
        let file = b.join(".pixowo/library.db");
        Connection::open(&file)?.execute_batch("INSERT INTO artworks(id,pixiv_id) VALUES(1,12345);INSERT INTO images(artwork_id,page,path) VALUES(1,0,'a.jpg')")?;
        let before = convert::hash(&file)?;
        assert_eq!(register(&d, &b, None, None)?, second);
        assert_eq!(convert::hash(&file)?, before);
        assert!(!file.with_file_name("library.db-wal").exists());
        let rows = list(&d)?;
        assert_eq!(
            rows[1].counts,
            Some(Counts {
                works: 1,
                images: 1,
                authors: 0
            })
        );
        assert!(rows.iter().all(|i| !i.active));
        let copy = folder(base, "copy");
        create(&copy, "copy")?;
        convert::write_manifest(&copy.join(".pixowo"), id, "copy")?;
        assert!(register(&d, &copy, None, None).is_err());
        fs::rename(&a, base.join("moved"))?;
        let rows = list(&d)?;
        assert!(rows[0].error.is_some() && rows[1].error.is_none());
        assert!(!a.exists());
        Ok(())
    }
    #[test]
    fn protect_current_and_reject_invalid_candidates() -> AppResult<()> {
        let tmp = tempfile::tempdir()?;
        let base = tmp.path();
        let d = DevicePaths(folder(base, "device"));
        let a = folder(base, "A");
        let id = create(&a, "active")?;
        Registry::activate_upgrade(&d, &a, id).unwrap();
        let b = folder(base, "B");
        register(&d, &b, Some("B"), None)?;
        let other = folder(base, "other");
        create(&other, "existing")?;
        register(&d, &other, None, None)?;
        assert_eq!(runtime::active(&d)?.unwrap().id, id);
        let before = fs::read(d.registry())?;
        let nested = folder(&a, "nested");
        let empty = folder(base, "empty");
        for p in [&nested, &d.0, &b, base] {
            assert!(register(&d, p, Some("no"), None).is_err());
        }
        assert!(register(&d, &empty, Some(" "), None).is_err());
        assert!(register(&d, &empty, None, None).is_err());
        assert!(register(&d, &empty, Some("no"), Some(&empty)).is_err());
        assert!(!empty.join(".pixowo").exists() && !nested.join(".pixowo").exists());
        fs::write(empty.join("original.jpg"), b"keep")?;
        assert!(register(&d, &empty, Some("no"), None).is_err());
        assert_eq!(fs::read(empty.join("original.jpg"))?, b"keep");
        let pending = folder(base, "pending");
        create(&pending, "pending")?;
        let wal = pending.join(".pixowo/library.db-wal");
        fs::write(&wal, b"keep")?;
        assert!(register(&d, &pending, None, None).is_err());
        assert_eq!(fs::read(&wal)?, b"keep");
        let bad = folder(base, "bad");
        create(&bad, "bad")?;
        let file = bad.join(".pixowo/library.db");
        Connection::open(&file)?.execute_batch(
            "INSERT INTO artworks(id,pixiv_id,local_path) VALUES(1,12345,'../escape.jpg')",
        )?;
        assert!(register(&d, &bad, None, None).is_err());
        assert_eq!(fs::read(d.registry())?, before);
        Ok(())
    }
}
