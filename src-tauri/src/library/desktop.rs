//! Desktop-only grants. An old URL must not become valid on a round trip to a library.
use super::{
    probe,
    switching::{self, Selection},
};
use crate::{
    error::{AppError, AppResult},
    platform::paths::{self, DevicePaths},
};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::RwLock,
};
use tauri::{
    http::{header, Request, Response},
    Manager,
};
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Desktop(RwLock<Access>);

#[derive(Default)]
struct Access {
    token: String,
    data: Option<PathBuf>,
    originals: HashSet<PathBuf>,
}

fn busy() -> AppError {
    AppError::new("LIBRARY_BUSY", "正在切换图库，请稍后重试")
}
fn stale() -> AppError {
    AppError::new("LIBRARY_CHANGED", "图库已切换，请重新加载窗口")
}

impl Desktop {
    pub fn refresh(&self) {
        let data = paths::library_data_dir().ok();
        let mut state = self.0.write().unwrap();
        state.data = data;
        state.originals.clear();
    }

    pub fn grant(&self, path: PathBuf) {
        if let Ok(real) = path.canonicalize() {
            self.0.write().unwrap().originals.insert(real);
        }
    }

    pub fn check(&self, token: Option<&str>) -> AppResult<()> {
        let access = self.0.try_read().map_err(|_| busy())?;
        if access.token.is_empty() || token != Some(access.token.as_str()) {
            return Err(stale());
        }
        Ok(())
    }

    pub fn switch(
        &self,
        d: &DevicePaths,
        token: &str,
        expected: Selection,
        target: Uuid,
        relocation: Option<&Path>,
    ) -> AppResult<()> {
        let mut state = self.0.try_write().map_err(|_| busy())?;
        if state.token.is_empty() || state.token != token {
            return Err(stale());
        }
        let next = super::new_id()?.to_string();
        let (_, root) = switching::activate_with_root(d, expected, target, relocation)?;
        // No fallible work after the atomic registry replacement.
        *state = Access {
            token: next,
            data: Some(root.join(".pixowo")),
            originals: HashSet::new(),
        };
        Ok(())
    }
}

#[derive(serde::Serialize)]
pub(crate) struct Bootstrap {
    token: String,
    selection: Option<Selection>,
}

#[tauri::command]
pub(crate) fn library_session(state: tauri::State<'_, Desktop>) -> AppResult<Bootstrap> {
    let mut state = state.0.try_write().map_err(|_| busy())?;
    if state.token.is_empty() {
        state.token = super::new_id()?.to_string();
    }
    let selection = paths::data_dir()
        .and_then(|dir| Selection::read(&DevicePaths(dir)))
        .ok();
    Ok(Bootstrap {
        token: state.token.clone(),
        selection,
    })
}

pub(crate) fn route<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool {
    move |request| {
        let msg = &request.message;
        if msg.command() != "library_session" {
            let token = msg
                .headers()
                .get("x-pixowo-session")
                .and_then(|h| h.to_str().ok());
            if let Err(e) = msg.webview_ref().state::<Desktop>().check(token) {
                request.resolver.reject(e);
                return true;
            }
        }
        handler(request)
    }
}

impl Access {
    fn open(&self, token: &str, file: &Path) -> Option<fs::File> {
        if self.token.is_empty() || self.token != token || !file.is_absolute() {
            return None;
        }
        if !probe::entry(file).ok()??.is_file() {
            return None;
        }
        let actual = file.canonicalize().ok()?;
        if !self.originals.contains(&actual) {
            let data = self.data.as_ref()?;
            let parent = file.parent()?;
            if !(parent == data.join("thumbnails") || parent == data.join("avatars"))
                || !probe::entry(parent).ok()??.is_dir()
                || actual.parent()? != parent.canonicalize().ok()?
            {
                return None;
            }
        }
        fs::File::open(actual).ok()
    }
}

fn deny(code: u16) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .unwrap()
}

