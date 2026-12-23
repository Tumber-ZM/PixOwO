//! 托盘图标、托盘菜单与窗口关闭→隐藏的生命周期。
//!
//! 第一版后台方案保留 WebView2：关窗只 `hide()`，不销毁窗口。React 状态、
//! 事件监听和任务进度条都留着，Rust 侧的共享服务和下载任务也照常运行。

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use super::remote::{self, Remote, RemoteSummary};

/// 后端 → 前端的托盘通知（打开设置页 / 显示 toast）。
pub const TRAY_NOTICE_EVENT: &str = "tray-notice";

pub const TRAY_ID: &str = "pixowo-main-tray";

const ID_SHOW: &str = "pixowo.tray.show";
const ID_STATUS: &str = "pixowo.tray.status";
const ID_COPY: &str = "pixowo.tray.copy";
const ID_START: &str = "pixowo.tray.start";
const ID_STOP: &str = "pixowo.tray.stop";
const ID_CHECK: &str = "pixowo.tray.check";
const ID_QUIT: &str = "pixowo.tray.quit";

/// 只有托盘确实创建成功，才允许关窗时隐藏。托盘失败时窗口保持常规关闭行为。
#[derive(Default)]
pub struct TrayState {
    ready: AtomicBool,
    checking: AtomicBool,
    pending: Mutex<Vec<serde_json::Value>>,
    handles: Mutex<Option<TrayHandles>>,
}

#[derive(Clone)]
struct TrayHandles {
    menu: Menu<tauri::Wry>,
    status: MenuItem<tauri::Wry>,
    copy: MenuItem<tauri::Wry>,
    start: MenuItem<tauri::Wry>,
    stop: MenuItem<tauri::Wry>,
    check: MenuItem<tauri::Wry>,
}

static EXITING: AtomicBool = AtomicBool::new(false);

/// 托盘退出已经发起，或 RunEvent::ExitRequested 已到达：不再拦截关窗。
pub fn mark_exiting() {
    EXITING.store(true, Ordering::SeqCst);
}

pub fn is_exiting() -> bool {
    EXITING.load(Ordering::SeqCst)
}

/// 纯判定，便于单测：只有「关窗到托盘已开 + 托盘成功 + 不是真退出」才隐藏。
pub fn should_hide_on_close(close_to_tray: bool, tray_ready: bool, exiting: bool) -> bool {
    close_to_tray && tray_ready && !exiting
}

pub fn tray_ready<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.state::<TrayState>().ready.load(Ordering::SeqCst)
}

