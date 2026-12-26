use std::{fs, io, path::Path};
use uuid::Uuid;

use super::{LibraryContext, Manifest, read_json};
use crate::{
    db::access::open_probe,
    platform::paths::{DB_FILE_NAME, DevicePaths},
};

#[derive(Debug, PartialEq)]
pub(crate) enum Probe {
    Ready(LibraryContext),
    Offline,
    Empty,
    Unmanaged,
    Legacy,
    Unreadable(io::ErrorKind),
    InvalidLayout,
    MissingManifest,
    InvalidManifest,
    UnsupportedVersion,
    IdentityMismatch,
    MissingDatabase,
    PendingJournal,
    InvalidDatabase,
    DatabaseUnavailable,
}

// Never follow links inside the reserved metadata directory.
pub(crate) fn entry(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(m) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return Err(io::ErrorKind::InvalidInput.into());
                }
            }
            if m.is_symlink() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            Ok(Some(m))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(crate) fn inspect(root: &Path, expected: Option<Uuid>) -> Probe {
    check(root, expected, false).unwrap_or_else(|e| Probe::Unreadable(e.kind()))
}

// The current image root lives in device settings, separate from library.db.
// Only use this hint for the explicitly configured directory.
pub(crate) fn inspect_current(device: &DevicePaths, configured_root: &Path) -> Probe {
    let result = inspect(configured_root, None);
    if matches!(result, Probe::Empty | Probe::Unmanaged) {
        match entry(&device.legacy_db()) {
            Ok(Some(m)) if m.is_file() => return Probe::Legacy,
            Err(e) => return Probe::Unreadable(e.kind()),
            _ => {}
        }
    }
    result
}

pub(super) fn live(root: &Path, id: Uuid) -> Probe {
    check(root, Some(id), true).unwrap_or_else(|e| Probe::Unreadable(e.kind()))
}

fn check(root: &Path, expected: Option<Uuid>, live: bool) -> io::Result<Probe> {
    use Probe::*;
    let root = match root.canonicalize() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Offline),
        other => other?,
    };
    let dir = root.join(".pixowo");
    match entry(&dir)? {
        None => {
            if expected.is_some() {
                return Ok(MissingManifest);
            }
            for file in [DB_FILE_NAME, "archive.db"] {
                if entry(&root.join(file))?.is_some() {
                    return Ok(Legacy);
                }
            }
            return Ok(if fs::read_dir(root)?.next().transpose()?.is_some() {
                Unmanaged
            } else {
                Empty
            });
        }
        Some(m) if !m.is_dir() => return Ok(InvalidLayout),
        _ => {}
    }
    let file = dir.join("library.json");
    match entry(&file)? {
        None => return Ok(MissingManifest),
        Some(m) if !m.is_file() => return Ok(InvalidManifest),
        _ => {}
    }
    let json = match read_json(&file) {
        Err(e) if e.kind() == io::ErrorKind::InvalidData => return Ok(InvalidManifest),
        other => other?,
    };
    if json["format_version"].as_u64().is_some_and(|v| v != 1) {
        return Ok(UnsupportedVersion);
    }
    let Ok(manifest) = serde_json::from_value::<Manifest>(json) else {
        return Ok(InvalidManifest);
    };
    if manifest.format != "pixowo-library"
        || manifest.library_id.is_nil()
        || manifest.name.trim().is_empty()
    {
        return Ok(InvalidManifest);
    }
    if expected.is_some_and(|id| id != manifest.library_id) {
        return Ok(IdentityMismatch);
    }
    let context = LibraryContext { root, manifest };
    for suffix in ["-wal", "-shm", "-journal"] {
        if let Some(info) = entry(&dir.join(format!("{DB_FILE_NAME}{suffix}")))? {
            if !info.is_file() {
                return Ok(InvalidDatabase);
            }
            if !live {
                return Ok(PendingJournal);
            }
        }
    }
    match entry(&context.database())? {
        None => return Ok(MissingDatabase),
        Some(m) if !m.is_file() || m.len() == 0 => return Ok(InvalidDatabase),
        _ => {}
    }
    if live {
        return Ok(Ready(context));
    }
    let Ok(db) = open_probe(&context.database()) else {
        return Ok(DatabaseUnavailable);
    };
    let integrity = db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0));
    let schema = "SELECT a.pixiv_id, i.page, i.path FROM artworks a
                  JOIN images i ON i.artwork_id=a.id LIMIT 0";
    if integrity.as_deref() != Ok("ok") || db.prepare(schema).is_err() {
        return Ok(InvalidDatabase);
    }
    Ok(Ready(context))
}
