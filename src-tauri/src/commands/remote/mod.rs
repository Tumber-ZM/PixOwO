//! Read-only LAN access. Only the selected interface is bound.
mod http;
mod library;
mod network;
#[cfg(test)]
mod tests;

use crate::{
    db,
    error::{AppError, AppResult},
    platform::{credentials, paths},
};
use library::Library;
use std::sync::atomic::{AtomicBool, Ordering};
use std::{
    collections::HashMap,
    net::Ipv4Addr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{net::TcpListener, task::JoinSet, time::timeout};
use zeroize::Zeroizing;

#[derive(Default)]
pub struct Remote {
    control: tokio::sync::Mutex<Control>,
    pub changed: Arc<tokio::sync::Notify>,
    loader: Arc<tokio::sync::Mutex<()>>,
}
#[derive(Default)]
struct Control {
    starting: Option<Arc<AtomicBool>>,
    closing: bool,
    touched: bool,
    running: Option<Running>,
    error: Option<String>,
}
struct Running {
    task: tokio::task::JoinHandle<()>,
    current: Arc<Mutex<Option<Arc<Share>>>>,
}
impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// 托盘菜单只需要「是否在跑 + 普通访问地址」。
/// 不能调 `remote_status`：它会调用 `Share::ticket()` 生成扫码登录凭证。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RemoteSummary {
    pub starting: bool,
    pub running: bool,
    pub url: Option<String>,
    pub count: usize,
    pub devices: usize,
    pub error: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
struct Config {
    adapter: String,
    port: u16,
    startup: bool,
    root: String,
    secret: Option<String>,
    open_confirmed: bool,
    #[serde(default)]
    activation: Option<uuid::Uuid>,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            adapter: String::new(),
            port: 18766,
            startup: false,
            root: String::new(),
            secret: None,
            open_confirmed: false,
            activation: None,
        }
    }
}
impl Config {
    fn current_activation() -> AppResult<Option<uuid::Uuid>> {
        let d = paths::DevicePaths(paths::data_dir()?);
        Ok(crate::library::switching::Selection::read(&d)?.activation)
    }

    fn restrict_to(mut self, activation: Option<uuid::Uuid>) -> Self {
        if self.activation != activation {
            self.startup = false;
            self.open_confirmed = false;
            self.root.clear();
        }
        self
    }

    fn load() -> AppResult<Self> {
        let path = paths::data_dir()?.join("remote.json");
        match std::fs::read(path) {
            Ok(data) => {
                let config: Self = serde_json::from_slice(&data)
                    .map_err(|_| AppError::invalid("远程配置无效，请检查 remote.json"))?;
                Ok(config.restrict_to(Self::current_activation()?))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e.into()),
        }
    }
    fn save(&self) -> AppResult<()> {
        use std::io::Write;
        let dir = paths::data_dir()?;
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(
            &serde_json::to_vec(self).map_err(|_| AppError::internal("共享设置保存失败"))?,
        )?;
        tmp.persist(dir.join("remote.json")).map_err(|e| e.error)?;
        Ok(())
    }
    fn validate(&self) -> AppResult<()> {
        if self.port < 1024 {
            return Err(AppError::invalid("端口范围为 1024–65535"));
        }
        if self.secret.is_none() && !self.open_confirmed {
            return Err(AppError::invalid("请先确认无密码共享范围"));
        }
        if self.activation != Self::current_activation()?
            || self.root.is_empty()
            || super::settings::image_source_dir()?.as_deref() != Some(self.root.as_str())
        {
            return Err(AppError::invalid("请先保存图片目录，再重新打开远程访问"));
        }
        Ok(())
    }
}

struct Share {
    library: Arc<Library>,
    host: String,
    password: Option<Arc<Zeroizing<Vec<u8>>>>,
    token: String,
    activity: Mutex<Activity>,
}
#[derive(Default)]
struct Activity {
    ticket: Option<(Instant, String)>,
    peers: HashMap<Ipv4Addr, Instant>,
    failures: HashMap<Ipv4Addr, (Instant, u8)>,
}
impl Share {
    fn ticket(&self) -> Option<String> {
        self.password.as_ref()?;
        self.activity.lock().unwrap().ticket()
    }
}
impl Activity {
    fn ticket(&mut self) -> Option<String> {
        if self
            .ticket
            .as_ref()
            .is_none_or(|(at, _)| at.elapsed() >= Duration::from_secs(120))
        {
            let mut bytes = [0u8; 16];
            getrandom::fill(&mut bytes).ok()?;
            let value = bytes.iter().map(|b| format!("{b:02x}")).collect();
            self.ticket = Some((Instant::now(), value));
        }
        self.ticket.as_ref().map(|(_, v)| v.clone())
    }

