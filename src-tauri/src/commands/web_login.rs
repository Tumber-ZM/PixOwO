use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::commands::{online, settings};
use crate::error::{AppError, AppResult};
use crate::net::pixiv;

const LOGIN_URL: &str = "https://app-api.pixiv.net/web/v1/login";
const CALLBACK_DOMAIN: &str = "app-api.pixiv.net";
const CALLBACK_PATH: &str = "/web/v1/users/auth/pixiv/callback";
const LOGIN_WINDOW_LABEL: &str = "pixiv-login";
const MAIN_WINDOW_LABEL: &str = "main";

/// 网页登录结果事件名；payload 是 `WebLoginResult`，与前端 `EVENT.webLoginResult` 对应。
pub const WEB_LOGIN_EVENT: &str = "web-login-result";

/// 等网页会话落地的上限：回调页真正加载后 cookie 才会随响应下发。
const SESSION_WAIT: Duration = Duration::from_secs(3);
const SESSION_POLL: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct WebLoginState {
    pending: Mutex<Option<PendingLogin>>,
}

struct PendingLogin {
    code_verifier: String,
    /// 登录前已有的 PHPSESSID，用于识别并排除旧值。
    previous_session: Option<String>,
}

impl WebLoginState {
    fn set(&self, pending: PendingLogin) {
        if let Ok(mut guard) = self.pending.lock() {
            *guard = Some(pending);
        }
    }

    fn take(&self) -> Option<PendingLogin> {
        self.pending.lock().ok()?.take()
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct WebLoginResult {
    pub ok: bool,
    pub message: String,
    pub has_web_session: bool,
}

/// 打开 Pixiv 的 App PKCE 登录窗口。
///
/// 用户登录成功后，窗口会跳到 `/web/v1/users/auth/pixiv/callback?code=...`。
/// 这里用 `on_navigation` 在导航发起阶段捕获回调（外部页面加载事件不可靠），
/// 命中后异步用 code + code_verifier 换票并保存凭据；回调导航仍然放行，
/// 让回调页真正加载一次——回调响应里的 Set-Cookie 只有真正发出请求后才会生效。
#[tauri::command]
pub async fn web_login_start(
    app: AppHandle,
    state: tauri::State<'_, WebLoginState>,
) -> AppResult<()> {
    if let Some(window) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }

    let (code_verifier, code_challenge) = pkce_pair()?;
    // 先记下登录前的会话，换票后据此排除「旧的 PHPSESSID」。
    let previous_session = read_current_session(&app).await;
    state.set(PendingLogin {
        code_verifier,
        previous_session,
    });

    let login_url = format!(
        "{LOGIN_URL}?code_challenge={code_challenge}&code_challenge_method=S256&client=pixiv-android"
    );
    let url: Url = login_url
        .parse()
        .map_err(|error| AppError::internal(format!("登录地址无效：{error}")))?;

    let app_for_nav = app.clone();
    let window = WebviewWindowBuilder::new(
        &app,
        LOGIN_WINDOW_LABEL,
        WebviewUrl::External(url),
    )
    .title("登录 Pixiv")
    .inner_size(520.0, 760.0)
    .center()
    .on_navigation(move |url| {
        // 在导航阶段捕获回调，比 on_page_load 可靠：外部页面可能不触发页面加载事件。
        // 命中回调时提取 code、消费 PendingLogin 并异步换票。
        handle_callback(&app_for_nav, url);
        // 始终放行（含回调页）：回调响应里的 Set-Cookie 只有在真正发出请求后才会生效。
        true
    })
    .build()
    .map_err(|error| AppError::internal(format!("打开 Pixiv 登录窗口失败：{error}")))?;

    // 用户直接关掉登录窗口时也要给前端一个结果，避免一直显示「登录中」。
    let app_for_close = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if app_for_close.state::<WebLoginState>().take().is_some() {
                let _ = app_for_close.emit(
                    WEB_LOGIN_EVENT,
                    WebLoginResult {
                        ok: false,
                        message: "登录窗口已关闭，未完成登录".to_string(),
                        has_web_session: false,
                    },
                );
            }
        }
    });

    Ok(())
}

