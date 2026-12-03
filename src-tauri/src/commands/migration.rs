use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use crate::db::{self, ExclusiveLibrary};
use crate::error::{AppError, AppResult};
use crate::migration::{ImportReport, import_legacy as run_import};
use crate::platform::paths;

fn stamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
        .to_string()
}

struct BundleStaging {
    path: PathBuf,
    keep: bool,
}

impl BundleStaging {
    fn create(parent: &Path) -> AppResult<Self> {
        let nonce = getrandom::u64()
            .map_err(|error| AppError::internal(format!("无法生成数据包临时目录名：{error}")))?;
        let path = parent.join(format!(".pixowo-bundle-{nonce:016x}"));
        std::fs::create_dir(&path)?;
        Ok(Self { path, keep: false })
    }
}

impl Drop for BundleStaging {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

fn copy_database(source: &Connection, destination: &mut Connection) -> AppResult<()> {
    let backup = Backup::new(source, destination)?;
    let mut blocked_since = None;
    loop {
        match backup.step(256)? {
            StepResult::Done => return Ok(()),
            StepResult::More => blocked_since = None,
            _ => {
                let since = blocked_since.get_or_insert_with(Instant::now);
                if since.elapsed() >= Duration::from_secs(5) {
                    return Err(AppError::new("DB_BUSY", "数据库正在写入，请稍后重试"));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

fn snapshot_database(source: &Connection, snapshot: &Path) -> AppResult<()> {
    let read = source.unchecked_transaction()?;
    // 打开读快照，避免其它连接继续提交时使分步备份反复从头开始。
    read.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))?;
    copy_database(&read, &mut Connection::open(snapshot)?)?;
    read.rollback()?;
    Ok(())
}

fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            total += dir_size(&path);
        } else if let Ok(meta) = entry.metadata() {
            total += meta.len();
        }
    }
    total
}

#[derive(Debug, Clone, Serialize)]
pub struct DataSizes {
    pub db: u64,
    pub thumbnails: u64,
    pub metadata: u64,
}

/// 设置页「数据迁移」顶部显示的当前数据大小。
#[tauri::command]
pub fn data_sizes() -> AppResult<DataSizes> {
    let data = paths::data_dir()?;
    let db = std::fs::metadata(data.join(paths::DB_FILE_NAME))
        .map(|meta| meta.len())
        .unwrap_or(0);
    Ok(DataSizes {
        db,
        thumbnails: dir_size(&data.join("thumbnails")),
        metadata: dir_size(&data.join("metadata")),
    })
}

/// 把库 + 缩略图 + 元数据打包成 zip（旧项目「导出数据包」）。
#[tauri::command]
pub async fn export_data_bundle(dest_dir: String) -> AppResult<String> {
    let data = paths::data_dir()?;
    let dest = PathBuf::from(dest_dir.trim());
    if !dest.is_dir() {
        return Err(AppError::invalid("导出目录不存在"));
    }
    tauri::async_runtime::spawn_blocking(move || -> AppResult<String> {
        let staging = BundleStaging::create(&dest)?;
        let archive = staging.path.join("bundle.zip");
        let nonce = getrandom::u64()
            .map_err(|error| AppError::internal(format!("无法生成数据包文件名：{error}")))?;
        let zip_path = dest.join(format!("pixowo-{}-{nonce:016x}.zip", stamp()));
        write_bundle(&data, &archive)?;
        std::fs::rename(archive, &zip_path)?;
        Ok(zip_path.to_string_lossy().to_string())
    })
    .await
    .map_err(|error| AppError::internal(format!("导出任务异常退出：{error}")))?
}

fn write_bundle(data: &Path, zip_path: &Path) -> AppResult<()> {
    let db_path = data.join(paths::DB_FILE_NAME);
    if !db_path.is_file() {
        return Err(AppError::not_found(
            "还没有数据库，先导入旧数据或扫描一次图片目录",
        ));
    }

    // 在线备份读取 SQLite 的一致视图，包含已经提交但仍在 WAL 的写入。
    let source = db::open(&db_path)?;
    let snapshot = zip_path.with_extension("sqlite");
    snapshot_database(&source, &snapshot)?;

    let file = std::fs::File::create(zip_path)?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    add_file(&mut zip, options, &snapshot, "library.db")?;
    add_dir(&mut zip, options, &data.join("thumbnails"), "thumbnails")?;
    add_dir(&mut zip, options, &data.join("metadata"), "metadata")?;

    let manifest = serde_json::json!({
        "version": 1,
        "created_at": stamp(),
        "app": "pixiv-archive-desktop",
    });
    zip.start_file("manifest.json", options)?;
    zip.write_all(manifest.to_string().as_bytes())?;
    zip.finish()?;
    Ok(())
}

fn add_file(
    zip: &mut zip::ZipWriter<std::fs::File>,
    options: zip::write::SimpleFileOptions,
    path: &Path,
    name: &str,
) -> AppResult<()> {
    zip.start_file(name, options)?;
    let mut file = std::fs::File::open(path)?;
    std::io::copy(&mut file, zip)?;
    Ok(())
}

fn add_dir(
    zip: &mut zip::ZipWriter<std::fs::File>,
    options: zip::write::SimpleFileOptions,
    root: &Path,
    prefix: &str,
) -> AppResult<usize> {
    if !root.is_dir() {
        return Ok(0);
    }
    let mut count = 0;
    for entry in walkdir::WalkDir::new(root) {
        let entry =
            entry.map_err(|error| AppError::internal(format!("读取备份资源失败：{error}")))?;
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(root)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        zip.start_file(format!("{prefix}/{rel}"), options)?;
        let mut file = std::fs::File::open(entry.path())?;
        std::io::copy(&mut file, zip)?;
        count += 1;
    }
    Ok(count)
}

#[derive(Debug, Clone, Serialize)]
pub struct RelinkReport {
    pub relinked: usize,
    pub missing: usize,
    pub ambiguous: usize,
}

/// 把库里失效的图片绝对路径按文件名重新关联到当前图片目录。
///
/// 同名多份时不动（宁可留缺失，也不猜错）。
#[tauri::command]
pub fn relink_images() -> AppResult<RelinkReport> {
    let source = relink_source()?;
    let mut conn = db::open(&paths::db_path()?)?;
    relink_with(&mut conn, &source)
}

fn relink_source() -> AppResult<PathBuf> {
    let source = crate::commands::settings::image_source_dir()?
        .map(PathBuf::from)
        .ok_or_else(|| AppError::invalid("还没有设置图片目录（设置 → 基础）"))?;
    if !source.is_dir() {
        return Err(AppError::invalid(format!(
            "图片目录不存在：{}",
            source.display()
        )));
    }
    Ok(source)
}

fn relink_with(conn: &mut Connection, source: &Path) -> AppResult<RelinkReport> {
    let mut index: std::collections::HashMap<String, Vec<PathBuf>> =
        std::collections::HashMap::new();
    for entry in walkdir::WalkDir::new(source)
        .into_iter()
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        index.entry(name).or_default().push(entry.into_path());
    }