    fn redeem(&mut self, value: &str) -> bool {
        if self
            .ticket
            .as_ref()
            .is_some_and(|(at, v)| at.elapsed() < Duration::from_secs(120) && v == value)
        {
            self.ticket = None;
            return true;
        }
        false
    }

    fn login(&mut self, peer: Ipv4Addr, ok: bool) -> bool {
        self.failures
            .retain(|_, (start, _)| start.elapsed() < Duration::from_secs(60));
        let (_, n) = self.failures.entry(peer).or_insert((Instant::now(), 0));
        if *n >= 8 {
            return false;
        }
        if ok {
            self.failures.remove(&peer);
        } else {
            *n += 1;
        }
        ok
    }
    fn active(&mut self) -> usize {
        self.peers
            .retain(|_, t| t.elapsed() < Duration::from_secs(65));
        self.peers.len()
    }
}

#[tauri::command]
pub fn remote_options() -> AppResult<serde_json::Value> {
    let c = Config::load()?;
    Ok(
        serde_json::json!({"adapter":c.adapter,"port":c.port,"startup":c.startup,"password":c.secret.is_some(),
        "confirmed":c.open_confirmed && super::settings::image_source_dir()?.as_deref()==Some(c.root.as_str()),"root":super::settings::image_source_dir()?.unwrap_or_default()}),
    )
}

#[tauri::command]
pub async fn remote_status(state: tauri::State<'_, Remote>) -> AppResult<serde_json::Value> {
    let mut c = state.control.lock().await;
    if c.running.as_ref().is_some_and(|r| r.task.is_finished()) {
        c.running = None;
        c.error = Some("共享服务已停止，请重新开启".into());
    }
    let current = c
        .running
        .as_ref()
        .and_then(|r| r.current.lock().unwrap().clone());
    let running = c.running.is_some();
    let starting = c.starting.is_some();
    let error = c.error.clone();
    drop(c);
    let adapters = network::adapters();
    let share = current.map(|s| {
        let ticket = s.ticket();
        let devices = s.activity.lock().unwrap().active();
        serde_json::json!({
            "url":format!("http://{}/",s.host),
            "root":s.library.root,
            "count":s.library.works.len(),
            "ticket":ticket,
            "devices":devices
        })
    });
    Ok(serde_json::json!({
        "adapters":adapters,
        "running":running,
        "starting":starting,
        "error":error,
        "share":share
    }))
}

pub async fn summary(state: &Remote) -> RemoteSummary {
    let mut c = state.control.lock().await;
    if c.running.as_ref().is_some_and(|r| r.task.is_finished()) {
        c.running = None;
        c.error = Some("共享服务已停止，请重新开启".into());
    }
    let error = c.error.clone();
    let Some(running) = c.running.as_ref() else {
        return RemoteSummary {
            starting: c.starting.is_some(),
            running: false,
            error,
            ..Default::default()
        };
    };
    let current = running.current.lock().unwrap().clone();
    match current {
        Some(share) => {
            let devices = share.activity.lock().unwrap().active();
            RemoteSummary {
                starting: false,
                running: true,
                url: Some(format!("http://{}/", share.host)),
                count: share.library.works.len(),
                devices,
                error,
            }
        }
        None => RemoteSummary {
            running: true,
            error,
            ..Default::default()
        },
    }
}

#[tauri::command]
pub async fn remote_startup(state: tauri::State<'_, Remote>, enabled: bool) -> AppResult<()> {
    let guard = state.control.lock().await;
    if guard.starting.is_some() {
        return Err(AppError::invalid("共享正在开启，请稍后修改"));
    }
    let mut c = Config::load()?;
    if enabled {
        c.validate()?
    }
    c.startup = enabled;
    c.save()
}

