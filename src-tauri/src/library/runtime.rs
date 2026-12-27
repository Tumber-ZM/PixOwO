//! Resolve only the registered active library. Offline probes reject journals; live
//! connections must tolerate the WAL created by other readers of the same library.
use super::{
    media::MediaRoot,
    probe,
    registry::Registry,
    upgrade::{completed, progress, Phase},
};
use crate::{
    error::{AppError, AppResult},
    platform::paths::{self, DevicePaths, DB_FILE_NAME},
};
use rusqlite::Connection;
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

fn unavailable() -> AppError {
    AppError::invalid("当前图库不可用或升级尚未完成，已停止访问以保护原库")
}

pub(crate) struct Active {
    pub root: PathBuf,
    pub name: String,
    pub id: Uuid,
}

pub(crate) fn active(device: &DevicePaths) -> AppResult<Option<Active>> {
    let state = progress(device)?;
    let registry = Registry::load(device).map_err(|_| unavailable())?;
    let id = match (registry.active_id(), &state) {
        (None, None | Some((_, Phase::Reverted, _, _))) if !completed(device)? => return Ok(None),
        (Some(id), None | Some((_, Phase::Active | Phase::Reverted, _, _))) => id,
        _ => return Err(unavailable()),
    };
    let (_, registered) = registry
        .entries()
        .find(|(k, _)| *k == id)
        .ok_or_else(unavailable)?;
    let root = dunce::simplified(registered).to_owned();
    let probe::Probe::Ready(context) = probe::live(&root, id) else {
        return Err(unavailable());
    };
    MediaRoot::new(&root)?;
    Ok(Some(Active {
        root,
        id,
        name: registry.display_name(id).unwrap_or(context.name()).to_owned(),
    }))
}

pub(crate) fn current() -> AppResult<Option<Active>> {
    active(&DevicePaths(paths::data_dir()?))
}

pub(crate) fn legacy_only() -> AppResult<()> {
    if current()?.is_some() {
        return Err(AppError::invalid(
            "独立图库不支持旧项目导入或按文件名重新关联",
        ));
    }
    Ok(())
}

pub(crate) fn portable(path: &Path) -> bool {
    path.parent()
        .and_then(Path::file_name)
        .is_some_and(|p| p.eq_ignore_ascii_case(".pixowo"))
}

// Hold a shared OS lock for the full lifetime of a connection, including background writes.
pub(crate) fn lease(device: &DevicePaths, path: &Path) -> AppResult<fs::File> {
    let lock = device.0.join("upgrade.lock");
    probe::entry(&lock)?;
    let file = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock)?;
    file.try_lock_shared()
        .map_err(|_| AppError::invalid("正在升级或切换图库，请稍后重试"))?;
    let expected = active(device)?
        .map(|a| a.root.join(".pixowo").join(DB_FILE_NAME))
        .unwrap_or_else(|| device.legacy_db());
    if path != expected {
        return Err(unavailable());
    }
    Ok(file)
}

pub(crate) fn hold_current() -> AppResult<fs::File> {
    let device = DevicePaths(paths::data_dir()?);
    lease(&device, &paths::db_path()?)
}

pub(crate) fn connection_lease(path: &Path) -> AppResult<Option<fs::File>> {
    let device = DevicePaths(paths::data_dir()?);
    if path == device.legacy_db() || portable(path) {
        return lease(&device, path).map(Some);
    }
    Ok(None)
}

