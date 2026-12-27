//! Offline first upgrade only. The application must freeze writers before entering this module.
use super::{
    convert::{self, hash, offline},
    media::MediaRoot,
    probe::{self, entry, Probe},
    registry::Registry,
    tasks::Tasks,
};
use crate::{
    db::access::open_probe,
    error::{AppError, AppResult},
    migration::{snapshot_database, validate_database},
    platform::paths::DevicePaths,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum Phase {
    Started,
    BackedUp,
    Converted,
    Imported,
    Verified,
    Published,
    Active,
    Reverting,
    Reverted,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    version: u32,
    id: Uuid,
    root: PathBuf,
    name: String,
    phase: Phase,
    source: String,
    backup: Option<String>,
    published: Option<String>,
}

// A device migrates once. Keep a durable marker so losing the registry can
// never silently reopen a stale legacy database.
fn archive_path(device: &DevicePaths) -> PathBuf {
    device.0.join("upgrade-completed.json")
}

pub(super) fn completed(device: &DevicePaths) -> AppResult<bool> {
    Ok(entry(&archive_path(device))?.is_some())
}

fn archive_locked(device: &DevicePaths) -> AppResult<()> {
    if completed(device)? {
        return Err(invalid());
    }
    fs::rename(device.0.join("upgrade.json"), archive_path(device))?;
    Ok(())
}

// Older releases and a crash just after the commit can leave an Active journal.
pub(crate) fn archive_completed(device: &DevicePaths) -> AppResult<()> {
    if matches!(progress(device)?, Some((_, Phase::Active, _, _))) {
        let _guard = lock(device)?;
        if matches!(progress(device)?, Some((_, Phase::Active, _, _))) {
            archive_locked(device)?;
        }
    }
    Ok(())
}

// The startup UI reads identifiers only. Resume must revalidate the paths and lock the device.
pub(crate) fn progress(device: &DevicePaths) -> AppResult<Option<(Uuid, Phase, PathBuf, String)>> {
    let file = device.0.join("upgrade.json");
    if entry(&file)?.is_none() {
        return Ok(None);
    }
    let j: Journal = serde_json::from_value(super::read_json(&file)?).map_err(|_| invalid())?;
    if j.version != 1 || j.id.is_nil() || !j.root.is_absolute() || j.name.trim().is_empty() {
        return Err(invalid());
    }
    Ok(Some((j.id, j.phase, j.root, j.name)))
}

pub(crate) fn review_key(source: &str, root: &Path, stage: &convert::Stage) -> AppResult<String> {
    let mut missing = stage.missing.clone();
    let mut unassigned = stage.unassigned.clone();
    missing.sort();
    unassigned.sort();
    let bytes = serde_json::to_vec(&(source, root, missing, unassigned)).map_err(|_| invalid())?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn invalid() -> AppError {
    AppError::invalid("升级状态或文件已变化，保留原库与恢复资料，请核对后重试")
}
fn registry_error(e: super::registry::Error) -> AppError {
    AppError::invalid(format!("图库登记失败：{e}"))
}

fn sync_file(path: &Path) -> AppResult<()> {
    fs::File::options().write(true).open(path)?.sync_all()?;
    Ok(())
}

fn database_digest(path: &Path) -> AppResult<String> {
    offline(path)?;
    let result = hash(path)?;
    offline(path)?;
    Ok(result)
}

fn check_database(db: &Connection) -> AppResult<()> {
    validate_database(db)?;
    if db.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err(invalid());
    }
    Ok(())
}

fn check_backup(source: &Path, snapshot: &Path) -> AppResult<()> {
    offline(snapshot)?;
    let src = open_probe(source)?;
    let dst = open_probe(snapshot)?;
    check_database(&src)?;
    check_database(&dst)?;
    for table in convert::TABLES.into_iter().chain([
        "bookmark_subs",
        "download_queue",
        "sub_downloads",
        "muted_users",
        "muted_tags",
    ]) {
        let count = |db: &Connection| -> AppResult<Option<i64>> {
            if crate::db::schema::table_columns(db, table)?.is_empty() {
                return Ok(None);
            }
            Ok(Some(db.query_row(
                &format!("SELECT count(*) FROM {table}"),
                [],
                |r| r.get(0),
            )?))
        };
        if count(&src)? != count(&dst)? {
            return Err(invalid());
        }
    }
    Ok(())
}

// Check all business fields independently of insertion order and normalize only the two paths.
fn compare(src: &Connection, dst: &Connection, root: &MediaRoot) -> AppResult<()> {
    check_database(dst)?;
    for t in convert::TABLES {
        let cols = crate::db::schema::table_columns(dst, t)?;
        let order = match t {
            "artwork_tags" => "artwork_id,tag_id",
            "favorite_artworks" => "favorite_id,artwork_id",
            _ => "id",
        };
        let sql = format!("SELECT {} FROM {t} ORDER BY {order}", cols.join(","));
        let mut old = src.prepare(&sql)?;
        let mut new = dst.prepare(&sql)?;
        let mut a = old.query([])?;
        let mut b = new.query([])?;
        loop {
            let (x, y) = match (a.next()?, b.next()?) {
                (None, None) => break,
                (Some(x), Some(y)) => (x, y),
                _ => return Err(invalid()),
            };
            for (i, col) in cols.iter().enumerate() {
                if matches!(
                    (t, col.as_str()),
                    ("images", "path") | ("artworks", "local_path")
                ) {
                    let path = x
                        .get::<_, Option<String>>(i)?
                        .map(|p| root.relative_checked(Path::new(&p)))
                        .transpose()?;
                    if path != y.get::<_, Option<String>>(i)? {
                        return Err(invalid());
                    }
                } else if x.get_ref(i)? != y.get_ref(i)? {
                    return Err(invalid());
                }
            }
        }
    }
    Ok(())
}

fn digest_item(d: &mut Sha256, name: &str, path: &Path) -> AppResult<()> {
    d.update((name.len() as u64).to_le_bytes());
    d.update(name.as_bytes());
    d.update(hash(path)?.as_bytes());
    Ok(())
}

// Include original bytes even for legacy rows with no SHA-256. Bind the journal to the entire
// published directory so a modified library can never be rolled back as an untouched copy.
fn verified_digest(
    base: &Path,
    media: &MediaRoot,
    src: &Connection,
    id: Uuid,
    staging_missing: Option<&[String]>,
) -> AppResult<String> {
    if !matches!(probe::inspect(base, Some(id)), Probe::Ready(_)) {
        return Err(invalid());
    }
    let folder = base.join(".pixowo");
    let mut d = Sha256::new();
    for file in walkdir::WalkDir::new(&folder).sort_by_file_name() {
        let file = file.map_err(|_| invalid())?;
        let path = file.path();
        let m = entry(path)?.ok_or_else(invalid)?;
        if m.is_dir() {
            continue;
        }
        if !m.is_file() {
            return Err(invalid());
        }
        if staging_missing.is_some() {
            sync_file(path)?;
        }
        let key = path
            .strip_prefix(&folder)
            .map_err(|_| invalid())?
            .to_str()
            .ok_or_else(invalid)?;
        digest_item(&mut d, key, path)?;
    }
    let dst = open_probe(&folder.join("library.db"))?;
    compare(src, &dst, media)?;
    let mut paths=dst.prepare("SELECT path FROM images UNION SELECT local_path FROM artworks WHERE local_path IS NOT NULL ORDER BY 1")?;
    let expected =
        staging_missing.map(|items| items.iter().collect::<std::collections::HashSet<_>>());
    for raw in paths.query_map([], |r| r.get::<_, String>(0))? {
        let raw = raw?;
        let path = media.resolve(Path::new(&raw), true)?;
        let present = entry(&path)?.is_some();
        if expected
            .as_ref()
            .is_some_and(|missing| missing.contains(&raw) == present)
        {
            return Err(invalid());
        }
        if present {
            d.update([1]);
            digest_item(&mut d, &raw, &path)?;
        } else {
            d.update([0]);
            d.update((raw.len() as u64).to_le_bytes());
            d.update(raw.as_bytes());
        }
    }
    Ok(format!("{:x}", d.finalize()))
}

pub(super) fn lock(device: &DevicePaths) -> AppResult<fs::File> {
    let lock_path = device.0.join("upgrade.lock");
    entry(&lock_path)?;
    let lock = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)?;
    lock.try_lock()
        .map_err(|_| AppError::invalid("请先停止共享并等待扫描、下载和其他图库任务结束，再重试"))?;
    Ok(lock)
}