/// 创建托盘。返回 Err 时调用方必须显示主窗口并提示，绝不能静默躲进托盘。
pub fn setup(app: &AppHandle) -> Result<(), String> {
    let show = MenuItem::with_id(app, ID_SHOW, "显示主窗口", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let status = MenuItem::with_id(app, ID_STATUS, "未共享", false, None::<&str>)
        .map_err(|error| error.to_string())?;
    let copy = MenuItem::with_id(app, ID_COPY, "复制访问地址", false, None::<&str>)
        .map_err(|error| error.to_string())?;
    let start = MenuItem::with_id(app, ID_START, "开启共享", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let stop = MenuItem::with_id(app, ID_STOP, "停止共享", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let check = MenuItem::with_id(app, ID_CHECK, "立即检查订阅", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let quit = MenuItem::with_id(app, ID_QUIT, "退出 PixOwO", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let sep1 = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    let sep2 = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;
    let sep3 = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;

    let menu = Menu::with_items(
        app,
        &[
            &show, &sep1, &status, &copy, &start, &sep2, &check, &sep3, &quit,
        ],
    )
    .map_err(|error| error.to_string())?;

    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| "找不到窗口图标".to_string())?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu_event(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|error| error.to_string())?;

    let state = app.state::<TrayState>();
    if let Ok(mut guard) = state.handles.lock() {
        *guard = Some(TrayHandles {
            menu,
            status,
            copy,
            start,
            stop,
            check,
        });
    }
    state.ready.store(true, Ordering::SeqCst);
    Ok(())
}

/// setup 末尾调用：决定启动时先显示窗口，还是留在托盘。
pub fn startup_window(app: &AppHandle, tray_error: Option<&str>) {
    let start_hidden = super::settings::view()
        .map(|view| view.start_minimized_to_tray)
        .unwrap_or(false);
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if start_hidden && tray_error.is_none() {
        return;
    }
    let _ = window.show();
    let _ = window.set_focus();
    if let Some(error) = tray_error {
        message_dialog(
            app,
            "PixOwO 托盘",
            &format!("托盘图标创建失败：{error}\n程序将继续以普通窗口运行。"),
        );
    }
}

/// 让隐藏的主窗口回来（托盘双击、单实例二次启动、托盘菜单「显示主窗口」）。
pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// 窗口 CloseRequested 的统一出口。
pub fn on_close_requested<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    api: &tauri::CloseRequestApi,
) {
    if window.label() != "main" {
        return;
    }
    let close_to_tray = super::settings::view()
        .map(|view| view.close_to_tray)
        .unwrap_or(false);
    let hiding = should_hide_on_close(close_to_tray, tray_ready(window.app_handle()), is_exiting())
        && !windows_session_ending();
    if hiding {
        api.prevent_close();
        let _ = window.hide();
    }
}

#[cfg(windows)]
fn windows_session_ending() -> bool {
    // SM_SHUTTINGDOWN: 系统正在注销 / 关机。这时不能拦截窗口关闭。
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
            windows_sys::Win32::UI::WindowsAndMessaging::SM_SHUTTINGDOWN,
        ) != 0
    }
}

#[cfg(not(windows))]
fn windows_session_ending() -> bool {
    false
}

fn on_menu_event(app: &AppHandle, id: &str) {
    if is_exiting() {
        return;
    }
    match id {
        ID_SHOW => show_main(app),
        ID_COPY => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { copy_address(&app).await });
        }
        ID_STOP => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { app.state::<Remote>().stop(false).await });
        }
        ID_START => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = app.state::<Remote>().start_saved(false).await {
                    notify(
                        &app,
                        "无法开启共享",
                        &error.message,
                        "error",
                        Some("remote"),
                    );
                    show_main(&app);
                }
            });
        }
        ID_CHECK => {
            if app
                .state::<TrayState>()
                .checking
                .swap(true, Ordering::SeqCst)
            {
                return;
            }
            let app = app.clone();
            tauri::async_runtime::spawn(async move { check_subscriptions(&app).await });
        }
        ID_QUIT => request_exit(app),
        _ => {}
    }
}

async fn copy_address(app: &AppHandle) {
    let state = app.state::<Remote>();
    let summary = remote::summary(&state).await;
    let Some(url) = summary.url else { return };
    if clipboard_write(app, &url) {
        if let Some(handles) = handles(app) {
            let _ = handles.copy.set_text("已复制访问地址");
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1600)).await;
            if let Some(handles) = handles(&app) {
                let _ = handles.copy.set_text("复制访问地址");
            }
        });
    } else {
        message_dialog(
            app,
            "复制访问地址",
            "复制失败，请打开主窗口手动复制访问地址。",
        );
    }
}

async fn check_subscriptions(app: &AppHandle) {
    let state = app.state::<super::task::TaskRegistry>();
    let Some(menu) = handles(app) else { return };
    let _ = menu.check.set_enabled(false);
    let _ = menu.check.set_text("正在检查订阅…");
    let label =
        match super::subs::check_enabled(&state, Some(super::task::desktop_events(app)), false)
            .await
        {
            Ok(batch) => {
                if batch.results.iter().any(|r| r.downloaded > 0) {
                    notify(
                        app,
                        "订阅更新",
                        &subscription_label(&batch),
                        "info",
                        Some("imported"),
                    );
                }
                subscription_label(&batch)
            }
            Err(error) => {
                message_dialog(app, "订阅检查", &error.message);
                "订阅检查失败".into()
            }
        };
    let _ = menu.check.set_text(label);
    tokio::time::sleep(Duration::from_secs(3)).await;
    let _ = menu.check.set_text("立即检查订阅");
    app.state::<TrayState>()
        .checking
        .store(false, Ordering::SeqCst);
    let _ = menu.check.set_enabled(true);
}