/// 处理导航目标：只认 Pixiv 的 HTTPS 回调，其余 URL 放行。
fn handle_callback(app: &AppHandle, url: &Url) {
    if !is_callback_url(url) {
        return;
    }

    let Some(code) = callback_code(url) else {
        // 缺 code 也要给前端一个结果，否则会一直停在「登录中」。
        let _ = app.emit(
            WEB_LOGIN_EVENT,
            WebLoginResult {
                ok: false,
                message: "Pixiv 回调缺少 code，请重新登录".to_string(),
                has_web_session: false,
            },
        );
        close_login_window(app);
        return;
    };

    // 重定向或页面生命周期可能让同一回调多次触发，只有第一次能拿到 pending。
    let Some(pending) = app.state::<WebLoginState>().take() else {
        return;
    };

    let app_for_task = app.clone();
    tauri::async_runtime::spawn(async move {
        finish_login(app_for_task, code, pending).await;
    });
}

/// 回调必须是 Pixiv 自己的 HTTPS 地址：精确比域名，避免
/// `app-api.pixiv.net.evil.com` 这类后缀伪装。
fn is_callback_url(url: &Url) -> bool {
    url.scheme() == "https" && url.domain() == Some(CALLBACK_DOMAIN) && url.path() == CALLBACK_PATH
}

/// 取出非空的 `code`，没有就返回 None。
fn callback_code(url: &Url) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == "code")
        .map(|(_, value)| value.into_owned())
        .filter(|value| !value.is_empty())
}

async fn finish_login(app: AppHandle, code: String, pending: PendingLogin) {
    let tokens = match pixiv::PixivClient::exchange_auth_code(&code, &pending.code_verifier).await {
        Ok(tokens) => tokens,
        Err(error) => {
            let _ = app.emit(
                WEB_LOGIN_EVENT,
                WebLoginResult {
                    ok: false,
                    message: error.message,
                    has_web_session: false,
                },
            );
            close_login_window(&app);
            return;
        }
    };

    // 回调导航已在 on_navigation 中放行，回调页会真实加载，cookie 可能还要一点时间落盘：
    // 轮询到「新值」为止，最多 SESSION_WAIT，拿不到才认为没有会话。
    let web_session = match app.get_webview_window(LOGIN_WINDOW_LABEL) {
        Some(window) => wait_for_web_session(&window, pending.previous_session.as_deref()).await,
        None => None,
    };

    if let Err(error) = settings::save_web_login(
        &tokens.refresh_token,
        web_session.as_deref(),
        tokens.user_id,
        tokens.name.as_deref(),
    ) {
        let _ = app.emit(
            WEB_LOGIN_EVENT,
            WebLoginResult {
                ok: false,
                message: format!("登录成功，但保存凭据失败：{}", error.message),
                has_web_session: web_session.is_some(),
            },
        );
        close_login_window(&app);
        return;
    }

    // 旧客户端还拿着旧 token，下一次在线请求前重建。
    if let Some(client) = app.try_state::<online::OnlineClient>() {
        online::reset_client(&client);
    }

    let name = tokens
        .name
        .as_deref()
        .filter(|name| !name.is_empty())
        .map(|name| format!("（{name}）"))
        .unwrap_or_default();
    let id = tokens
        .user_id
        .map(|id| format!(" ID {id}"))
        .unwrap_or_default();
    let message = if web_session.is_some() {
        format!("Pixiv 登录成功{name}{id}，已保存 Token 和网页会话")
    } else {
        format!(
            "Pixiv 登录成功{name}{id}，已保存 Token；未捕获到新的 PHPSESSID，已清空旧网页会话（R18 发现可能不可用）"
        )
    };
    let _ = app.emit(
        WEB_LOGIN_EVENT,
        WebLoginResult {
            ok: true,
            message,
            has_web_session: web_session.is_some(),
        },
    );
    close_login_window(&app);
}

fn close_login_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
        let _ = window.close();
    }
}

/// 读当前浏览器里已有的 PHPSESSID（登录前快照），用于排除旧值。
async fn read_current_session(app: &AppHandle) -> Option<String> {
    let window = app.get_webview_window(MAIN_WINDOW_LABEL)?;
    tauri::async_runtime::spawn_blocking(move || capture_web_sessions(&window))
        .await
        .ok()
        .flatten()
        .and_then(|sessions| sessions.into_iter().next())
}

