use crate::error::AppResult;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub(super) struct Library {
    pub(super) lease: Option<std::fs::File>,
    pub root: PathBuf,
    pub works: Vec<Work>,
    thumbs: PathBuf,
}
pub(super) struct Work {
    id: i64,
    pixiv: i64,
    title: String,
    author: String,
    tags: String,
    search: String,
    images: Vec<PathBuf>,
    cover_in_scope: bool,
}
fn mime(path: &Path) -> Option<&'static str> {
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "webm" => "video/webm",
            _ => return None,
        },
    )
}

impl Library {
    pub fn load(
        conn: &Connection,
        root: PathBuf,
        thumbs: PathBuf,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> AppResult<Self> {
        let media = crate::library::media::MediaRoot::new(&root)?;
        let mut works: Vec<Work> = Vec::new();
        let mut stmt=conn.prepare(
            "WITH tags_by_work AS (
            SELECT at.artwork_id,group_concat(t.name || ' ' || coalesce(t.translated_name,''),' ') tags
            FROM artwork_tags at JOIN tags t ON t.id=at.tag_id GROUP BY at.artwork_id)
            SELECT a.id,a.pixiv_id,coalesce(a.title,''),coalesce(a.author_name,''),coalesce(t.tags,''),
                   i.path, i.id=(SELECT id FROM images WHERE artwork_id=a.id ORDER BY page,id LIMIT 1)
            FROM artworks a JOIN images i ON i.artwork_id=a.id
            LEFT JOIN tags_by_work t ON t.artwork_id=a.id ORDER BY a.id DESC,i.page,i.id")?;
        let stored = crate::library::runtime::StoredPaths::new(conn)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if cancel.load(std::sync::atomic::Ordering::Acquire) {
                return Err(crate::error::AppError::invalid("已取消图库加载"));
            }
            let raw: String = row.get(5)?;
            let Ok(resolved) = stored.read(&raw) else {
                continue;
            };
            let path = PathBuf::from(resolved);
            if mime(&path).is_none() || media.existing(&path).is_none() {
                continue;
            }
            let id = row.get(0)?;
            if works.last().is_none_or(|w| w.id != id) {
                let pixiv: i64 = row.get(1)?;
                let title: String = row.get(2)?;
                let author: String = row.get(3)?;
                let tags: String = row.get(4)?;
                let search = format!("{pixiv} {title} {author} {tags}").to_lowercase();
                works.push(Work {
                    id,
                    pixiv,
                    title,
                    author,
                    tags,
                    search,
                    images: vec![],
                    cover_in_scope: row.get(6)?,
                });
            }
            works.last_mut().unwrap().images.push(path);
        }
        Ok(Self {
            lease: None,
            root,
            thumbs,
            works,
        })
    }

    pub fn list(&self, page: usize, q: &str) -> Value {
        let q = q.trim().to_lowercase();
        let mut hits = self
            .works
            .iter()
            .enumerate()
            .filter(|(_, w)| w.search.contains(&q))
            .skip(page.saturating_mul(30))
            .take(31);
        let items:Vec<_>=hits.by_ref().take(30).map(|(key,w)|json!({
            "key":key,"title":w.title,"author":w.author,"count":w.images.len(),"pixiv":w.pixiv
        })).collect();
        json!({"items":items,"more":hits.next().is_some()})
    }

    pub fn detail(&self, key: usize) -> Option<Value> {
        let w = self.works.get(key)?;
        Some(json!({"tags":w.tags,"types":w.images.iter().map(|p|mime(p)).collect::<Vec<_>>()}))
    }

    pub fn media(&self, key: usize, page: Option<usize>) -> Option<(PathBuf, &'static str)> {
        let w = self.works.get(key)?;
        let path = w.images.get(page.unwrap_or(0))?;
        let source = crate::library::media::MediaRoot::new(&self.root).ok()?.existing(path)?;
        if page.is_some() {
            return Some((source, mime(path)?));
        }
        if !w.cover_in_scope {
            return None;
        }
        let cover = super::super::thumbnails::existing_cover(&self.thumbs, w.pixiv)?;
        Some((inside(&self.thumbs, &cover)?, "image/jpeg"))
    }
}

fn inside(root: &Path, path: &Path) -> Option<PathBuf> {
    crate::library::probe::entry(root).ok()??;
    crate::library::probe::entry(path).ok()??;
    let file = path.canonicalize().ok()?;
    (file.starts_with(root.canonicalize().ok()?) && file.is_file()).then_some(file)
}