pub(crate) struct StoredPaths(Option<MediaRoot>);
impl StoredPaths {
    pub fn new(conn: &Connection) -> AppResult<Self> {
        let Some(path) = conn.path().map(Path::new).filter(|p| portable(p)) else {
            return Ok(Self(None));
        };
        let root = path
            .parent()
            .and_then(Path::parent)
            .ok_or_else(unavailable)?;
        Ok(Self(Some(MediaRoot::new(root)?)))
    }
    pub fn is_portable(&self) -> bool {
        self.0.is_some()
    }
    pub fn read(&self, raw: &str) -> AppResult<String> {
        match &self.0 {
            None => Ok(raw.to_owned()),
            Some(root) => Ok(root
                .resolve(Path::new(raw), true)?
                .to_string_lossy()
                .into_owned()),
        }
    }
    pub fn write(&self, path: &Path) -> AppResult<String> {
        match &self.0 {
            None => Ok(path.to_string_lossy().into_owned()),
            Some(root) => root.relative(path),
        }
    }
    pub fn missing(&self, base: &Path, path: &Path) -> AppResult<String> {
        if self.0.is_none() {
            return self.write(path);
        }
        let rel = path
            .strip_prefix(base)
            .map_err(|_| unavailable())?
            .to_str()
            .ok_or_else(unavailable)?
            .replace('\\', "/");
        if Path::new(&self.read(&rel)?) != path {
            return Err(unavailable());
        }
        Ok(rel)
    }
    pub fn optional(&self, value: &mut Option<String>) -> AppResult<()> {
        if let Some(raw) = value {
            *raw = self.read(raw)?;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        commands::{artworks, browse, download, scanner},
        db,
        library::{tasks, upgrade},
        models::ListQuery,
    };

    #[test]
    fn upgraded_gallery_runtime() {
        // Separate process because the device path is pinned on first access.
        let Some(folder) = std::env::var_os("PIXOWO_RUNTIME_FIXTURE") else {
            let tmp = crate::library::library_tempdir().unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "library::runtime::tests::upgraded_gallery_runtime",
                    "--nocapture",
                ])
                .env("PIXOWO_RUNTIME_FIXTURE", tmp.path())
                .env("PIXIV_ARCHIVE_DATA_DIR", tmp.path().join("device"))
                .status()
                .unwrap();
            assert!(status.success());
            return;
        };
        let folder = PathBuf::from(folder);
        let d = DevicePaths(paths::data_dir().unwrap());
        assert_eq!(d.0, folder.join("device"));
        let root = folder.join("图片");
        fs::create_dir(&root).unwrap();
        let path = root.join("12345678_p0.png");
        let write = |p: &Path, color| {
            image::RgbImage::from_pixel(3, 2, image::Rgb([color, 9, 0]))
                .save(p)
                .unwrap()
        };
        write(&path, 1u8);
        let id = Uuid::from_u128(5);
        let scan = |conn: &Connection| {
            scanner::scan(
                conn,
                &paths::library_data_dir().unwrap(),
                &scanner::ScanOptions {
                    root: root.clone(),
                    recursive: true,
                    generate_thumbnails: false,
                },
                &false.into(),
                |_| {},
            )
            .unwrap()
        };
        let old = db::init(&d.legacy_db()).unwrap();
        assert_eq!(scan(&old).imported, 1);
        assert!(upgrade::upgrade(&d, &root, id, "demo").is_err());
        drop(old);
        upgrade::upgrade(&d, &root, id, "demo").unwrap();
        let db_path = paths::db_path().unwrap();
        assert_eq!(db_path, root.join(".pixowo/library.db"));
        assert!(db::open(&d.legacy_db()).is_err());
        assert!(legacy_only().is_err());
        let (conn, _) = db::ensure_ready(&db_path).unwrap();
        let other = db::open(&paths::db_path().unwrap()).unwrap();
        let settings = crate::commands::settings::view().unwrap();
        assert_eq!(settings.active_library_id, Some(id.to_string()));
        assert_eq!(settings.image_source_dir.as_deref(), root.to_str());
        use crate::library::switching::{activate, Selection};
        let inactive = crate::library::catalog::check_live_registration(&d, &folder, id);
        let first = Selection::read(&d).unwrap();
        assert!(activate(&d, first, inactive).is_err());
        assert_eq!(paths::db_path().unwrap(), db_path);
        assert!(upgrade::rollback(&d, &root, id, "demo").is_err());
        drop(other);
        drop(conn);
        assert!(upgrade::rollback(&d, &root, id, "demo").is_err());
        assert_eq!(paths::db_path().unwrap(), db_path);
        let conn = db::open(&db_path).unwrap();
        assert_eq!(scan(&conn).duplicates, 1);
        let list = artworks::list_page_with(&conn, &ListQuery::default()).unwrap();
        let card = &list.items[0];
        assert_eq!(card.source_path.as_deref(), path.to_str());
        let detail = artworks::get_artwork_with(&conn, card.id).unwrap();
        assert_eq!(detail.images[0].path, path.to_str().unwrap());
        assert_eq!(detail.local_path.as_deref(), path.to_str());
        let second = root.join("23456789_p0.png");
        write(&second, 2);
        assert_eq!(scan(&conn).imported, 1);
        fs::create_dir(root.join("nested")).unwrap();
        fs::rename(&second, root.join("nested/23456789_p0.png")).unwrap();
        assert_eq!(scan(&conn).relinked, 1);
        assert_eq!(scan(&conn).duplicates, 2);
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM images WHERE path='nested/23456789_p0.png'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert!(StoredPaths::new(&conn)
            .unwrap()
            .read("../outside.jpg")
            .is_err());
        let who = tasks::Executor {
            account: "a1",
            user_id: 17,
        };
        tasks::attach(&conn, &d, id, &who).unwrap();
        browse::add_sub_with(&conn, 88, "public").unwrap();
        assert!(browse::ensure_self_sub(&conn, 17, Some("name")).unwrap());
        browse::toggle_sub_auto_with(&conn, 88).unwrap();
        download::enqueue(&conn, 42).unwrap();
        assert_eq!(download::pending_queue(&conn, 10).unwrap(), vec![42]);
        download::fail_queue_item(&conn, 42, "offline").unwrap();
        assert!(download::pending_queue(&conn, 10).unwrap().is_empty());
        let second = db::open(&db_path).unwrap();
        tasks::attach(
            &second,
            &d,
            id,
            &tasks::Executor {
                account: "a1",
                user_id: 18,
            },
        )
        .unwrap();
        assert!(browse::list_subs_with(&second).unwrap().is_empty());
        assert_eq!(download::queue_len(&second).unwrap(), 0);
        browse::add_sub_with(&second, 88, "public").unwrap();
        download::enqueue(&second, 42).unwrap();
        assert!(browse::remove_sub_with(&conn, 88).unwrap());
        download::complete_queue_item(&conn, 42).unwrap();
        assert_eq!(browse::list_subs_with(&second).unwrap().len(), 1);
        assert_eq!(download::queue_len(&second).unwrap(), 1);
        assert_eq!(conn.query_row("SELECT count(*) FROM main.sqlite_schema WHERE name IN ('download_queue','bookmark_subs','sub_downloads','muted_tags','muted_users')",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        // A backup from the same directory with another UUID must be rejected.
        let archive = folder.join("independent.zip");
        crate::commands::migration::write_bundle(&root.join(".pixowo"), &archive).unwrap();
        assert!(crate::commands::migration::read_bundle(&d.0, &archive, false).is_err());
        let other_zip = folder.join("foreign.zip");
        {
            use std::io::Write;
            let mut zip = zip::ZipWriter::new(fs::File::create(&other_zip).unwrap());
            zip.start_file("manifest.json", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(
                serde_json::json!({"version":2,"library_id":Uuid::from_u128(6)})
                    .to_string()
                    .as_bytes(),
            )
            .unwrap();
            zip.finish().unwrap();
        }
        let err = crate::commands::migration::read_bundle(&root.join(".pixowo"), &other_zip, false)
            .unwrap_err();
        assert!(err.message.contains("当前独立图库"));
        conn.execute("UPDATE artworks SET title='changed'", [])
            .unwrap();
        drop(second);
        drop(conn);
        let result =
            crate::commands::migration::read_bundle(&root.join(".pixowo"), &archive, true).unwrap();
        assert!(result.relinked.is_none());
        let restored = db::open(&db_path).unwrap();
        assert_eq!(
            restored
                .query_row(
                    "SELECT count(*) FROM artworks WHERE title='changed'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        drop(restored);

        // Open B with exactly the same account and file name. The old connection
        // path must be unusable, and the queue must be scoped to this library.
        let selected = activate(&d, first, inactive).unwrap();
        let b_root = folder.join("unused");
        let b_db = paths::db_path().unwrap();
        assert_eq!(b_db, b_root.join(".pixowo/library.db"));
        assert_eq!(
            crate::commands::settings::image_source_dir()
                .unwrap()
                .as_deref(),
            b_root.to_str()
        );
        assert!(db::open(&db_path).is_err());
        let b = db::open(&b_db).unwrap();
        let same_user = tasks::Executor {
            account: "a1",
            user_id: 18,
        };
        tasks::attach(&b, &d, inactive, &same_user).unwrap();
        assert!(browse::list_subs_with(&b).unwrap().is_empty());
        assert_eq!(download::queue_len(&b).unwrap(), 0);
        download::enqueue(&b, 77).unwrap();
        let b_file = b_root.join("12345678_p0.png");
        write(&b_file, 9);
        b.execute_batch(
            "INSERT INTO artworks(id,pixiv_id,local_path) VALUES(1,12345678,'12345678_p0.png');
            INSERT INTO images(artwork_id,page,path) VALUES(1,0,'12345678_p0.png');",
        )
        .unwrap();
        let page = artworks::list_page_with(&b, &ListQuery::default()).unwrap();
        assert_eq!(page.items[0].source_path.as_deref(), b_file.to_str());
        assert!(activate(&d, selected, id).is_err());
        drop(b);
        let returned = activate(&d, selected, id).unwrap();
        assert_ne!(returned, first);
        assert!(first.hold(&d).is_err());
        let restored = db::open(&paths::db_path().unwrap()).unwrap();
        tasks::attach(&restored, &d, id, &same_user).unwrap();
        assert_eq!(download::pending_queue(&restored, 10).unwrap(), vec![42]);
        assert_eq!(browse::list_subs_with(&restored).unwrap().len(), 1);
        assert_eq!(
            artworks::get_artwork_with(&restored, card.id)
                .unwrap()
                .images[0]
                .path,
            path.to_str().unwrap()
        );
        drop(restored);
        fs::rename(&root, folder.join("offline")).unwrap();
        assert!(paths::db_path().is_err());
        assert!(!root.exists());
    }
}
