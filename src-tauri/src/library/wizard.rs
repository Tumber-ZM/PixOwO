//! Desktop upgrade commands. Roots, recovery locations and account identities are resolved locally.
use super::{
    convert,
    probe::entry,
    runtime,
    tasks::{Executor, LegacyTask, Tasks},
    upgrade::{self, Phase},
};
use crate::{
    commands::settings,
    db::{self, access::open_probe},
    error::{AppError, AppResult},
    platform::paths::{self, DevicePaths},
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use uuid::Uuid;

#[derive(Serialize)]
pub(crate) struct Status {
    phase: Option<Phase>,
    id: Option<Uuid>,
    root: Option<PathBuf>,
    name: String,
    recovery: Option<PathBuf>,
    works: i64,
    images: i64,
    authors: i64,
    pending: Vec<LegacyTask>,
    available: bool,
    published: bool,
    sharing: bool,
}

#[derive(Serialize)]
pub(crate) struct Review {
    token: String,
    missing: Vec<String>,
    unassigned: Vec<PathBuf>,
    subscriptions: i64,
    downloads: i64,
    works: usize,
    images: usize,
    authors: usize,
}

fn device() -> AppResult<DevicePaths> {
    Ok(DevicePaths(paths::data_dir()?))
}
fn changed() -> AppError {
    AppError::invalid("图库状态已改变，请重新打开升级向导")
}
fn new_id() -> AppResult<Uuid> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| AppError::internal("无法生成图库编号"))?;
    Ok(uuid::Builder::from_random_bytes(bytes).into_uuid())
}
fn status(d: &DevicePaths) -> AppResult<Status> {
    let record = upgrade::progress(d)?
        .filter(|(_, phase, _, _)| !matches!(phase, Phase::Reverted | Phase::Active));
    let mut s = Status {
        phase: None,
        id: None,
        root: None,
        name: "我的图库".into(),
        recovery: None,
        works: 0,
        images: 0,
        authors: 0,
        pending: vec![],
        available: false,
        published: false,
        sharing: false,
    };
    if let Some((id, p, root, name)) = record {
        s.id = Some(id);
        s.phase = Some(p);
        s.published = entry(&root.join(".pixowo"))?.is_some()
            && matches!(p, Phase::Verified | Phase::Published | Phase::Active);
        s.root = Some(root);
        s.name = name;
        s.recovery = Some(d.0.join(format!("recovery-{id}")).join("library.db"));
        s.available = true;
        return Ok(s);
    } else if let Some(active) = runtime::active(d)? {
        let id = active.id;
        s.phase = Some(Phase::Active);
        s.name = active.name;
        s.root = Some(active.root);
        s.id = Some(id);
        s.published = true;
        let backup = d.0.join(format!("recovery-{id}")).join("library.db");
        if entry(&backup)?.is_some_and(|m| m.is_file()) {
            s.recovery = Some(backup);
        }
        if entry(&d.tasks())?.is_some_and(|m| m.is_file()) {
            s.pending = Tasks::open(d)?.pending_confirmation(id)?;
        } else if s.recovery.is_some() {
            return Err(AppError::invalid("设备任务库缺失，请检查恢复资料"));
        }
    } else {
        if !entry(&d.legacy_db())?.is_some_and(|m| m.is_file()) {
            return Ok(s);
        }
        s.root = settings::image_source_dir()?.map(PathBuf::from);
    }
    let conn = db::open(&paths::db_path()?)?;
    (s.works,s.images,s.authors)=conn.query_row("SELECT (SELECT count(*) FROM artworks),(SELECT count(*) FROM images),(SELECT count(*) FROM authors)",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    s.available = s.phase.is_some() || s.works > 0;
    Ok(s)
}

fn review(d: &DevicePaths, root: &Path) -> AppResult<Review> {
    let file = d.legacy_db();
    convert::offline(&file)?;
    let source = convert::hash(&file)?;
    let stage = convert::convert(d, root, &d.0, new_id()?, "预检")?;
    let db = open_probe(&file)?;
    let subscriptions = db.query_row("SELECT count(*) FROM bookmark_subs", [], |r| r.get(0))?;
    let history = db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sub_downloads'")?
        .exists([])?;
    let downloads=db.query_row(if history{"SELECT count(*) FROM (SELECT pixiv_id FROM download_queue UNION SELECT pixiv_id FROM sub_downloads)"}else{"SELECT count(*) FROM download_queue"},[],|r|r.get(0))?;
    convert::offline(&file)?;
    if convert::hash(&file)? != source {
        return Err(changed());
    }
    let token = upgrade::review_key(&source, root, &stage)?;
    Ok(Review {
        token,
        missing: stage.missing,
        unassigned: stage.unassigned,
        subscriptions,
        downloads,
        works: stage.counts["artworks"],
        images: stage.counts["images"],
        authors: stage.counts["authors"],
    })
}

fn legacy_root(d: &DevicePaths) -> AppResult<PathBuf> {
    if let Some((_, phase, root, _)) = upgrade::progress(d)? {
        if phase != Phase::Reverted {
            if matches!(phase, Phase::Active | Phase::Reverting) {
                return Err(changed());
            }
            return Ok(root);
        }
    }
    if runtime::active(d)?.is_some() {
        return Err(changed());
    }
    settings::image_source_dir()?
        .map(PathBuf::from)
        .ok_or_else(|| AppError::invalid("请先在设置中选择图片目录"))
}

async fn worker<T: Send + 'static>(
    job: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| AppError::internal("升级任务中断，请重新检查进度"))?
}