struct Run<'a> {
    device: &'a DevicePaths,
    journal: Journal,
    file: PathBuf,
    backup: PathBuf,
    _lock: fs::File,
}

impl<'a> Run<'a> {
    fn open(
        device: &'a DevicePaths,
        root: &Path,
        id: Uuid,
        name: &str,
        resume_only: bool,
    ) -> AppResult<Self> {
        if id.is_nil() || name.trim().is_empty() {
            return Err(invalid());
        }
        for base in [device.0.as_path(), root] {
            if !base.is_absolute()
                || base
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(invalid());
            }
            for p in base.ancestors() {
                if !entry(p)?.is_some_and(|m| m.is_dir()) {
                    return Err(invalid());
                }
            }
        }
        MediaRoot::new(root)?;
        if device.0.canonicalize()?.starts_with(root.canonicalize()?) {
            return Err(invalid());
        }
        let lock = lock(device)?;
        if completed(device)? {
            return Err(AppError::invalid("图库升级已完成，不能重新迁移或回退"));
        }
        let file = device.0.join("upgrade.json");
        let backup = device.0.join(format!("recovery-{id}"));
        if !resume_only {
            if let Some((prior, Phase::Reverted, _, _)) = progress(device)? {
                if prior != id {
                    let archive = device.0.join(format!("upgrade-{prior}.json"));
                    if entry(&archive)?.is_some() {
                        return Err(invalid());
                    }
                    fs::rename(&file, archive)?;
                }
            }
        }
        let journal = if entry(&file)?.is_some() {
            let j: Journal =
                serde_json::from_value(super::read_json(&file)?).map_err(|_| invalid())?;
            if j.version != 1 || j.id != id || j.root != root || j.name != name {
                return Err(invalid());
            }
            j
        } else {
            if resume_only || entry(&root.join(".pixowo"))?.is_some() || entry(&backup)?.is_some() {
                return Err(invalid());
            }
            let reg = Registry::load(device).map_err(registry_error)?;
            if reg.active_id().is_some() || reg.entries().any(|(other, _)| other == id) {
                return Err(invalid());
            }
            Journal {
                version: 1,
                id,
                root: root.to_owned(),
                name: name.into(),
                phase: Phase::Started,
                source: database_digest(&device.legacy_db())?,
                backup: None,
                published: None,
            }
        };
        if entry(&backup)?.is_some_and(|m| !m.is_dir()) {
            return Err(invalid());
        }
        Ok(Self {
            device,
            journal,
            file,
            backup,
            _lock: lock,
        })
    }

    fn mark(&mut self, phase: Phase) -> AppResult<()> {
        self.journal.phase = phase;
        let mut tmp = NamedTempFile::new_in(&self.device.0)?;
        tmp.write_all(&serde_json::to_vec_pretty(&self.journal).map_err(|_| invalid())?)?;
        tmp.as_file().sync_all()?;
        tmp.persist(&self.file).map_err(|e| e.error)?;
        Ok(())
    }

    fn unchanged(&self) -> AppResult<()> {
        if database_digest(&self.device.legacy_db())? != self.journal.source {
            return Err(invalid());
        }
        if let Some(expected) = &self.journal.backup {
            if &database_digest(&self.backup.join("library.db"))? != expected {
                return Err(invalid());
            }
        }
        Ok(())
    }

    fn prepare(&mut self) -> AppResult<()> {
        if self.journal.phase == Phase::Started && entry(&self.backup.join("library.db"))?.is_none()
        {
            self.journal.backup = None;
        }
        self.unchanged()?;
        if self.journal.phase != Phase::Started {
            if self.journal.backup.is_none() {
                return Err(invalid());
            }
            return Ok(());
        }
        self.mark(Phase::Started)?;
        if entry(&self.backup)?.is_none() {
            fs::create_dir(&self.backup)?;
        }
        let path = self.backup.join("library.db");
        let source = self.device.legacy_db();
        if entry(&path)?.is_none() {
            let tmp = NamedTempFile::new_in(&self.backup)?.into_temp_path();
            snapshot_database(&open_probe(&source)?, &tmp)?;
            check_backup(&source, &tmp)?;
            sync_file(&tmp)?;
            self.journal.backup = Some(hash(&tmp)?);
            self.mark(Phase::Started)?;
            tmp.persist_noclobber(&path).map_err(|e| e.error)?;
        }
        check_backup(&source, &path)?;
        if self.journal.backup.is_none() {
            return Err(invalid());
        }
        self.unchanged()?;
        self.mark(Phase::BackedUp)
    }
}