fn serve(access: &Desktop, req: Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    if !matches!(req.method().as_str(), "GET" | "HEAD") {
        return None;
    }
    let raw = req.uri().path().strip_prefix('/')?;
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .ok()?;
    let file = Path::new(decoded.as_ref());
    let mime = match file.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "png" => "image/png",
        "gif" => "image/gif",
        "webm" => "video/webm",
        _ => return None,
    };
    let token = req.uri().query()?.strip_prefix("session=")?;
    let mut input = access.0.read().ok()?.open(token, file)?;
    let size = input.metadata().ok()?.len();
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header(header::ACCEPT_RANGES, "bytes");
    if let Some(origin) = req.headers().get(header::ORIGIN) {
        if matches!(
            origin.to_str().ok()?,
            "http://tauri.localhost"
                | "https://tauri.localhost"
                | "tauri://localhost"
                | "http://localhost:5173"
        ) {
            response = response.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        } else {
            return None;
        }
    }
    let len = if let Some(range) = req.headers().get(header::RANGE) {
        let ranges = http_range::HttpRange::parse(range.to_str().ok()?, size).unwrap_or_default();
        if ranges.len() != 1 || ranges[0].length == 0 {
            return Response::builder()
                .status(416)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(vec![])
                .ok();
        }
        let r = &ranges[0];
        let n = r.length.min(2 * 1024 * 1024);
        input.seek(SeekFrom::Start(r.start)).ok()?;
        response = response.status(206).header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{size}", r.start, r.start + n - 1),
        );
        n
    } else {
        size
    };
    let mut body = Vec::new();
    if req.method() == "GET" {
        input.take(len).read_to_end(&mut body).ok()?;
        if body.len() as u64 != len {
            return None;
        }
    }
    // A switch during a slow disk read invalidates this response.
    access.check(Some(token)).ok()?;
    response.header(header::CONTENT_LENGTH, len).body(body).ok()
}

pub(crate) fn protocol(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    req: Request<Vec<u8>>,
    res: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        res.respond(serve(&app.state::<Desktop>(), req).unwrap_or_else(|| deny(403)));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{catalog, registry::Registry};

    fn request(path: &Path, token: &str, range: Option<&str>) -> Request<Vec<u8>> {
        let encoded = percent_encoding::utf8_percent_encode(
            path.to_str().unwrap(),
            percent_encoding::NON_ALPHANUMERIC,
        );
        let mut req = Request::builder().uri(format!(
            "http://pixmedia.localhost/{encoded}?session={token}"
        ));
        if let Some(value) = range {
            req = req.header(header::RANGE, value);
        }
        req.body(vec![]).unwrap()
    }

    #[test]
    fn rotate_only_on_commit_and_never_reuse_old_grants() -> AppResult<()> {
        let temp = crate::library::library_tempdir()?;
        let d = DevicePaths(temp.path().join("device"));
        fs::create_dir(&d.0)?;
        let make = |name: &str| -> AppResult<_> {
            let root = temp.path().join(name);
            fs::create_dir(&root)?;
            let id = catalog::create(&root, name)?;
            Registry::register(&d, &root).unwrap();
            let thumb = root.join(".pixowo/thumbnails/7.jpg");
            let file = root.join("7 #图片%.webm");
            fs::write(&file, b"0123456789")?;
            fs::write(&thumb, name)?;
            Ok((id, file, thumb))
        };
        let (a, original, thumb) = make("A")?;
        let (b, other, second) = make("B")?;
        let access = Desktop::default();
        access.0.write().unwrap().token = "initial".into();
        let token = || access.0.read().unwrap().token.clone();
        let select = |id| access.switch(&d, &token(), Selection::read(&d).unwrap(), id, None);
        let allowed = |file: &Path, key: &str| serve(&access, request(file, key, None)).is_some();
        select(a)?;
        let first = token();
        assert!(allowed(&thumb, &first));
        assert!(!allowed(&original, &first));
        assert!(!allowed(&second, &first));
        access.grant(original.clone());
        assert!(allowed(&original, &first));
        assert!(!allowed(&other, &first));
        let r = serve(&access, request(&original, &first, Some("bytes=2-5"))).unwrap();
        assert_eq!(r.status(), 206);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 2-5/10");
        assert_eq!(r.body(), b"2345");
        assert_eq!(
            serve(&access, request(&original, &first, Some("bytes=30-")))
                .unwrap()
                .status(),
            416
        );
        assert!(select(Uuid::nil()).is_err());
        assert!(allowed(&original, &first));
        select(b)?;
        assert!(access.check(Some(&first)).is_err());
        assert!(!allowed(&thumb, &first));
        assert!(!allowed(&original, &token()));
        assert!(!allowed(&thumb, &token()));
        assert!(allowed(&second, &token()));
        select(a)?;
        assert!(!allowed(&original, &token()));
        access.grant(original.clone());
        assert!(allowed(&original, &token()));
        assert!(!allowed(&original, &first));
        assert!(!allowed(&thumb, &first));
        Ok(())
    }
}