    let tx = conn.transaction()?;
    let rows: Vec<(i64, String)> = {
        let mut stmt = tx.prepare("SELECT id, path FROM images")?;
        let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        mapped.collect::<Result<_, _>>()?
    };

    let mut relinked = 0usize;
    let mut missing = 0usize;
    let mut ambiguous = 0usize;

    for (id, path) in rows {
        if Path::new(&path).exists() {
            continue;
        }
        let name = Path::new(&path)
            .file_name()
            .map(|value| value.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        match index.get(&name) {
            None => missing += 1,
            Some(matches) if matches.len() > 1 => ambiguous += 1,
            Some(matches) => {
                tx.execute(
                    "UPDATE images SET path = ?1 WHERE id = ?2",
                    rusqlite::params![matches[0].to_string_lossy().to_string(), id],
                )?;
                relinked += 1;
            }
        }
    }

    if relinked > 0 {
        tx.execute(
            "UPDATE artworks SET local_path = (
                 SELECT i.path FROM images i WHERE i.artwork_id = artworks.id
                 ORDER BY i.page LIMIT 1
             ) WHERE id IN (SELECT artwork_id FROM images)",
            [],
        )?;
    }
    tx.commit()?;

    Ok(RelinkReport {
        relinked,
        missing,
        ambiguous,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct BundleImportReport {
    pub artworks: i64,
    pub images: i64,
    pub thumbs_restored: usize,
    pub backed_up_to: Option<String>,
    pub relinked: Option<RelinkReport>,
}

/// 导入数据包：先解压到临时目录校验，再备份现有库、替换、合并缩略图/元数据。
#[tauri::command]
pub async fn import_data_bundle(zip_path: String, relink: bool) -> AppResult<BundleImportReport> {
    let data = paths::data_dir()?;
    let source = PathBuf::from(zip_path.trim());
    if !source.is_file() {
        return Err(AppError::not_found(format!(
            "数据包不存在：{}",
            source.display()
        )));
    }

    tauri::async_runtime::spawn_blocking(move || read_bundle(&data, &source, relink))
        .await
        .map_err(|error| AppError::internal(format!("导入任务异常退出：{error}")))?
}

fn unpack_bundle(zip_path: &Path, staging: &Path) -> AppResult<()> {
    let file = std::fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|error| AppError::invalid(format!("不是有效的数据包：{error}")))?;

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        if entry.is_dir() {
            continue;
        }
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        if !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            continue;
        }
        if relative != Path::new(paths::DB_FILE_NAME)
            && !["thumbnails", "metadata"].iter().any(|dir| {
                relative
                    .strip_prefix(dir)
                    .is_ok_and(|rest| !rest.as_os_str().is_empty())
            })
        {
            continue;
        }
        let target = staging.join(relative);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut out = std::fs::File::options()
            .write(true)
            .create_new(true)
            .open(target)?;
        std::io::copy(&mut entry, &mut out)?;
    }
    Ok(())
}

