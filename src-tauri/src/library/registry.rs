use super::{
    probe::{self, Probe},
    read_json,
};
use crate::platform::paths::DevicePaths;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("invalid library registry")]
    Invalid,
    #[error("unsupported registry version")]
    Version,
    #[error("duplicate library ID")]
    Duplicate,
    #[error("overlapping library roots")]
    Overlap,
    #[error("图库选择已变化，请刷新后再试")]
    Stale,
    #[error("当前图库不能移除，请先切换到其他图库")]
    Active,
    #[error("图库未登记，请刷新后重试")]
    Unknown,
    #[error("library unavailable: {0:?}")]
    Unavailable(Probe),
}

type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Local,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: Uuid,
    #[serde(rename = "type")]
    kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    display_name: Option<String>,
    root: PathBuf,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Registry {
    version: u32,
    active_library_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    activation: Option<Uuid>,
    libraries: Vec<Entry>,
}

// Keep missing drives registered. Compare canonical components when online,
// and the saved path when offline. Never rely on a string prefix alone.
pub(super) fn key(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(Error::Invalid);
    }
    let path = match path.canonicalize() {
        Ok(p) => p,
        // A disconnected or inaccessible volume must not block recovery of
        // other entries. Registration itself always requires a successful probe.
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound
                    | io::ErrorKind::PermissionDenied
                    | io::ErrorKind::NotConnected
            ) =>
        {
            path.to_owned()
        }
        Err(e) => return Err(e.into()),
    };
    #[cfg(windows)]
    let path = {
        let value = path.to_str().ok_or(Error::Invalid)?;
        PathBuf::from(value.strip_prefix(r"\\?\").unwrap_or(value).to_lowercase())
    };
    Ok(path)
}

impl Registry {
    pub(super) fn selection(&self) -> super::switching::Selection {
        super::switching::Selection {
            id: self.active_library_id,
            activation: self.activation,
        }
    }

    // The caller holds the exclusive device lease. Check identity again inside the
    // registry transaction, including the registered path and the prior activation.
    pub(super) fn select_registered(
        device: &DevicePaths,
        expected: super::switching::Selection,
        target: &super::LibraryContext,
        activation: Uuid,
        relocate: bool,
    ) -> Result<super::switching::Selection> {
        Self::update(device, |reg| {
            if reg.selection() != expected {
                return Err(Error::Stale);
            }
            let id = target.id();
            if relocate {
                if expected.id != Some(id) {
                    return Err(Error::Stale);
                }
                reg.entry_mut(id)?.root = target.root().to_owned();
            }
            match reg.status(id)? {
                Probe::Ready(c) if &c == target => {}
                Probe::Ready(_) => return Err(Error::Stale),
                other => return Err(Error::Unavailable(other)),
            }
            reg.active_library_id = Some(id);
            reg.activation = Some(activation);
            Ok(reg.selection())
        })
    }

    pub(crate) fn active_id(&self) -> Option<Uuid> {
        self.active_library_id
    }

    pub(crate) fn entries(&self) -> impl Iterator<Item = (Uuid, &Path)> {
        self.libraries.iter().map(|e| (e.id, e.root.as_path()))
    }

    pub(crate) fn load(device: &DevicePaths) -> Result<Self> {
        let path = device.registry();
        match probe::entry(&path)? {
            None => {
                return Ok(Self {
                    version: 1,
                    active_library_id: None,
                    activation: None,
                    libraries: vec![],
                });
            }
            Some(m) if !m.is_file() => return Err(Error::Invalid),
            _ => {}
        }
        let json = read_json(&path)?;
        if json["version"].as_u64() != Some(1) {
            return Err(Error::Version);
        }
        let registry: Self = serde_json::from_value(json).map_err(|_| Error::Invalid)?;
        registry.validate()?;
        Ok(registry)
    }

    fn validate(&self) -> Result<()> {
        let mut ids = std::collections::HashSet::new();
        let mut paths = Vec::<PathBuf>::new();
        for library in &self.libraries {
            if library.id.is_nil() {
                return Err(Error::Invalid);
            }
            if !ids.insert(library.id) {
                return Err(Error::Duplicate);
            }
            let root = key(&library.root)?;
            if paths
                .iter()
                .any(|p| root.starts_with(p) || p.starts_with(&root))
            {
                return Err(Error::Overlap);
            }
            paths.push(root);
        }
        if self.active_library_id.is_some_and(|id| !ids.contains(&id)) {
            return Err(Error::Unknown);
        }
        Ok(())
    }

    pub(crate) fn status(&self, id: Uuid) -> Result<Probe> {
        let library = self
            .libraries
            .iter()
            .find(|e| e.id == id)
            .ok_or(Error::Unknown)?;
        Ok(probe::inspect(&library.root, Some(id)))
    }

    // Serialize the entire read/modify/replace sequence across app instances.
    fn update<T>(device: &DevicePaths, change: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        probe::entry(&device.0.join("libraries.lock"))?;
        let lock = fs::File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(device.0.join("libraries.lock"))?;
        lock.lock()?;
        let mut registry = Self::load(device)?;
        let result = change(&mut registry)?;
        registry.validate()?;
        let bytes = serde_json::to_vec_pretty(&registry).map_err(|_| Error::Invalid)?;
        if bytes.len() > 1024 * 1024 {
            return Err(Error::Invalid);
        }
        let mut tmp = NamedTempFile::new_in(&device.0)?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        tmp.persist(device.registry()).map_err(|e| e.error)?;
        Ok(result)
    }

    // First activation is one registry replacement. A replay must refer to the same root.
    pub(super) fn activate_upgrade(device: &DevicePaths, root: &Path, id: Uuid) -> Result<()> {
        Self::update(device, |reg| {
            let context = match probe::inspect(root, Some(id)) {
                Probe::Ready(c) => c,
                other => return Err(Error::Unavailable(other)),
            };
            if reg.active_library_id.is_some() && reg.active_library_id != Some(id) {
                return Err(Error::Invalid);
            }
            if let Some(existing) = reg.libraries.iter().find(|e| e.id == id) {
                if key(&existing.root)? != key(context.root())? || reg.active_library_id != Some(id)
                {
                    return Err(Error::Duplicate);
                }
            } else {
                reg.libraries.push(Entry {
                    id,
                    kind: Kind::Local,
                    display_name: None,
                    root: context.root,
                });
            }
            reg.active_library_id = Some(id);
            Ok(())
        })
    }

    pub(super) fn undo_upgrade(device: &DevicePaths, root: &Path, id: Uuid) -> Result<()> {
        Self::update(device, |reg| {
            if let Some(existing) = reg.libraries.iter().find(|e| e.id == id) {
                if reg.active_library_id != Some(id) || key(&existing.root)? != key(root)? {
                    return Err(Error::Invalid);
                }
                reg.libraries.retain(|e| e.id != id);
                reg.active_library_id = None;
            } else if reg.active_library_id.is_some() {
                return Err(Error::Invalid);
            }
            Ok(())
        })
    }

    pub(crate) fn register(device: &DevicePaths, root: &Path) -> Result<Uuid> {
        Self::register_expected(device, root, None)
    }

    pub(super) fn register_expected(
        device: &DevicePaths,
        root: &Path,
        expected: Option<Uuid>,
    ) -> Result<Uuid> {
        Self::update(device, |reg| {
            let context = match probe::inspect(root, expected) {
                Probe::Ready(c) => c,
                other => return Err(Error::Unavailable(other)),
            };
            let id = context.manifest.library_id;
            reg.libraries.push(Entry {
                id,
                kind: Kind::Local,
                display_name: None,
                root: context.root,
            });
            Ok(id)
        })
    }

    fn entry_mut(&mut self, id: Uuid) -> Result<&mut Entry> {
        self.libraries
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or(Error::Unknown)
    }

    pub(super) fn display_name(&self, id: Uuid) -> Option<&str> {
        self.libraries
            .iter()
            .find(|e| e.id == id)?
            .display_name
            .as_deref()
    }

    pub(super) fn rename(device: &DevicePaths, id: Uuid, name: String) -> Result<()> {
        Self::update(device, |reg| {
            reg.entry_mut(id)?.display_name = Some(name);
            Ok(())
        })
    }

    pub(crate) fn relocate(device: &DevicePaths, id: Uuid, root: &Path) -> Result<()> {
        Self::update(device, |reg| {
            if reg.active_id() == Some(id) {
                return Err(Error::Stale);
            }
            let entry = reg.entry_mut(id)?;
            match probe::inspect(root, Some(id)) {
                Probe::Ready(c) => entry.root = c.root,
                other => return Err(Error::Unavailable(other)),
            }
            Ok(())
        })
    }

    pub(crate) fn detach(device: &DevicePaths, id: Uuid) -> Result<()> {
        Self::update(device, |reg| {
            let i = reg
                .libraries
                .iter()
                .position(|e| e.id == id)
                .ok_or(Error::Unknown)?;
            if reg.active_library_id == Some(id) {
                return Err(Error::Active);
            }
            reg.libraries.remove(i);
            Ok(())
        })
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