pub(super) fn upgrade(device: &DevicePaths, root: &Path, id: Uuid, name: &str) -> AppResult<()> {
    run(device, root, id, name, |_| Ok(()))
}

fn run(
    device: &DevicePaths,
    root: &Path,
    id: Uuid,
    name: &str,
    checkpoint: impl FnMut(Phase) -> AppResult<()>,
) -> AppResult<()> {
    run_reviewed(device, root, id, name, None, checkpoint)
}

pub(crate) fn run_reviewed(
    device: &DevicePaths,
    root: &Path,
    id: Uuid,
    name: &str,
    review: Option<&str>,
    mut checkpoint: impl FnMut(Phase) -> AppResult<()>,
) -> AppResult<()> {
    let mut r = Run::open(device, root, id, name, false)?;
    if matches!(r.journal.phase, Phase::Reverting | Phase::Reverted) {
        return Err(invalid());
    }
    if r.journal.phase == Phase::Active {
        let reg = Registry::load(device).map_err(registry_error)?;
        if reg.active_id() == Some(id)
            && matches!(reg.status(id),Ok(Probe::Ready(ref c)) if c.root()==root.canonicalize()?)
        {
            return Ok(());
        }
        return Err(invalid());
    }
    r.prepare()?;
    checkpoint(Phase::BackedUp)?;
    let src = open_probe(&r.backup.join("library.db"))?;
    let media = MediaRoot::new(root)?;
    let target = root.join(".pixowo");
    let mut tasks = Tasks::open(device)?;
    if entry(&target)?.is_none() {
        if r.journal.phase == Phase::Published {
            return Err(invalid());
        }
        let stage =
            convert::from_snapshot(device, root, root, id, name, &r.backup.join("library.db"))?;
        if let Some(token) = review {
            if token != review_key(&r.journal.source, root, &stage)? {
                return Err(AppError::invalid("资料库或待核对清单已变化，请重新预检"));
            }
        } else if !stage.missing.is_empty() || !stage.unassigned.is_empty() {
            return Err(AppError::invalid(format!(
                "需核对 {} 个缺失文件及 {} 个未归属资源",
                stage.missing.len(),
                stage.unassigned.len()
            )));
        }
        r.mark(Phase::Converted)?;
        checkpoint(Phase::Converted)?;
        r.unchanged()?;
        tasks.import_snapshot(id, &src)?;
        checkpoint(Phase::Imported)?;
        tasks.verify_import(&src, id)?;
        r.mark(Phase::Imported)?;
        r.journal.published = Some(verified_digest(
            stage.dir.path(),
            &media,
            &src,
            id,
            Some(&stage.missing),
        )?);
        r.mark(Phase::Verified)?;
        checkpoint(Phase::Verified)?;
        r.unchanged()?;
        if entry(&target)?.is_some() {
            return Err(invalid());
        }
        fs::rename(stage.dir.path().join(".pixowo"), &target)?;
        checkpoint(Phase::Published)?;
    } else if !matches!(r.journal.phase, Phase::Verified | Phase::Published) {
        return Err(invalid());
    }
    if r.journal.published.as_deref() != Some(&verified_digest(root, &media, &src, id, None)?) {
        return Err(invalid());
    }
    tasks.verify_import(&src, id)?;
    r.unchanged()?;
    r.mark(Phase::Published)?;
    Registry::activate_upgrade(device, root, id).map_err(registry_error)?;
    checkpoint(Phase::Active)?;
    r.mark(Phase::Active)?;
    archive_locked(device)
}