#[tauri::command]
pub(crate) async fn library_upgrade_status(
    remote: tauri::State<'_, crate::commands::remote::Remote>,
) -> AppResult<Status> {
    let live = crate::commands::remote::summary(&remote).await;
    let mut s = worker(|| status(&device()?)).await?;
    s.sharing = live.running || live.starting;
    Ok(s)
}

#[tauri::command]
pub(crate) async fn library_upgrade_review() -> AppResult<Review> {
    worker(|| {
        let d = device()?;
        let root = legacy_root(&d)?;
        let _lock = upgrade::lock(&d)?;
        if entry(&root.join(".pixowo"))?.is_some() {
            return Err(changed());
        }
        review(&d, &root)
    })
    .await
}

#[tauri::command]
pub(crate) async fn library_upgrade_apply(
    app: tauri::AppHandle,
    name: String,
    token: Option<String>,
    on_progress: Channel<Phase>,
) -> AppResult<Status> {
    worker(move || {
        let d = device()?;
        let root = legacy_root(&d)?;
        let (id, name) = match upgrade::progress(&d)? {
            Some((id, p, _, saved)) if p != Phase::Reverted => (id, saved),
            _ => (new_id()?, name.trim().to_owned()),
        };
        if name.is_empty() || name.chars().count() > 64 {
            return Err(AppError::invalid("图库名称应为 1 至 64 个字符"));
        }
        if entry(&root.join(".pixowo"))?.is_none() && token.as_ref().is_none_or(|t| t.len() != 64) {
            return Err(changed());
        }
        crate::preferences::open()?;
        let _ = on_progress.send(Phase::Started);
        upgrade::run_reviewed(&d, &root, id, &name, token.as_deref(), |phase| {
            let _ = on_progress.send(phase);
            Ok(())
        })?;
        crate::allow_image_dir(&app);
        status(&d)
    })
    .await
}

#[tauri::command]
pub(crate) async fn library_upgrade_rollback(app: tauri::AppHandle, id: Uuid) -> AppResult<Status> {
    worker(move || {
        let d = device()?;
        let (expected, phase, root, name) = upgrade::progress(&d)?.ok_or_else(changed)?;
        if expected != id || matches!(phase, Phase::Active | Phase::Reverted) {
            return Err(changed());
        }
        upgrade::rollback(&d, &root, id, &name)?;
        crate::allow_image_dir(&app);
        status(&d)
    })
    .await
}

