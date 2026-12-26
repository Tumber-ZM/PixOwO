pub(crate) mod convert;
pub(crate) mod media;
pub(crate) mod probe;
pub(crate) mod registry;
pub(crate) mod runtime;
pub(crate) mod tasks;
pub(crate) mod upgrade;
pub(crate) mod wizard;

use std::path::{Path, PathBuf};

use serde::Deserialize;
use uuid::Uuid;

use crate::platform::paths::DB_FILE_NAME;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    format_version: u32,
    library_id: Uuid,
    name: String,
}

#[derive(Debug, PartialEq)]
pub(crate) struct LibraryContext {
    root: PathBuf,
    manifest: Manifest,
}

impl LibraryContext {
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn id(&self) -> Uuid {
        self.manifest.library_id
    }

    pub(crate) fn name(&self) -> &str {
        &self.manifest.name
    }

    pub(crate) fn data_root(&self) -> PathBuf {
        self.root.join(".pixowo")
    }

    pub(crate) fn resolve_image(&self, value: &Path) -> crate::error::AppResult<PathBuf> {
        media::MediaRoot::new(&self.root)?.resolve(value, true)
    }

    pub(crate) fn database(&self) -> PathBuf {
        self.data_root().join(DB_FILE_NAME)
    }

    pub(crate) fn raw(&self) -> PathBuf {
        self.root.join(".pixowo/raw")
    }

    pub(crate) fn metadata(&self) -> PathBuf {
        self.root.join(".pixowo/metadata")
    }

    pub(crate) fn thumbnails(&self) -> PathBuf {
        self.root.join(".pixowo/thumbnails")
    }

    pub(crate) fn avatars(&self) -> PathBuf {
        self.root.join(".pixowo/avatars")
    }
}

fn read_json(path: &Path) -> std::io::Result<serde_json::Value> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 1024 * 1024 {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    serde_json::from_slice(&bytes)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}