fn read_bundle(data: &Path, zip_path: &Path, relink: bool) -> AppResult<BundleImportReport> {
    std::fs::create_dir_all(data)?;
    let mut staging = BundleStaging::create(data)?;
    unpack_bundle(zip_path, &staging.path)?;

    let staged_db = staging.path.join(paths::DB_FILE_NAME);
    if !staged_db.is_file() {
        return Err(AppError::invalid("数据包里没有 library.db"));
    }
    let (artworks, images, relinked) = {
        let mut conn = Connection::open(&staged_db)?;
        let integrity: String = conn.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
        if integrity != "ok" {
            return Err(AppError::invalid(format!(
                "数据包里的资料库未通过完整性检查：{integrity}"
            )));
        }
        let artworks = conn.query_row("SELECT COUNT(*) FROM artworks", [], |row| row.get(0))?;
        let images = conn.query_row("SELECT COUNT(*) FROM images", [], |row| row.get(0))?;
        let relinked = if relink {
            Some(relink_with(&mut conn, &relink_source()?)?)
        } else {
            None
        };
        (artworks, images, relinked)
    };

    let dst_db = data.join(paths::DB_FILE_NAME);
    let library = ExclusiveLibrary::acquire(&dst_db)?;
    let mut current = if dst_db.exists() {
        Some(library.open()?)
    } else {
        None
    };
    let backed_up_to = if let Some(conn) = &current {
        let snapshot = staging.path.join("previous.sqlite");
        snapshot_database(conn, &snapshot)?;
        let tag = staging
            .path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        let tag = tag.trim_start_matches(".pixowo-bundle-");
        let backup = data.join(format!("library.db.bak-{}-{tag}", stamp()));
        std::fs::rename(snapshot, &backup)?;
        Some(backup.to_string_lossy().into_owned())
    } else {
        None
    };

    let mut changes = Vec::new();
    let installation = (|| {
        let thumbs_restored = install_assets(&staging.path, data, "thumbnails", &mut changes)?;
        install_assets(&staging.path, data, "metadata", &mut changes)?;
        if let Some(destination) = &mut current {
            let source = Connection::open_with_flags(&staged_db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            // 旧包可能使用不同的页大小，SQLite 不允许在 WAL 模式下替换页大小。
            let journal: String =
                destination.query_row("PRAGMA journal_mode=DELETE", [], |row| row.get(0))?;
            if journal != "delete" {
                return Err(AppError::new(
                    "DB_BUSY",
                    "暂时无法独占资料库，请稍后重试导入",
                ));
            }
            copy_database(&source, destination)?;
        } else {
            std::fs::rename(&staged_db, &dst_db)?;
        }
        Ok(thumbs_restored)
    })();
    let thumbs_restored = match installation {
        Ok(restored) => restored,
        Err(error) => {
            if let Err(rollback) = rollback_assets(changes) {
                staging.keep = true;
                return Err(AppError::internal(format!(
                    "导入失败（{error}），部分资源无法回滚（{rollback}）。恢复文件保存在 {}",
                    staging.path.display(),
                )));
            }
            return Err(error);
        }
    };

    Ok(BundleImportReport {
        artworks,
        images,
        thumbs_restored,
        backed_up_to,
        relinked,
    })
}

struct AssetChange {
    target: PathBuf,
    backup: Option<PathBuf>,
    installed: bool,
}

fn install_assets(
    staging: &Path,
    data: &Path,
    dir: &str,
    changes: &mut Vec<AssetChange>,
) -> AppResult<usize> {
    let source = staging.join(dir);
    if !source.is_dir() {
        return Ok(0);
    }
    let start = changes.len();
    for entry in walkdir::WalkDir::new(&source).sort_by_file_name() {
        let entry =
            entry.map_err(|error| AppError::internal(format!("读取数据包资源失败：{error}")))?;
        if !entry.file_type().is_file() {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(&source)
            .map_err(|error| AppError::internal(error.to_string()))?;
        let target = data.join(dir).join(relative);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let backup = match target.symlink_metadata() {
            Ok(meta) if meta.is_file() => {
                let backup = staging.join("rollback").join(dir).join(relative);
                if let Some(parent) = backup.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::rename(&target, &backup)?;
                Some(backup)
            }
            Ok(_) => {
                return Err(AppError::invalid(format!(
                    "数据包资源与现有路径冲突：{}",
                    target.display()
                )));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        changes.push(AssetChange {
            target: target.clone(),
            backup,
            installed: false,
        });
        std::fs::rename(entry.path(), target)?;
        if let Some(change) = changes.last_mut() {
            change.installed = true;
        }
    }
    Ok(changes.len() - start)
}

fn rollback_assets(changes: Vec<AssetChange>) -> std::io::Result<()> {
    let mut first_error = None;
    for change in changes.into_iter().rev() {
        let result = (|| {
            if change.installed {
                std::fs::remove_file(&change.target)?;
            }
            if let Some(backup) = change.backup {
                std::fs::rename(backup, change.target)?;
            }
            Ok::<_, std::io::Error>(())
        })();
        if let Err(error) = result {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixtures() -> BundleStaging {
        let parent = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp");
        std::fs::create_dir_all(&parent).unwrap();
        BundleStaging::create(&parent).unwrap()
    }

    fn library(path: &Path, pixiv_id: i64) -> db::LibraryConnection {
        let conn = db::init(&path.join(paths::DB_FILE_NAME)).unwrap();
        conn.execute("INSERT INTO artworks (pixiv_id) VALUES (?1)", [pixiv_id])
            .unwrap();
        conn
    }

    fn ids(conn: &Connection) -> Vec<i64> {
        conn.prepare("SELECT pixiv_id FROM artworks ORDER BY pixiv_id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    #[test]
    fn export_includes_commits_still_in_wal() {
        let fixture = fixtures();
        let data = fixture.path.join("source");
        let writer = library(&data, 100);
        let reader = db::open(&data.join(paths::DB_FILE_NAME)).unwrap();
        let read = reader.unchecked_transaction().unwrap();
        assert_eq!(ids(&read), [100]);
        writer
            .execute("INSERT INTO artworks(pixiv_id) VALUES (200)", [])
            .unwrap();
        assert_eq!(ids(&read), [100]);

        let zip = fixture.path.join("export.zip");
        write_bundle(&data, &zip).unwrap();
        let unpacked = fixture.path.join("unpacked");
        unpack_bundle(&zip, &unpacked).unwrap();
        let restored = Connection::open(unpacked.join(paths::DB_FILE_NAME)).unwrap();
        assert_eq!(ids(&restored), [100, 200]);
        assert_eq!(
            restored
                .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }

    #[test]
    fn import_preserves_database_and_assets_when_installation_fails() {
        let fixture = fixtures();
        let src = fixture.path.join("source");
        let dest = fixture.path.join("dest");
        drop(library(&src, 100));
        drop(library(&dest, 200));
        for dir in [&src, &dest] {
            std::fs::create_dir(dir.join("thumbnails")).unwrap();
            std::fs::create_dir(dir.join("metadata")).unwrap();
        }
        std::fs::write(src.join("thumbnails/cover.jpg"), b"new").unwrap();
        std::fs::write(src.join("thumbnails/new.jpg"), b"new file").unwrap();
        std::fs::write(dest.join("thumbnails/cover.jpg"), b"old").unwrap();
        std::fs::write(src.join("metadata/conflict"), b"file").unwrap();
        std::fs::create_dir(dest.join("metadata/conflict")).unwrap();
        let zip = fixture.path.join("export.zip");
        write_bundle(&src, &zip).unwrap();

        assert!(read_bundle(&dest, &zip, false).is_err());
        assert_eq!(
            ids(&db::open(&dest.join(paths::DB_FILE_NAME)).unwrap()),
            [200]
        );
        assert_eq!(
            std::fs::read(dest.join("thumbnails/cover.jpg")).unwrap(),
            b"old"
        );
        assert!(!dest.join("thumbnails/new.jpg").exists());
    }

    #[test]
    fn import_rejects_open_library_then_restores_and_backs_up() {
        let fixture = fixtures();
        let src = fixture.path.join("source");
        let dest = fixture.path.join("dest");
        drop(library(&src, 100));
        let running = library(&dest, 200);
        let zip = fixture.path.join("export.zip");
        write_bundle(&src, &zip).unwrap();
        let error = read_bundle(&dest, &zip, false).unwrap_err();
        assert_eq!(error.code, "DB_BUSY");
        assert_eq!(ids(&running), [200]);
        drop(running);

        let result = read_bundle(&dest, &zip, false).unwrap();
        assert_eq!(result.artworks, 1);
        assert_eq!(
            ids(&db::open(&dest.join(paths::DB_FILE_NAME)).unwrap()),
            [100]
        );
        assert_eq!(
            ids(&Connection::open(result.backed_up_to.unwrap()).unwrap()),
            [200]
        );
    }
}

#[tauri::command]
pub fn import_legacy(
    legacy_dir: Option<String>,
    include_thumbs: bool,
    include_metadata: bool,
) -> AppResult<ImportReport> {
    let source = legacy_dir
        .map(PathBuf::from)
        .unwrap_or_else(paths::legacy_dir);
    let data = paths::data_dir()?;
    paths::ensure_dirs()?;
    run_import(&source, &data, include_thumbs, include_metadata)
}