#[tauri::command]
pub(crate) async fn library_upgrade_assign(
    id: Uuid,
    task: LegacyTask,
    account: String,
    user_id: i64,
) -> AppResult<Status> {
    worker(move || {
        let d = device()?;
        let _lease = runtime::hold_current()?;
        if runtime::active(&d)?.is_none_or(|a| a.id != id) {
            return Err(changed());
        }
        if !settings::list_accounts()?
            .iter()
            .any(|a| a.id == account && a.has_token && a.pixiv_user_id == Some(user_id))
        {
            return Err(AppError::invalid("执行账号已变化，请重新确认"));
        }
        Tasks::open(&d)?.confirm(
            id,
            &Executor {
                account: &account,
                user_id,
            },
            task,
        )?;
        status(&d)
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    #[ignore = "requires explicit offline sample and scratch directories"]
    fn offline_wizard_rehearsal() -> AppResult<()> {
        use crate::library::media::MediaRoot;
        let path = |k: &str| PathBuf::from(std::env::var_os(k).unwrap());
        let source = DevicePaths(path("PIXOWO_SAMPLE_DATA"));
        let media = MediaRoot::new(&path("PIXOWO_SAMPLE_ROOT"))?;
        let tmp = tempfile::tempdir_in(path("PIXOWO_SAMPLE_SCRATCH"))?;
        let d = DevicePaths(tmp.path().join("device"));
        let root = tmp.path().join("pictures");
        fs::create_dir(&d.0)?;
        fs::create_dir(&root)?;
        convert::offline(&source.legacy_db())?;
        let before = convert::hash(&source.legacy_db())?;
        crate::migration::snapshot_database(&open_probe(&source.legacy_db())?, &d.legacy_db())?;
        let db = rusqlite::Connection::open(d.legacy_db())?;
        for (table, column) in [("images", "path"), ("artworks", "local_path")] {
            let mut stmt = db.prepare(&format!(
                "SELECT id,{column} FROM {table} WHERE {column} IS NOT NULL"
            ))?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            for (key, raw) in rows {
                let rel = media.relative_checked(Path::new(&raw))?;
                let from = media.resolve(Path::new(&rel), true)?;
                let to = root.join(rel);
                if entry(&from)?.is_some() && !to.exists() {
                    fs::create_dir_all(to.parent().unwrap())?;
                    fs::copy(from, &to)?;
                }
                db.execute(
                    &format!("UPDATE {table} SET {column}=? WHERE id=?"),
                    rusqlite::params![to.to_str(), key],
                )?;
            }
        }
        drop(db);
        for folder in ["thumbnails", "avatars", "raw", "metadata"] {
            let from = source.0.join(folder);
            if entry(&from)?.is_none() {
                continue;
            }
            let to = d.0.join(folder);
            fs::create_dir(&to)?;
            for item in fs::read_dir(from)? {
                let item = item?;
                if entry(&item.path())?.is_some_and(|m| m.is_file()) {
                    fs::copy(item.path(), to.join(item.file_name()))?;
                }
            }
        }
        let copy_hash = convert::hash(&d.legacy_db())?;
        let report = review(&d, &root)?;
        let id = new_id()?;
        upgrade::run_reviewed(&d, &root, id, "sample", Some(&report.token), |_| Ok(()))?;
        let pending = Tasks::open(&d)?.pending_confirmation(id)?.len();
        assert_eq!(pending as i64, report.subscriptions + report.downloads);
        assert!(upgrade::rollback(&d, &root, id, "sample").is_err());
        assert!(upgrade::completed(&d)?);
        assert_eq!(convert::hash(&d.legacy_db())?, copy_hash);
        assert_eq!(convert::hash(&source.legacy_db())?, before);
        println!(
            "Rehearsal: {} works, {} images, {} authors, {} missing, {} unassigned, {} pending",
            report.works,
            report.images,
            report.authors,
            report.missing.len(),
            report.unassigned.len(),
            pending
        );
        Ok(())
    }

    #[test]
    fn restart_wizard_after_publication_and_archive() -> AppResult<()> {
        const KEY: &str = "PIXOWO_WIZARD_RESTART";
        let Some(step) = std::env::var_os(KEY) else {
            let temp = tempfile::tempdir()?;
            let folder = temp.path().join("device");
            fs::create_dir(&folder)?;
            for stage in ["publish", "resume", "active", "independent"] {
                let child = std::process::Command::new(std::env::current_exe()?)
                    .args([
                        "--exact",
                        "library::wizard::tests::restart_wizard_after_publication_and_archive",
                        "--nocapture",
                    ])
                    .env(KEY, stage)
                    .env("PIXIV_ARCHIVE_DATA_DIR", &folder)
                    .current_dir(temp.path())
                    .status()?;
                assert!(child.success(), "restart step {stage} failed");
            }
            return Ok(());
        };
        let d = device()?;
        let cwd = std::env::current_dir()?;
        assert_eq!(d.0.canonicalize()?, cwd.join("device").canonicalize()?);
        let root = cwd.join("pictures");
        let id = Uuid::from_u128(300);
        let name = "restart";
        if step == "publish" {
            fs::create_dir(&root)?;
            let db = db::init(&d.legacy_db())?;
            db.execute_batch(
                "INSERT INTO artworks(id,pixiv_id) VALUES(1,700);
                INSERT INTO bookmark_subs(pixiv_user_id) VALUES(27);",
            )?;
            drop(db);
            crate::preferences::initialize(&d)?;
            drop(db::ensure_ready(&paths::db_path()?)?);
            let report = review(&d, &root)?;
            let result = upgrade::run_reviewed(&d, &root, id, name, Some(&report.token), |p| {
                if p == Phase::Published {
                    return Err(changed());
                }
                Ok(())
            });
            assert!(result.is_err());
            assert!(root.join(".pixowo/library.db").is_file());
            return Ok(());
        }
        crate::preferences::initialize(&d)?;
        if step == "resume" {
            assert!(paths::db_path().is_err());
            let s = status(&d)?;
            assert!(s.published);
            assert_eq!(s.phase, Some(Phase::Verified));
            assert_eq!(legacy_root(&d)?, root);
            upgrade::run_reviewed(&d, &root, id, name, None, |_| Ok(()))?;
            assert_eq!(status(&d)?.phase, Some(Phase::Active));
        } else {
            let path = paths::db_path()?;
            drop(db::ensure_ready(&path)?);
            let s = status(&d)?;
            assert_eq!(s.works, 1);
            assert_eq!(path, root.join(".pixowo/library.db"));
            assert_eq!(s.phase, Some(Phase::Active));
            assert_eq!(s.pending.len(), 1);
            assert_eq!(s.name, name);
            assert!(upgrade::rollback(&d, &root, id, name).is_err());
            assert!(upgrade::progress(&d)?.is_none());
            if step == "active" {
                assert!(s.recovery.is_some());
                fs::rename(d.legacy_db(), d.0.join("retired.db"))?;
            } else {
                assert_eq!(step, "independent");
                assert!(!d.legacy_db().exists());
            }
        }
        Ok(())
    }

    #[test]
    fn review_binds_acknowledgement_to_source_and_issues() -> AppResult<()> {
        let temp = tempfile::tempdir()?;
        let d = DevicePaths(temp.path().join("device"));
        let root = temp.path().join("pictures");
        fs::create_dir_all(d.0.join("raw"))?;
        fs::create_dir(&root)?;
        let original = rusqlite::Connection::open(d.legacy_db())?;
        original.execute_batch(crate::db::schema::SCHEMA_SQL)?;
        original.execute_batch(
            "INSERT INTO artworks(id,pixiv_id) VALUES(1,700);
            INSERT INTO bookmark_subs(pixiv_user_id) VALUES(27);
            INSERT INTO download_queue(pixiv_id) VALUES(700);",
        )?;
        original.execute(
            "INSERT INTO images(artwork_id,page,path) VALUES(1,0,?)",
            [root.join("lost.jpg").to_str()],
        )?;
        drop(original);
        let before = convert::hash(&d.legacy_db())?;
        let first = review(&d, &root)?;
        assert_eq!(first.missing, ["lost.jpg"]);
        assert_eq!((first.subscriptions, first.downloads), (1, 1));
        assert!(!d.0.join("upgrade.json").exists());
        assert!(!root.join(".pixowo").exists());
        fs::write(d.0.join("raw/888.json"), b"{}")?;
        let id = new_id()?;
        assert!(
            upgrade::run_reviewed(&d, &root, id, "sample", Some(&first.token), |_| Ok(())).is_err()
        );
        assert!(!root.join(".pixowo").exists());
        let second = review(&d, &root)?;
        assert_eq!(second.unassigned.len(), 1);
        assert_ne!(first.token, second.token);
        let mut stages = vec![];
        upgrade::run_reviewed(&d, &root, id, "sample", Some(&second.token), |phase| {
            stages.push(phase);
            Ok(())
        })?;
        assert_eq!(stages.last(), Some(&Phase::Active));
        assert_eq!(Tasks::open(&d)?.pending_confirmation(id)?.len(), 2);
        assert!(d.0.join("raw/888.json").is_file());
        assert!(!root.join(".pixowo/raw/888.json").exists());
        assert_eq!(convert::hash(&d.legacy_db())?, before);
        assert!(upgrade::rollback(&d, &root, id, "sample").is_err());
        assert!(upgrade::completed(&d)?);
        assert_eq!(convert::hash(&d.legacy_db())?, before);
        Ok(())
    }
}