// Only an unfinished transaction may be abandoned. Retain both copies.
pub(crate) fn rollback(device: &DevicePaths, root: &Path, id: Uuid, name: &str) -> AppResult<()> {
    let mut r = Run::open(device, root, id, name, true)?;
    if r.journal.phase == Phase::Active {
        return Err(AppError::invalid("图库升级已完成，不能回退"));
    }
    if r.journal.phase == Phase::Reverted {
        return Ok(());
    }
    let target = root.join(".pixowo");
    let saved = root.join(format!(".pixowo-stage-rollback-{id}"));
    let published = entry(&target)?.is_some();
    let parked = entry(&saved)?.is_some();
    if parked && r.journal.phase != Phase::Reverting {
        return Err(invalid());
    }
    if published || parked {
        r.unchanged()?;
        let base = if published { root } else { saved.as_path() };
        let src = open_probe(&r.backup.join("library.db"))?;
        let media = MediaRoot::new(root)?;
        if r.journal.published.as_deref() != Some(&verified_digest(base, &media, &src, id, None)?) {
            return Err(invalid());
        }
        Tasks::open(device)?.verify_import(&src, id)?;
        r.mark(Phase::Reverting)?;
        Registry::undo_upgrade(device, root, id).map_err(registry_error)?;
        if published {
            if !parked {
                fs::create_dir(&saved)?;
            }
            let to = saved.join(".pixowo");
            if entry(&to)?.is_some() {
                return Err(invalid());
            }
            fs::rename(target, to)?;
        }
    } else if matches!(
        r.journal.phase,
        Phase::Published | Phase::Active | Phase::Reverting
    ) {
        return Err(invalid());
    }
    r.mark(Phase::Reverted)
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: Uuid = Uuid::from_u128(1337);
    const NAME: &str = "测试图库";
    fn fixture() -> (tempfile::TempDir, DevicePaths, PathBuf) {
        let t = crate::library::library_tempdir().unwrap();
        let d = DevicePaths(t.path().join("device"));
        let root = t.path().join("图片");
        fs::create_dir(&d.0).unwrap();
        fs::create_dir(&root).unwrap();
        let file = root.join("图.jpg");
        fs::write(&file, b"image").unwrap();
        let db = Connection::open(d.legacy_db()).unwrap();
        db.execute_batch(crate::db::schema::SCHEMA_SQL).unwrap();
        db.execute_batch(
            "INSERT INTO artworks(id,pixiv_id,title) VALUES(1,44,'work');
            INSERT INTO favorites(id,name) VALUES(1,'收藏');
            INSERT INTO favorite_artworks(favorite_id,artwork_id) VALUES(1,1);
            INSERT INTO bookmark_subs(pixiv_user_id,last_pid) VALUES(88,55);
            INSERT INTO download_queue(pixiv_id) VALUES(45);",
        )
        .unwrap();
        db.execute(
            "INSERT INTO images(artwork_id,page,path) VALUES(1,0,?)",
            [file.to_str()],
        )
        .unwrap();
        db.execute("UPDATE artworks SET local_path=?", [file.to_str()])
            .unwrap();
        (t, d, root)
    }

    fn interrupt(d: &DevicePaths, root: &Path, at: Phase) {
        let mut hit = false;
        let result = run(d, root, ID, NAME, |p| {
            if p == at {
                hit = true;
                return Err(invalid());
            }
            Ok(())
        });
        assert!(hit, "failed before {at:?}: {result:?}");
        assert!(result.is_err());
    }

    #[test]
    fn missing_after_import_blocks_publication() {
        let (_temp, d, root) = fixture();
        let result = run(&d, &root, ID, NAME, |phase| {
            if phase == Phase::Imported {
                fs::remove_file(root.join("图.jpg"))?;
            }
            Ok(())
        });
        assert!(!root.join("图.jpg").exists());
        assert!(result.is_err());
        assert!(!root.join(".pixowo").exists());
        assert_eq!(Registry::load(&d).unwrap().active_id(), None);
    }

    #[test]
    fn resume_at_every_boundary_and_protect_completed_upgrade() {
        for at in [
            Phase::BackedUp,
            Phase::Converted,
            Phase::Imported,
            Phase::Verified,
            Phase::Published,
            Phase::Active,
        ] {
            let (_temp, d, root) = fixture();
            let before = hash(&d.legacy_db()).unwrap();
            interrupt(&d, &root, at);
            let expected = Registry::load(&d).unwrap().selection();
            let err = super::super::switching::activate(&d, expected, ID).unwrap_err();
            assert!(err.message.contains("升级尚未结束"));
            if at != Phase::Active {
                assert_eq!(Registry::load(&d).unwrap().active_id(), None);
            }
            upgrade(&d, &root, ID, NAME).unwrap();
            assert!(completed(&d).unwrap());
            assert!(progress(&d).unwrap().is_none());
            let reg = Registry::load(&d).unwrap();
            assert_eq!(reg.entries().count(), 1);
            assert_eq!(reg.active_id(), Some(ID));
            let tasks = Tasks::open(&d).unwrap();
            assert_eq!(tasks.pending_confirmation(ID).unwrap().len(), 2);
            assert!(rollback(&d, &root, ID, NAME).is_err());
            assert_eq!(Registry::load(&d).unwrap().active_id(), Some(ID));
            assert_eq!(hash(&d.legacy_db()).unwrap(), before);
            assert!(d.0.join(format!("recovery-{ID}/library.db")).is_file());
            assert!(root.join(".pixowo/library.db").is_file());
        }
    }

    #[test]
    fn abandon_interrupted_publication_then_retry() {
        for phase in [Phase::Published, Phase::Active] {
            let (_temp, d, root) = fixture();
            interrupt(&d, &root, phase);
            rollback(&d, &root, ID, NAME).unwrap();
            assert_eq!(Registry::load(&d).unwrap().active_id(), None);
            assert!(root
                .join(format!(".pixowo-stage-rollback-{ID}/.pixowo/library.db"))
                .is_file());
            assert!(!root.join(".pixowo").exists());
            upgrade(&d, &root, Uuid::from_u128(72), NAME).unwrap();
            assert!(completed(&d).unwrap());
        }
    }

    #[test]
    fn old_active_journal_is_final_even_before_archival() {
        let (_temp, d, root) = fixture();
        upgrade(&d, &root, ID, NAME).unwrap();
        fs::rename(archive_path(&d), d.0.join("upgrade.json")).unwrap();
        assert!(rollback(&d, &root, ID, NAME).is_err());
        archive_completed(&d).unwrap();
        archive_completed(&d).unwrap();
        assert!(completed(&d).unwrap());
        assert!(progress(&d).unwrap().is_none());
        fs::rename(d.registry(), d.0.join("lost.json")).unwrap();
        assert!(super::super::runtime::active(&d).is_err());
    }

    #[test]
    fn archived_upgrade_does_not_pin_active_library() {
        let (_a, d, root) = fixture();
        let (_b, other, second) = fixture();
        let next = Uuid::from_u128(72);
        upgrade(&d, &root, ID, NAME).unwrap();
        upgrade(&other, &second, next, "second").unwrap();
        Registry::register(&d, &second).unwrap();
        let expected = Registry::load(&d).unwrap().selection();
        fs::rename(&root, root.with_file_name("offline")).unwrap();
        super::super::switching::activate(&d, expected, next).unwrap();
        let active = super::super::runtime::active(&d).unwrap().unwrap();
        assert_eq!(active.id, next);
        assert_eq!(active.name, "second");
        assert_eq!(active.root, second);
        assert!(rollback(&d, &root, ID, NAME).is_err());
    }

    #[test]
    fn refuses_modified_source_backup_tasks_or_target() {
        for item in ["source", "backup", "task", "image", "published", "foreign"] {
            let (_temp, d, root) = fixture();
            interrupt(
                &d,
                &root,
                if item == "foreign" {
                    Phase::Verified
                } else {
                    Phase::Published
                },
            );
            match item {
                "source" => Connection::open(d.legacy_db())
                    .unwrap()
                    .execute_batch("DELETE FROM favorite_artworks")
                    .unwrap(),
                "backup" => {
                    fs::write(d.0.join(format!("recovery-{ID}/library.db")), b"bad").unwrap()
                }
                "task" => Connection::open(d.tasks())
                    .unwrap()
                    .execute_batch("UPDATE bookmark_subs SET last_pid=12")
                    .unwrap(),
                "image" => fs::write(root.join("图.jpg"), b"changed").unwrap(),
                "published" => Connection::open(root.join(".pixowo/library.db"))
                    .unwrap()
                    .execute_batch("DELETE FROM favorite_artworks")
                    .unwrap(),
                _ => fs::create_dir(root.join(".pixowo")).unwrap(),
            }
            assert!(upgrade(&d, &root, ID, NAME).is_err(), "{item}");
            assert_eq!(Registry::load(&d).unwrap().active_id(), None);
            assert!(root.join(".pixowo").exists());
        }
    }

    #[test]
    fn restart_after_abrupt_publication_exit() {
        const CHILD: &str = "PIXOWO_UPGRADE_CRASH_FIXTURE";
        if let Some(folder) = std::env::var_os(CHILD) {
            let dir = PathBuf::from(folder);
            let device = DevicePaths(dir.join("device"));
            let root = dir.join("图片");
            run(&device, &root, ID, NAME, |phase| {
                if phase == Phase::Published {
                    std::process::exit(73);
                }
                Ok(())
            })
            .unwrap();
            panic!("checkpoint not reached");
        }
        let (tmp, d, root) = fixture();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "library::upgrade::tests::restart_after_abrupt_publication_exit",
            ])
            .env(CHILD, tmp.path())
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(73));
        let (id, phase, path, name) = progress(&d).unwrap().unwrap();
        assert_eq!(phase, Phase::Verified);
        assert!(root.join(".pixowo").is_dir());
        assert_eq!(Registry::load(&d).unwrap().active_id(), None);
        upgrade(&d, &path, id, &name).unwrap();
        assert!(completed(&d).unwrap());
        assert!(rollback(&d, &root, ID, NAME).is_err());
    }

    #[test]
    fn refuses_unassigned_assets_without_importing_or_publishing() {
        let (_temp, d, root) = fixture();
        fs::create_dir(d.0.join("raw")).unwrap();
        fs::write(d.0.join("raw/9999.json"), b"{}").unwrap();
        assert!(upgrade(&d, &root, ID, NAME).is_err());
        assert_eq!(progress(&d).unwrap().unwrap().1, Phase::BackedUp);
        assert!(!root.join(".pixowo").exists());
        assert!(Tasks::open(&d)
            .unwrap()
            .pending_confirmation(ID)
            .unwrap()
            .is_empty());
        rollback(&d, &root, ID, NAME).unwrap();
        assert!(d.0.join("raw/9999.json").is_file());
    }

    #[test]
    fn active_writes_need_manual_review_and_upgrade_lock_is_exclusive() {
        let (_temp, d, root) = fixture();
        let lock = Run::open(&d, &root, ID, NAME, false).unwrap();
        assert!(upgrade(&d, &root, ID, NAME).is_err());
        drop(lock);
        upgrade(&d, &root, ID, NAME).unwrap();
        Connection::open(root.join(".pixowo/library.db"))
            .unwrap()
            .execute_batch("UPDATE artworks SET title='new'")
            .unwrap();
        assert!(rollback(&d, &root, ID, NAME).is_err());
        assert_eq!(Registry::load(&d).unwrap().active_id(), Some(ID));
        assert!(root.join(".pixowo").is_dir());
    }
}
