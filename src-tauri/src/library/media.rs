//! Original files only. Internal assets are resolved separately under the library data root.
use super::probe::entry;
use crate::error::{AppError, AppResult};
use std::path::{Component, Path, PathBuf};

pub(crate) const EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "webm"];

pub(crate) fn reserved(name: &str) -> bool {
    let name = name.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    name == ".pixowo" || name.starts_with(".pixowo-ugoira-") || name.starts_with(".pixowo-stage-")
}

pub(crate) fn walkable(item: &walkdir::DirEntry) -> bool {
    !reserved(&item.file_name().to_string_lossy())
        && !item.path_is_symlink()
        && (!item.file_type().is_dir() || entry(item.path()).is_ok_and(|m| m.is_some()))
}

fn invalid() -> AppError {
    AppError::invalid("图片路径越界、包含链接或指向保留目录")
}

#[derive(Debug, Clone)]
pub(crate) struct MediaRoot {
    root: PathBuf,
    canonical: PathBuf,
}

impl MediaRoot {
    pub(crate) fn new(root: &Path) -> AppResult<Self> {
        if !root.is_absolute()
            || root.components().any(|c| c == Component::ParentDir)
            || !entry(root)?.is_some_and(|m| m.is_dir())
        {
            return Err(invalid());
        }
        let canonical = root.canonicalize()?;
        for path in [root, &canonical] {
            if path.iter().any(|part| reserved(&part.to_string_lossy())) {
                return Err(invalid());
            }
        }
        Ok(Self {
            root: root.to_owned(),
            canonical,
        })
    }

    pub(crate) fn configured() -> AppResult<Self> {
        let dir = crate::commands::settings::image_source_dir()?
            .ok_or_else(|| AppError::invalid("未设置图片目录"))?;
        Self::new(Path::new(&dir))
    }

    pub(crate) fn check(&self, path: &Path) -> AppResult<PathBuf> {
        let rel = path
            .strip_prefix(&self.root)
            .or_else(|_| path.strip_prefix(&self.canonical))
            .map_err(|_| invalid())?;
        let mut current = self.root.clone();
        if rel.as_os_str().is_empty() {
            return Err(invalid());
        }
        for component in rel.components() {
            let Component::Normal(part) = component else {
                return Err(invalid());
            };
            let text = part.to_str().ok_or_else(invalid)?;
            if reserved(text) || text.ends_with([' ', '.']) || text.contains([':', '\\', '\0']) {
                return Err(invalid());
            }
            current.push(part);
            // Reject junctions even when the target does not exist yet.
            entry(&current)?;
        }
        Ok(current)
    }

    /// Existing legacy paths must be absolute. Only versioned portable rows may use relative paths.
    pub(crate) fn resolve(&self, path: &Path, portable: bool) -> AppResult<PathBuf> {
        if portable
            && path
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err(invalid());
        }
        let file = if portable {
            self.check(&self.root.join(path))?
        } else {
            self.check(path)?
        };
        if !file
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| EXTENSIONS.contains(&s.to_ascii_lowercase().as_str()))
        {
            return Err(invalid());
        }
        Ok(file)
    }

    pub(crate) fn existing(&self, path: &Path) -> Option<PathBuf> {
        let file = self.resolve(path, false).ok()?;
        let actual = file.canonicalize().ok()?;
        (actual.starts_with(&self.canonical)
            && actual.is_file()
            && !actual.iter().any(|p| reserved(&p.to_string_lossy())))
        .then_some(file)
    }

    pub(crate) fn relative(&self, path: &Path) -> AppResult<String> {
        let file = self.existing(path).ok_or_else(invalid)?;
        self.relative_checked(&file)
    }

    pub(super) fn relative_checked(&self, path: &Path) -> AppResult<String> {
        let file = self.resolve(path, false)?;
        Ok(file
            .strip_prefix(&self.root)
            .map_err(|_| invalid())?
            .to_str()
            .ok_or_else(invalid)?
            .replace('\\', "/"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roots_and_formats_do_not_mix() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("图库");
        let file = dir.join("作者/页.jpg");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"img").unwrap();
        let root = MediaRoot::new(&dir).unwrap();
        assert_eq!(root.relative(&file).unwrap(), "作者/页.jpg");
        let rel = Path::new("作者/页.jpg");
        assert_eq!(root.resolve(rel, true).unwrap(), file);
        assert!(root.resolve(rel, false).is_err());
        assert!(root.resolve(&file, true).is_err());
        assert!(root.resolve(&tmp.path().join("other.jpg"), false).is_err());
        for bad in [
            "../a.jpg",
            "inner/.PiXoWo/avatars/a.png",
            ".pixowo /a.jpg",
            "db.sqlite",
            "a.jpg:stream.png",
            ".pixowo-ugoira-1/frame.jpg",
        ] {
            assert!(root.resolve(Path::new(bad), true).is_err(), "{bad}");
        }
    }
}