impl Remote {
    pub async fn stop(&self, shutdown: bool) {
        let mut c = self.control.lock().await;
        c.touched = true;
        c.closing |= shutdown;
        if let Some(cancel) = c.starting.take() {
            cancel.store(true, Ordering::Release);
        }
        if let Some(mut running) = c.running.take() {
            running.task.abort();
            let _ = (&mut running.task).await;
        }
        c.error = None;
        self.changed.notify_one();
    }

    pub async fn start_saved(&self, restore: bool) -> AppResult<()> {
        self.start(None, restore).await
    }

    async fn start(&self, manual: Option<Config>, restore: bool) -> AppResult<()> {
        let mut control = self.control.lock().await;
        if control.closing || (restore && control.touched) {
            return Ok(());
        }
        control.touched = true;
        if control.starting.is_some() || control.running.is_some() {
            return if manual.is_some() {
                Err(AppError::invalid("共享已开启或正在开启"))
            } else {
                Ok(())
            };
        }
        let save = manual.is_some();
        let config = match manual.map(Ok).unwrap_or_else(Config::load) {
            Ok(config) => config,
            Err(e) => {
                control.error = Some(e.message.clone());
                self.changed.notify_one();
                return Err(e);
            }
        };
        if restore && !config.startup {
            return Ok(());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        control.starting = Some(cancel.clone());
        control.error = None;
        drop(control);
        self.changed.notify_one();

        let result = self.prepare(config, save, cancel.clone()).await;
        let mut c = self.control.lock().await;
        if c.starting
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, &cancel))
        {
            c.starting = None;
            if let Err(e) = &result {
                c.error = Some(e.message.clone());
            }
        }
        self.changed.notify_one();
        if cancel.load(Ordering::Acquire) {
            Ok(())
        } else {
            result
        }
    }
}

// Keep remote start serialized with activation, including the startup restore task.
#[tauri::command]
pub(crate) async fn library_switch(
    app: tauri::AppHandle,
    state: tauri::State<'_, Remote>,
    expected: crate::library::switching::Selection,
    target: uuid::Uuid,
    token: String,
    stop_sharing: bool,
    relocation: Option<std::path::PathBuf>,
) -> AppResult<()> {
    use crate::library::desktop::Desktop;
    use tauri::Manager;
    app.state::<Desktop>().check(Some(&token))?;
    if stop_sharing {
        state.stop(false).await;
    }
    let mut control = state.control.lock().await;
    if control.running.is_some() || control.starting.is_some() {
        return Err(AppError::new("SHARING_ACTIVE", "请先停止共享再切换图库"));
    }
    control.touched = true;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let d = paths::DevicePaths(paths::data_dir()?);
        app.state::<Desktop>().switch(&d, &token, expected, target, relocation.as_deref())
    })
    .await
    .map_err(|_| AppError::internal("切换中断，请重新加载窗口"))?;
    drop(control);
    result
}

#[tauri::command]
pub async fn stop_remote(state: tauri::State<'_, Remote>) -> AppResult<()> {
    state.stop(false).await;
    Ok(())
}

#[tauri::command]
pub async fn start_remote(
    state: tauri::State<'_, Remote>,
    adapter: String,
    port: u16,
    password: Option<String>,
    expected_root: String,
    confirmed: bool,
    startup: bool,
) -> AppResult<()> {
    let old = Config::load()?;
    let secret = match password {
        Some(p) if p.is_empty() => None,
        Some(p) => {
            let p = Zeroizing::new(p);
            if p.trim().is_empty() || p.encode_utf16().count() > 128 {
                return Err(AppError::invalid("请输入有效的访问密码"));
            }
            Some(credentials::seal(p.as_bytes())?)
        }
        None => Some(
            old.secret
                .ok_or_else(|| AppError::invalid("请设置访问密码"))?,
        ),
    };
    let config = Config {
        port,
        adapter,
        startup,
        secret,
        open_confirmed: (old.open_confirmed && old.root == expected_root) || confirmed,
        activation: Config::current_activation()?,
        root: expected_root,
    };
    state.start(Some(config), false).await
}

