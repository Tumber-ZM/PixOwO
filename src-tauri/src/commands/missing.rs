use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use super::scanner::{ScanOptions, ScanReport};
use super::thumbnails;
use crate::error::{AppError, AppResult};
use rusqlite::{Connection, OptionalExtension, params};

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct MissingFile {
    id: i64,
    artwork_id: i64,
    page: i64,
    path: String,
    total: usize,
}

fn in_scope(path: &Path, options: &ScanOptions) -> bool {
    let Ok(relative) = path.strip_prefix(&options.root) else {
        return false;
    };
    options.root.is_absolute()
        && path.file_name().is_some()
        && (options.recursive || path.parent() == Some(options.root.as_path()))
        && relative.components().all(|part| {
            matches!(part, Component::Normal(name)
            if !crate::library::media::reserved(&name.to_string_lossy()))
        })
}

// 父目录无法读取时不能把整批记录视为已删除，例如移动磁盘离线或目录权限变化。
fn absent(root: &Path, path: &Path) -> std::io::Result<bool> {
    crate::library::media::MediaRoot::new(root)
        .and_then(|base| base.resolve(path, false))
        .map_err(std::io::Error::other)?;
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            std::fs::read_dir(path.parent().unwrap())?;
            Ok(true)
        }
        Err(e) => Err(e),
    }
}

pub(super) fn review(
    conn: &Connection,
    options: &ScanOptions,
    files: &[PathBuf],
    cancel: &AtomicBool,
    report: &mut ScanReport,
) -> AppResult<()> {
    let stored = crate::library::runtime::StoredPaths::new(conn)?;
    let seen: HashSet<_> = files.iter().map(PathBuf::as_path).collect();
    let mut stmt =
        conn.prepare("SELECT id, artwork_id, page, path FROM images ORDER BY artwork_id, page")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        if cancel.load(Ordering::Relaxed) {
            report.cancelled = true;
            report.missing.clear();
            return Ok(());
        }
        let raw = row
            .get_ref(3)?
            .as_str()
            .map_err(|_| AppError::invalid("图片路径无效"))?;
        let resolved = stored.read(raw)?;
        let path = Path::new(&resolved);
        if seen.contains(path) || !in_scope(path, options) {
            continue;
        }
        match absent(&options.root, path) {
            Ok(true) => report.missing.push(MissingFile {
                id: row.get(0)?,
                artwork_id: row.get(1)?,
                page: row.get(2)?,
                path: resolved,
                total: 0,
            }),
            Ok(false) => (),
            Err(_) => report.unverified += 1,
        }
    }
    let mut counts = HashMap::new();
    for item in &mut report.missing {
        let count = counts.entry(item.artwork_id).or_insert(0);
        if *count == 0 {
            *count = conn.query_row(
                "SELECT COUNT(*) FROM images WHERE artwork_id=?1",
                [item.artwork_id],
                |r| r.get::<_, usize>(0),
            )?;
        }
        item.total = *count;
    }
    Ok(())
}

// Replacing the configured root leaves the old absolute paths outside scan
// scope. Only accept one unchanged relative suffix, never a filename guess.
// The caller has already matched Pixiv ID, page and the complete SHA-256.
fn moved_root(
    old: &Path,
    new: &Path,
    options: &ScanOptions,
    scanned: &HashSet<&Path>,
) -> bool {
    if !options.recursive || !old.is_absolute() || old.starts_with(&options.root)
        || old.components().any(|c| c == Component::ParentDir)
        || old.iter().any(|part| crate::library::media::reserved(&part.to_string_lossy()))
    {
        return false;
    }
    let Ok(relative) = new.strip_prefix(&options.root) else { return false };
    if !old.ends_with(relative) || !scanned.contains(relative) {
        return false;
    }
    let mut matches = old.ancestors().skip(1).filter(|base| {
        old.strip_prefix(base).is_ok_and(|suffix| scanned.contains(suffix))
    });
    let Some(previous) = matches.next() else { return false };
    if matches.next().is_some() || previous.parent().is_none() {
        return false;
    }
    // Unavailable drives, links and access errors are not proof of a move.
    #[cfg(windows)]
    if !matches!(old.components().next(), Some(Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_))) {
        return false;
    }
    let mut missing = false;
    for parent in previous.ancestors() {
        match crate::library::probe::entry(parent) {
            Ok(None) => missing = true,
            Ok(Some(m)) if missing && m.is_dir() => {
                return std::fs::read_dir(parent).is_ok()
                    && crate::library::media::MediaRoot::new(&options.root)
                        .ok().and_then(|root| root.existing(new)).is_some();
            }
            _ => return false,
        }
    }
    false
}