fn subscription_label(batch: &super::subs::SubBatch) -> String {
    if batch.cancelled {
        return "订阅检查已取消".into();
    }
    let count: usize = batch.results.iter().map(|r| r.downloaded).sum();
    if batch.check_failed > 0 || batch.results.iter().any(|r| r.failed > 0) {
        format!("部分失败 · 已下载 {count} 件")
    } else {
        format!("检查完成 · 下载 {count} 件")
    }
}

fn request_exit(app: &AppHandle) {
    if EXITING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // 先停掉共享（abort 任务并 await，listener / 端口随之释放），再退出进程。
        let service = app.state::<Remote>();
        if tokio::time::timeout(Duration::from_secs(3), service.stop(true))
            .await
            .is_err()
        {
            crate::logging::write("WARN", "tray", "共享停止超时，正在退出");
        }
        app.exit(0);
    });
}

fn share_action(summary: &RemoteSummary) -> (&'static str, &'static str) {
    if summary.starting {
        (ID_STOP, "取消开启")
    } else if summary.running {
        (ID_STOP, "停止共享")
    } else {
        (ID_START, "开启共享")
    }
}

impl TrayHandles {
    fn update_action(
        &self,
        previous: &RemoteSummary,
        current: &RemoteSummary,
    ) -> tauri::Result<()> {
        let (old_id, old_label) = share_action(previous);
        let (id, label) = share_action(current);
        if id == ID_STOP && label != old_label {
            self.stop.set_text(label)?;
        }
        if old_id != id {
            // 在「复制访问地址」后替换菜单项，保留点击时的命令 ID。
            let (old, new) = if id == ID_STOP {
                (&self.start, &self.stop)
            } else {
                (&self.stop, &self.start)
            };
            self.menu.insert(new, 4)?;
            if let Err(error) = self.menu.remove(old) {
                let _ = self.menu.remove(new);
                return Err(error);
            }
        }
        Ok(())
    }
}

pub fn start_status_loop(app: &AppHandle) {
    let Some(menu) = handles(app) else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Remote>();
        let mut previous = RemoteSummary::default();
        while !is_exiting() {
            let current = remote::summary(&state).await;
            if current != previous {
                if status_label(&current) != status_label(&previous) {
                    let _ = menu.status.set_text(status_label(&current));
                }
                if current.url.is_some() != previous.url.is_some() {
                    let _ = menu.copy.set_enabled(current.url.is_some());
                }
                if let Err(error) = menu.update_action(&previous, &current) {
                    crate::logging::write("WARN", "tray", &format!("更新共享菜单失败：{error}"));
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    continue;
                }
                previous = current;
            }
            if previous.running {
                let _ =
                    tokio::time::timeout(Duration::from_secs(5), state.changed.notified()).await;
            } else {
                state.changed.notified().await;
            }
        }
    });
}

fn handles(app: &AppHandle) -> Option<TrayHandles> {
    app.state::<TrayState>().handles.lock().ok()?.clone()
}

fn status_label(summary: &RemoteSummary) -> &'static str {
    if summary.starting {
        "正在开启…"
    } else if summary.running && summary.url.is_some() {
        "已共享"
    } else if summary.running {
        "等待网络"
    } else if summary.error.as_deref().is_some_and(|e| !e.is_empty()) {
        "共享失败"
    } else {
        "未共享"
    }
}

fn notify(app: &AppHandle, title: &str, message: &str, tone: &str, section: Option<&str>) {
    let payload = serde_json::json!({
        "title": title,
        "message": message,
        "tone": tone,
        "section": section,
    });
    if let Ok(mut pending) = app.state::<TrayState>().pending.lock() {
        if !pending.contains(&payload) {
            pending.push(payload);
        }
    }
    let _ = app.emit(TRAY_NOTICE_EVENT, ());
}

#[tauri::command]
pub fn take_tray_notices(state: tauri::State<'_, TrayState>) -> Vec<serde_json::Value> {
    state
        .pending
        .lock()
        .map(|mut p| std::mem::take(&mut *p))
        .unwrap_or_default()
}