impl Remote {
    async fn prepare(&self, c: Config, manual: bool, cancel: Arc<AtomicBool>) -> AppResult<()> {
        c.validate()?;
        let password = c
            .secret
            .as_deref()
            .map(|s| {
                credentials::open(s)
                    .filter(|x| !x.is_empty())
                    .map(Arc::new)
                    .ok_or_else(|| AppError::invalid("无法解密，请重新输入访问密码"))
            })
            .transpose()?;
        let root = PathBuf::from(&c.root);
        let permit = self.loader.clone().lock_owned().await;
        if cancel.load(Ordering::Acquire) {
            return Ok(());
        }
        let flag = cancel.clone();
        let library = tokio::task::spawn_blocking(move || -> AppResult<_> {
            let _permit = permit;
            let path = paths::db_path()?;
            if !root.is_dir() || !path.is_file() {
                return Err(AppError::invalid("请先扫描可用的图片目录"));
            }
            let conn = db::open(&path)?;
            let mut lib = Library::load(&conn, root, paths::thumbnails_dir()?, &flag)?;
            // Keep the device upgrade lock until the last in-flight request drops its snapshot.
            lib.lease = Some(crate::library::runtime::hold_current()?);
            if lib.works.is_empty() {
                return Err(AppError::invalid("当前图片目录没有已入库的作品"));
            }
            Ok(Arc::new(lib))
        })
        .await
        .map_err(|_| AppError::internal("加载图库失败"))??;
        let current = Arc::new(Mutex::new(None));
        let slot = current.clone();
        let listen = move |ip| {
            let password = password.clone();
            let library = library.clone();
            let port = c.port;
            async move {
                let listener = network::bind(ip, port).await?;
                let host = listener.local_addr()?.to_string();
                let mut random = [0u8; 32];
                getrandom::fill(&mut random).map_err(|_| AppError::internal("无法初始化会话"))?;
                let token = random.iter().map(|b| format!("{b:02x}")).collect();
                Ok::<_, AppError>((
                    listener,
                    Arc::new(Share {
                        host,
                        password,
                        library,
                        token,
                        activity: Mutex::default(),
                    }),
                ))
            }
        };
        let mut control = self.control.lock().await;
        if cancel.load(Ordering::Acquire) {
            return Ok(());
        }
        c.validate()?;
        let mut selected = network::choose(&network::adapters(), &c.adapter).cloned();
        let mut active = if let Some(a) = &selected {
            Some(listen(a.ip).await?)
        } else {
            None
        };
        if manual {
            c.save()?
        }
        *current.lock().unwrap() = active.as_ref().map(|(_, s)| s.clone());
        let changed = self.changed.clone();
        let task = tokio::spawn(async move {
            let mut tasks = JoinSet::new();
            loop {
                if let Some((listener, share)) = &active {
                    serve(listener, share, &mut tasks).await;
                } else {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
                let next = network::choose(&network::adapters(), &c.adapter).cloned();
                if selected == next && active.is_some() {
                    continue;
                }
                tasks.shutdown().await;
                *slot.lock().unwrap() = None;
                drop(active.take());
                changed.notify_one();
                selected = next;
                if let Some(a) = &selected {
                    active = listen(a.ip).await.ok();
                    *slot.lock().unwrap() = active.as_ref().map(|(_, s)| s.clone());
                    changed.notify_one();
                }
            }
        });
        control.starting = None;
        control.running = Some(Running { task, current });
        control.error = None;
        Ok(())
    }
}
async fn serve(listener: &TcpListener, share: &Arc<Share>, tasks: &mut JoinSet<()>) {
    let end = tokio::time::Instant::now() + Duration::from_secs(5);
    let overlay = listener
        .local_addr()
        .ok()
        .is_some_and(|a| matches!(a.ip(),std::net::IpAddr::V4(ip) if network::tailscale(ip)));
    while let Ok(Ok((mut socket, peer))) = tokio::time::timeout_at(end, listener.accept()).await {
        while tasks.try_join_next().is_some() {}
        let std::net::IpAddr::V4(ip) = peer.ip() else {
            continue;
        };
        if tasks.len() >= 48
            || !(ip.is_private() || ip.is_loopback() || (overlay && network::tailscale(ip)))
        {
            continue;
        }
        let share = share.clone();
        tasks.spawn(async move {
            let _ = timeout(
                Duration::from_secs(300),
                http::handle(&mut socket, &share, ip),
            )
            .await;
        });
    }
}