// 只有作品、页码及内容都相符且原路径已失效时才重连，保留原记录与收藏关系。
pub(super) fn relink(
    conn: &Connection,
    options: &ScanOptions,
    pixiv_id: i64,
    page: i64,
    hash: &str,
    new_path: &str,
    scanned: &HashSet<&Path>,
) -> AppResult<bool> {
    let old: Option<(i64, i64, String)> = conn
        .query_row(
            "SELECT i.id, a.id, i.path FROM artworks a JOIN images i ON i.artwork_id=a.id
         WHERE a.pixiv_id=?1 AND i.page=?2 AND i.sha256=?3",
            params![pixiv_id, page, hash],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((id, artwork, path)) = old else {
        return Ok(false);
    };
    let stored = crate::library::runtime::StoredPaths::new(conn)?;
    let original = path;
    let resolved = stored.read(&original)?;
    let path = Path::new(&resolved);
    let absent_here = in_scope(path, options) && matches!(absent(&options.root, path), Ok(true));
    if !absent_here
        && (stored.is_portable() || !moved_root(path, Path::new(new_path), options, scanned))
    {
        return Ok(false);
    }
    let tx = conn.unchecked_transaction()?;
    let changed = tx.execute(
        "UPDATE images SET path=?1 WHERE id=?2 AND path=?3 AND sha256=?4 AND artwork_id=?5",
        params![new_path, id, original, hash, artwork],
    )?;
    if changed == 1 {
        tx.execute(
            "UPDATE artworks SET local_path=?1 WHERE id=?2 AND local_path=?3",
            params![new_path, artwork, original],
        )?;
    }
    tx.commit()?;
    Ok(changed == 1)
}

pub(super) fn cleanup(
    conn: &Connection,
    data_dir: &Path,
    options: &ScanOptions,
    entries: &[MissingFile],
    cancel: &AtomicBool,
) -> AppResult<()> {
    let stale = || AppError::invalid("文件或资料库已变化，未清理任何记录，请重新扫描");
    if entries.is_empty() || !options.root.is_dir() {
        return Err(stale());
    }
    let mut groups = HashMap::new();
    for entry in entries {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::cancelled());
        }
        let path = Path::new(&entry.path);
        if !in_scope(path, options) || !matches!(absent(&options.root, path), Ok(true)) {
            return Err(stale());
        }
        groups
            .entry(entry.artwork_id)
            .or_insert_with(Vec::new)
            .push(entry);
    }

    let stored = crate::library::runtime::StoredPaths::new(conn)?;
    let mut covers = Vec::new();
    let tx = conn.unchecked_transaction()?;
    for (artwork, missing) in groups {
        let (pixiv_id, count, cover): (i64, usize, i64) = tx
            .query_row(
                "SELECT a.pixiv_id, (SELECT COUNT(*) FROM images WHERE artwork_id=a.id),
                (SELECT id FROM images WHERE artwork_id=a.id ORDER BY page LIMIT 1)
             FROM artworks a WHERE a.id=?1",
                [artwork],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(stale)?;
        let lost_cover = missing.iter().any(|item| item.id == cover);
        for item in &missing {
            if cancel.load(Ordering::Relaxed) {
                return Err(AppError::cancelled());
            }
            if item.total != count
                || tx.execute(
                    "DELETE FROM images WHERE id=?1 AND artwork_id=?2 AND path=?3 AND page=?4",
                    params![
                        item.id,
                        artwork,
                        stored.missing(&options.root, Path::new(&item.path))?,
                        item.page
                    ],
                )? != 1
            {
                return Err(stale());
            }
        }
        if missing.len() == count {
            tx.execute("DELETE FROM artwork_tags WHERE artwork_id=?1", [artwork])?;
            tx.execute(
                "DELETE FROM favorite_artworks WHERE artwork_id=?1",
                [artwork],
            )?;
            tx.execute("DELETE FROM artworks WHERE id=?1", [artwork])?;
        } else {
            // page_count 保留远端总页数，供缺页修复使用。
            let first: String = tx.query_row(
                "SELECT path FROM images WHERE artwork_id=?1 ORDER BY page LIMIT 1",
                [artwork],
                |r| r.get(0),
            )?;
            tx.execute(
                "UPDATE artworks SET local_path=?1 WHERE id=?2",
                params![first, artwork],
            )?;
            if lost_cover {
                covers.push((pixiv_id, stored.read(&first)?));
            }
        }
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::cancelled());
    }
    // Recheck after building the transaction: a drive may have disappeared
    // or the user may have restored a file while the review dialog was open.
    for item in entries {
        if !matches!(absent(&options.root, Path::new(&item.path)), Ok(true)) {
            return Err(stale());
        }
    }
    tx.commit()?;
    for (id, path) in covers {
        let target = data_dir
            .join("thumbnails")
            .join(thumbnails::thumbnail_name(id));
        if let Some(file) = crate::library::media::MediaRoot::new(&options.root)
            .ok().and_then(|root| root.existing(Path::new(&path))) {
            let _ = thumbnails::replace_thumbnail(&file, &target);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::scanner::scan;
    use super::*;

    fn fixture() -> (tempfile::TempDir, Connection, ScanOptions) {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(crate::db::schema::SCHEMA_SQL).unwrap();
        let root = dir.path().join("gallery");
        std::fs::create_dir(&root).unwrap();
        (
            dir,
            conn,
            ScanOptions {
                root,
                recursive: true,
                generate_thumbnails: false,
            },
        )
    }

    fn run(conn: &Connection, options: &ScanOptions) -> ScanReport {
        scan(
            conn,
            options.root.parent().unwrap(),
            options,
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap()
    }

    fn write(options: &ScanOptions, name: &str, seed: u8) -> PathBuf {
        let path = options.root.join(name);
        image::RgbImage::from_pixel(3, 2, image::Rgb([seed, 9, 0]))
            .save(&path)
            .unwrap();
        path
    }

    #[test]
    fn internal_assets_are_not_scanned_relinked_or_cleaned() {
        let (dir, conn, options) = fixture();
        let file = write(&options, "12345678.png", 1);
        run(&conn, &options);
        let hidden = options.root.join("nested/.PiXoWo/thumbnails");
        std::fs::create_dir_all(&hidden).unwrap();
        std::fs::rename(&file, hidden.join("12345678.png")).unwrap();
        std::fs::create_dir(options.root.join(".pixowo")).unwrap();
        write(&options, ".pixowo/avatar.png", 8);
        let report = run(&conn, &options);
        assert_eq!((report.scanned, report.relinked, report.missing.len()), (0, 0, 1));
        let mut forged = report.missing;
        forged[0].path = hidden.join("lost.png").to_string_lossy().into_owned();
        assert!(cleanup(&conn, dir.path(), &options, &forged, &AtomicBool::new(false)).is_err());
        assert_eq!(count(&conn, "images"), 1);
    }

    #[test]
    fn relocating_gallery_preserves_pages_cover_and_favorites() {
        let (dir, conn, mut options) = fixture();
        std::fs::create_dir(options.root.join("nested")).unwrap();
        write(&options, "nested/12345678_p0.png", 1);
        write(&options, "nested/12345678_p1.png", 2);
        run(&conn, &options);
        conn.execute_batch(
            "INSERT INTO favorites(name) VALUES ('test');
             INSERT INTO favorite_artworks(favorite_id, artwork_id)
             SELECT last_insert_rowid(), id FROM artworks;",
        ).unwrap();
        let rows = || {
            conn.prepare("SELECT i.id, a.id, i.path, a.local_path FROM images i
                          JOIN artworks a ON a.id=i.artwork_id
                          JOIN favorite_artworks f ON f.artwork_id=a.id ORDER BY i.id")
                .unwrap()
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?,
                                       r.get::<_, String>(2)?, r.get::<_, String>(3)?)))
                .unwrap().collect::<Result<Vec<_>, _>>().unwrap()
        };
        let before = rows();
        assert_eq!(before.len(), 2);
        let old = options.root.clone();
        options.root = dir.path().join("moved");
        std::fs::rename(&old, &options.root).unwrap();
        let report = run(&conn, &options);
        assert_eq!((report.relinked, report.imported, report.duplicates), (2, 0, 0));
        assert!(report.missing.is_empty());
        let rebase = |p: String| options.root.join(Path::new(&p).strip_prefix(&old).unwrap())
            .to_string_lossy().into_owned();
        let expected = before.into_iter().map(|(i, a, p, c)| (i, a, rebase(p), rebase(c)))
            .collect::<Vec<_>>();
        assert_eq!(rows(), expected);
        assert_eq!(run(&conn, &options).duplicates, 2);
    }

    #[test]
    fn relocation_requires_missing_root_and_matching_content() {
        let (dir, conn, mut options) = fixture();
        let name = "12345678_p0.png";
        let old_file = write(&options, name, 1);
        run(&conn, &options);
        let old = options.root.clone();
        options.root = dir.path().join("copy");
        std::fs::create_dir(&options.root).unwrap();
        write(&options, name, 1);
        assert_eq!(run(&conn, &options).relinked, 0);
        std::fs::remove_file(old_file).unwrap();
        assert_eq!(run(&conn, &options).relinked, 0);
        std::fs::remove_dir(old).unwrap();
        write(&options, name, 2);
        assert_eq!(run(&conn, &options).relinked, 0);
        write(&options, name, 1);
        options.recursive = false;
        assert_eq!(run(&conn, &options).relinked, 0);
        options.recursive = true;
        assert_eq!(run(&conn, &options).relinked, 1);
    }

    fn count(conn: &Connection, table: &str) -> usize {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn review_then_clean_whole_and_partial_with_rollback() {
        let (dir, conn, options) = fixture();
        let first = write(&options, "11111111_p0.png", 1);
        let second = write(&options, "11111111_p1.png", 2);
        let local = write(&options, "local.png", 3);
        assert_eq!(run(&conn, &options).imported, 3);
        std::fs::remove_file(&first).unwrap();
        std::fs::remove_file(&local).unwrap();
        let review = run(&conn, &options);
        assert_eq!(review.missing.len(), 2);
        assert_eq!(count(&conn, "images"), 3);
        assert_eq!(
            cleanup(
                &conn,
                dir.path(),
                &options,
                &review.missing,
                &AtomicBool::new(true)
            )
            .unwrap_err()
            .code,
            "CANCELLED"
        );
        let mut stale = review.missing.clone();
        stale[1].page = 99;
        assert!(cleanup(&conn, dir.path(), &options, &stale, &AtomicBool::new(false)).is_err());
        assert_eq!(count(&conn, "images"), 3);
        write(&options, "local.png", 3);
        assert!(
            cleanup(
                &conn,
                dir.path(),
                &options,
                &review.missing,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        assert_eq!(count(&conn, "images"), 3);
        std::fs::remove_file(&local).unwrap();
        cleanup(
            &conn,
            dir.path(),
            &options,
            &review.missing,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(second.is_file());
        assert_eq!(count(&conn, "images"), 1);
        assert_eq!(count(&conn, "artworks"), 1);
        let (page,total,path):(i64,i64,String)=conn.query_row(
            "SELECT i.page,a.page_count,a.local_path FROM images i JOIN artworks a ON a.id=i.artwork_id",[],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
        assert_eq!((page, total), (1, 2));
        assert_eq!(PathBuf::from(path), second);
        assert!(run(&conn, &options).missing.is_empty());
    }

    #[test]
    fn relink_only_identical_content_and_respect_scope() {
        let (dir, conn, mut options) = fixture();
        let original = write(&options, "12345678.png", 1);
        let sub = options.root.join("sub");
        std::fs::create_dir(&sub).unwrap();
        let hidden = write(&options, "sub/hidden.png", 2);
        run(&conn, &options);
        std::fs::remove_file(hidden).unwrap();
        std::fs::rename(original, options.root.join("12345678_p0.png")).unwrap();
        options.recursive = false;
        let report = run(&conn, &options);
        assert_eq!(report.relinked, 1);
        assert!(report.missing.is_empty());
        std::fs::remove_file(options.root.join("12345678_p0.png")).unwrap();
        let different = write(&options, "12345678.png", 9);
        let report = run(&conn, &options);
        assert_eq!(report.relinked, 0);
        assert_eq!(report.missing.len(), 1);
        options.recursive = true;
        std::fs::remove_dir(sub).unwrap();
        let report = run(&conn, &options);
        assert_eq!(report.unverified, 1);
        assert_eq!(report.missing.len(), 1);
        options.root = dir.path().join("other");
        std::fs::create_dir(&options.root).unwrap();
        assert!(run(&conn, &options).missing.is_empty());
        assert!(
            cleanup(
                &conn,
                dir.path(),
                &options,
                &report.missing,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        assert!(different.exists());
    }

    #[test]
    fn cancelled_and_unavailable_scans_never_offer_cleanup() {
        let (dir, conn, options) = fixture();
        let path = write(&options, "missing.png", 3);
        run(&conn, &options);
        std::fs::remove_file(path).unwrap();
        let result = scan(&conn, dir.path(), &options, &AtomicBool::new(true), |_| {}).unwrap();
        assert!(result.cancelled && result.missing.is_empty());
        let report = run(&conn, &options);
        std::fs::remove_dir(&options.root).unwrap();
        assert!(
            cleanup(
                &conn,
                dir.path(),
                &options,
                &report.missing,
                &AtomicBool::new(false)
            )
            .is_err()
        );
        assert_eq!(count(&conn, "images"), 1);
    }
}