/// 轮询等待一个新的 PHPSESSID，最多 `SESSION_WAIT`。
async fn wait_for_web_session(window: &WebviewWindow, previous: Option<&str>) -> Option<String> {
    let deadline = Instant::now() + SESSION_WAIT;
    loop {
        let window = window.clone();
        let sessions = tauri::async_runtime::spawn_blocking(move || capture_web_sessions(&window))
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        if let Some(session) = sessions
            .into_iter()
            .find(|session| Some(session.as_str()) != previous)
        {
            return Some(session);
        }
        if Instant::now() >= deadline {
            return None;
        }
        tokio::time::sleep(SESSION_POLL).await;
    }
}

/// 收集所有 PHPSESSID：先放真正会被 www.pixiv.net 带上的 cookie，
/// 再补上整个 cookie store，调用方负责挑「不是旧值」的那个。
fn capture_web_sessions(window: &WebviewWindow) -> Option<Vec<String>> {
    let mut sessions = Vec::new();
    if let Ok(url) = Url::parse("https://www.pixiv.net/") {
        if let Ok(cookies) = window.cookies_for_url(url) {
            for cookie in cookies {
                if cookie.name() == "PHPSESSID" {
                    sessions.push(cookie.value().to_string());
                }
            }
        }
    }
    if let Ok(cookies) = window.cookies() {
        for cookie in cookies {
            if cookie.name() == "PHPSESSID" {
                sessions.push(cookie.value().to_string());
            }
        }
    }
    if sessions.is_empty() {
        None
    } else {
        Some(sessions)
    }
}

fn pkce_pair() -> AppResult<(String, String)> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|error| AppError::internal(format!("生成 PKCE 随机数失败：{error}")))?;
    let verifier = base64_url(&bytes);
    let challenge = base64_url(&Sha256::digest(verifier.as_bytes()));
    Ok((verifier, challenge))
}

/// 标准 base64url（RFC 4648，无 padding），用于 PKCE verifier/challenge。
fn base64_url(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity((bytes.len() * 4 + 2) / 3);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        out.push(TABLE[((b0 >> 2) & 0x3F) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0F) << 2) | (b2 >> 6)) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3F) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_url_matches_known_vectors() {
        assert_eq!(base64_url(b""), "");
        assert_eq!(base64_url(b"f"), "Zg");
        assert_eq!(base64_url(b"fo"), "Zm8");
        assert_eq!(base64_url(b"foo"), "Zm9v");
        assert_eq!(base64_url(&[0xFF, 0x00, 0xFE]), "_wD-");
    }

    #[test]
    fn callback_requires_https_exact_domain_and_path() {
        let good =
            Url::parse("https://app-api.pixiv.net/web/v1/users/auth/pixiv/callback?code=x").unwrap();
        assert!(is_callback_url(&good));

        // 非 https
        let insecure =
            Url::parse("http://app-api.pixiv.net/web/v1/users/auth/pixiv/callback?code=x").unwrap();
        assert!(!is_callback_url(&insecure));

        // 后缀伪装域名不能通过
        let lookalike =
            Url::parse("https://app-api.pixiv.net.evil.com/web/v1/users/auth/pixiv/callback?code=x")
                .unwrap();
        assert!(!is_callback_url(&lookalike));

        // 路径不一致
        let other = Url::parse("https://app-api.pixiv.net/web/v1/login").unwrap();
        assert!(!is_callback_url(&other));
    }

    #[test]
    fn callback_requires_non_empty_code() {
        let with_code =
            Url::parse("https://app-api.pixiv.net/web/v1/users/auth/pixiv/callback?code=abc")
                .unwrap();
        assert_eq!(callback_code(&with_code).as_deref(), Some("abc"));

        let empty =
            Url::parse("https://app-api.pixiv.net/web/v1/users/auth/pixiv/callback?code=").unwrap();
        assert!(callback_code(&empty).is_none());

        let missing =
            Url::parse("https://app-api.pixiv.net/web/v1/users/auth/pixiv/callback?state=x").unwrap();
        assert!(callback_code(&missing).is_none());
    }
}