pub fn warn_autostart(app: &AppHandle, message: &str) {
    notify(app, "Windows 登录时启动", message, "error", Some("general"));
}

fn message_dialog(app: &AppHandle, title: &str, message: &str) {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .message(message.to_string())
        .title(title.to_string())
        .show(|_| {});
}

#[cfg(windows)]
fn clipboard_write(app: &AppHandle, text: &str) -> bool {
    let Some(owner) = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0)
    else {
        return false;
    };
    use windows_sys::Win32::{
        Foundation::GlobalFree,
        System::{
            DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
            Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
        },
    };
    let data: Vec<u16> = text.encode_utf16().chain([0]).collect();
    // Windows takes ownership of the movable allocation only on success.
    unsafe {
        let mem = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2);
        if mem.is_null() {
            return false;
        }
        let ptr = GlobalLock(mem).cast::<u16>();
        if ptr.is_null() {
            GlobalFree(mem);
            return false;
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len());
        GlobalUnlock(mem);
        if OpenClipboard(owner) == 0 {
            GlobalFree(mem);
            return false;
        }
        let ok = EmptyClipboard() != 0 && !SetClipboardData(13, mem).is_null();
        CloseClipboard();
        if !ok {
            GlobalFree(mem);
        }
        ok
    }
}

#[cfg(not(windows))]
fn clipboard_write(_app: &AppHandle, _text: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_only_hides_when_tray_is_ready_and_not_exiting() {
        assert!(should_hide_on_close(true, true, false));
        assert!(
            !should_hide_on_close(false, true, false),
            "未开启关闭到托盘"
        );
        assert!(
            !should_hide_on_close(true, false, false),
            "托盘没创建成功时不能隐藏"
        );
        assert!(!should_hide_on_close(true, true, true), "真正退出时不能拦");
    }

    #[test]
    fn share_action_tracks_start_cancel_wait_and_stop() {
        let mut state = RemoteSummary::default();
        assert_eq!(share_action(&state), (ID_START, "开启共享"));
        state.starting = true;
        assert_eq!(share_action(&state), (ID_STOP, "取消开启"));
        state.starting = false;
        state.running = true;
        assert_eq!(share_action(&state), (ID_STOP, "停止共享"));
        state.url = Some("http://192.168.1.2:18766/".into());
        assert_eq!(share_action(&state), (ID_STOP, "停止共享"));
        state = RemoteSummary {
            error: Some("失败".into()),
            ..Default::default()
        };
        assert_eq!(share_action(&state), (ID_START, "开启共享"));
    }

    #[test]
    fn status_label_keeps_details_out_of_menu() {
        let summary = RemoteSummary {
            starting: false,
            running: true,
            url: Some("http://192.168.1.2:18766/".into()),
            count: 3,
            devices: 1,
            error: None,
        };
        assert_eq!(status_label(&summary), "已共享");
        let mut idle = RemoteSummary::default();
        assert_eq!(status_label(&idle), "未共享");
        idle.error = Some("无法打开共享目录，详细错误不应撑宽菜单".into());
        assert_eq!(status_label(&idle), "共享失败");
        idle.starting = true;
        assert_eq!(status_label(&idle), "正在开启…");
    }

    #[test]
    fn status_label_shows_waiting_when_running_without_address() {
        let summary = RemoteSummary {
            running: true,
            ..Default::default()
        };
        assert_eq!(status_label(&summary), "等待网络");
    }
}

#[cfg(test)]
#[test]
fn subscription_menu_distinguishes_outcomes() {
    use super::subs::{SubBatch, SubResult};
    let batch = SubBatch::new(
        vec![SubResult {
            downloaded: 2,
            ..Default::default()
        }],
        1,
        false,
    );
    assert_eq!(subscription_label(&batch), "检查完成 · 下载 2 件");
    let batch = SubBatch::new(
        vec![SubResult {
            failed: 1,
            ..Default::default()
        }],
        1,
        false,
    );
    assert!(subscription_label(&batch).contains("失败"));
    assert!(subscription_label(&SubBatch::new(vec![], 1, true)).contains("取消"));
}
