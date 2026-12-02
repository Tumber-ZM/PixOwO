use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::commands::browse;
use crate::error::{AppError, AppResult};
use crate::models::{SettingsInput, SettingsView};
use crate::platform::paths;

const DEFAULT_SYNC_DELAY_MS: u32 = 200;
/// 图片同时下载数默认值：保守起步，设置面板可调（1–8）。
const DEFAULT_IMAGE_CONCURRENCY: u32 = 2;
const DEFAULT_THUMBNAIL_SIZE: u32 = 400;
/// 在线浏览图片并发默认值。
///
/// 测过：窄带代理下 8 路比 2 路更慢（多出来的 TLS 握手吃掉带宽），
/// 4 路是「宽带够快、窄带不排队」的折中值。
const DEFAULT_ONLINE_CONCURRENCY: u32 = 4;
/// 在线浏览的 API 请求间隔。比同步的 200ms 保守：
/// 在线面会连续拉列表 + 详情，太密容易被 Pixiv 判成异常客户端。
const DEFAULT_ONLINE_API_DELAY_MS: u32 = 600;
/// 在线列表缩略图默认中图（540px）：省流量，也不至于糊。
const DEFAULT_ONLINE_PREVIEW_QUALITY: &str = "medium";
/// 在线查看器默认大图（1200px）。原图动辄十几 MB，要用户自己开。
const DEFAULT_ONLINE_DETAIL_QUALITY: &str = "large";

fn normalize_preview_quality(value: Option<&str>) -> String {
    match value {
        Some("large") => "large",
        Some("original") => "original",
        _ => DEFAULT_ONLINE_PREVIEW_QUALITY,
    }
    .to_string()
}

fn normalize_detail_quality(value: Option<&str>) -> String {
    match value {
        Some("original") => "original",
        _ => DEFAULT_ONLINE_DETAIL_QUALITY,
    }
    .to_string()
}
pub const SETTINGS_FILE_NAME: &str = "settings.json";

/// `data_dir/settings.json` 的落盘结构。
///
/// 旧项目把这些塞在 `.env`（`IMAGE_SOURCE_DIR` 等）；新项目统一用 JSON，
/// 免得再绕一层环境变量解析。字段全是 Option，缺省即「没配过」。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct SettingsFile {
    image_source_dir: Option<String>,
    refresh_token: Option<String>,
    /// Pixiv 网页会话 cookie（PHPSESSID）。只给网页 ajax（discovery）用
    web_session: Option<String>,
    mode: Option<String>,
    proxy: Option<String>,
    sync_delay_ms: Option<u32>,
    image_concurrency: Option<u32>,
    image_mirror: Option<String>,
    online_image_quality: Option<String>,
    online_preview_quality: Option<String>,
    online_detail_quality: Option<String>,
    online_concurrency: Option<u32>,
    online_api_delay_ms: Option<u32>,
    theme: Option<String>,
    safe_mode: Option<bool>,
    thumbnail_size: Option<u32>,
    check_update_on_start: Option<bool>,
    skipped_version: Option<String>,
    #[serde(default)]
    online_auto_download_on_bookmark: Option<bool>,
}

fn settings_path() -> AppResult<PathBuf> {
    Ok(paths::data_dir()?.join(SETTINGS_FILE_NAME))
}

fn read_file() -> AppResult<SettingsFile> {
    let path = settings_path()?;
    if !path.is_file() {
        return Ok(SettingsFile::default());
    }
    let raw = std::fs::read_to_string(&path)?;
    match serde_json::from_str::<SettingsFile>(&raw) {
        Ok(file) => Ok(file),
        // 解析失败绝不能退回默认值：调用方随后 write_file 会把整份配置覆盖掉。
        // 先把坏文件备份一份，再明确报错，让用户能修回来。
        Err(error) => {
            let backup = backup_broken_settings(&path)?;
            Err(AppError::internal(format!(
                "设置文件 {} 解析失败（原文件已备份到 {}）：{error}",
                path.display(),
                backup.display()
            )))
        }
    }
}

/// 把无法解析的 settings.json 复制成带时间戳的备份，返回备份路径。
fn backup_broken_settings(path: &PathBuf) -> AppResult<PathBuf> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let backup = path.with_extension(format!("broken-{stamp}.json"));
    std::fs::copy(path, &backup)?;
    Ok(backup)
}

fn write_file(file: &SettingsFile) -> AppResult<()> {
    let path = settings_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let raw = serde_json::to_string_pretty(file)
        .map_err(|error| AppError::internal(format!("设置序列化失败：{error}")))?;
    // 先写 .tmp 再改名，写到一半崩溃也不会留下坏 JSON
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, raw)?;
    std::fs::rename(&temp, &path)?;
    Ok(())
}

/// settings.json 的读改写串行化。
///
/// 自动 token 轮换、设置页保存、网页登录写回都会 read-modify-write，
/// 不加锁时后写的会盖掉先写的结果。
static SETTINGS_IO: Mutex<()> = Mutex::new(());

fn lock_settings_io() -> std::sync::MutexGuard<'static, ()> {
    SETTINGS_IO
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

fn to_view(file: &SettingsFile) -> SettingsView {
    SettingsView {
        has_token: file
            .refresh_token
            .as_deref()
            .map_or(false, |token| !token.trim().is_empty()),
        image_source_dir: file.image_source_dir.clone(),
        mode: file.mode.clone().unwrap_or_else(|| "direct".to_string()),
        proxy: file.proxy.clone(),
        sync_delay_ms: file.sync_delay_ms.unwrap_or(DEFAULT_SYNC_DELAY_MS),
        image_concurrency: file
            .image_concurrency
            .unwrap_or(DEFAULT_IMAGE_CONCURRENCY)
            .clamp(1, 8),
        image_mirror: file.image_mirror.clone(),
        thumbnail_size: file.thumbnail_size.unwrap_or(DEFAULT_THUMBNAIL_SIZE),
        online_image_quality: match file.online_image_quality.as_deref() {
            Some("large") => "large".to_string(),
            _ => "medium".to_string(),
        },
        has_web_session: file
            .web_session
            .as_deref()
            .map_or(false, |value| !value.trim().is_empty()),
        // 老配置只有一档 online_image_quality：把它当列表画质，详情仍用默认大图
        online_preview_quality: normalize_preview_quality(
            file.online_preview_quality
                .as_deref()
                .or(file.online_image_quality.as_deref()),
        ),
        online_detail_quality: normalize_detail_quality(file.online_detail_quality.as_deref()),
        online_concurrency: file
            .online_concurrency
            .unwrap_or(DEFAULT_ONLINE_CONCURRENCY)
            .clamp(1, 8),
        online_api_delay_ms: file
            .online_api_delay_ms
            .unwrap_or(DEFAULT_ONLINE_API_DELAY_MS)
            .clamp(200, 2000),
        safe_mode: file.safe_mode.unwrap_or(false),
        theme: file.theme.clone().unwrap_or_else(|| "system".to_string()),
        check_update_on_start: file.check_update_on_start.unwrap_or(true),
        skipped_version: file.skipped_version.clone(),
        online_auto_download_on_bookmark: file.online_auto_download_on_bookmark.unwrap_or(false),
    }
}

/// 扫描与「收藏订阅」下载共用的图片目录。没配置时返回 None。
pub fn image_source_dir() -> AppResult<Option<String>> {
    Ok(non_empty(read_file()?.image_source_dir))
}

/// 供其它模块读取当前配置（网络客户端等）。
pub fn view() -> AppResult<SettingsView> {
    Ok(to_view(&read_file()?))
}

/// 原始 refresh token，只给网络客户端用，不通过 IPC 暴露。
pub fn refresh_token() -> AppResult<Option<String>> {
    Ok(non_empty(read_file()?.refresh_token))
}

/// Pixiv 网页会话 cookie（PHPSESSID）。网页 ajax（discovery）只认这个，不认 App token。
pub fn web_session() -> AppResult<Option<String>> {
    Ok(non_empty(read_file()?.web_session))
}

/// 换票后 Pixiv 会下发新的 refresh token，用它替换旧值。
///
/// 只在文件里的值仍等于 `expected` 时才写：用户刚在设置里粘贴了新 token
/// 的情况下，不能让一个还持有旧 token 的客户端把新值覆盖掉。
/// 返回是否真的写入（false = 已被别的流程改过，丢弃本次结果）。
pub fn replace_refresh_token(expected: &str, new_token: &str) -> AppResult<bool> {
    let _guard = lock_settings_io();
    let mut file = read_file()?;
    let current = file.refresh_token.as_deref().map(str::trim);
    if current != Some(expected.trim()) {
        return Ok(false);
    }
    file.refresh_token = non_empty(Some(new_token.to_string()));
    write_file(&file)?;
    Ok(true)
}

/// 网页登录成功后一次性写回 refresh token 与网页会话。
/// `web_session` 为 None 表示这次没捕获到新会话：清空旧值，避免新旧账号混用。
pub fn save_web_login(refresh_token: &str, web_session: Option<&str>) -> AppResult<()> {
    let _guard = lock_settings_io();
    let mut file = read_file()?;
    file.refresh_token = non_empty(Some(refresh_token.to_string()));
    // 会话以本次登录结果为准。换账号时如果沿用旧 PHPSESSID，会出现
    // 「refresh token 属新账号、网页会话属旧账号」的半新半旧状态。
    file.web_session = non_empty(web_session.map(str::to_string));
    write_file(&file)
}

#[tauri::command]
pub fn get_settings() -> AppResult<SettingsView> {
    view()
}

/// 把一次设置提交应用到 settings.json：读、改、写在同一把锁里完成，
/// 避免和换票轮换 / 网页登录写回互相覆盖。
fn apply_settings_input(input: SettingsInput) -> AppResult<(SettingsFile, bool)> {
    let _guard = lock_settings_io();
    let mut file = read_file()?;
    // 只有这次真的提交了新 token 才触发「自动订阅自己」：
    // 改图片目录、主题等设置时不该反复请求 Pixiv。
    let token_saved = input.refresh_token.is_some();

    if let Some(value) = input.image_source_dir {
        file.image_source_dir = non_empty(Some(value));
    }
    if let Some(value) = input.refresh_token {
        file.refresh_token = non_empty(Some(value));
    }
    if let Some(value) = input.web_session {
        file.web_session = non_empty(Some(value));
    }
    if let Some(value) = input.mode {
        file.mode = non_empty(Some(value));
    }
    if let Some(value) = input.proxy {
        file.proxy = non_empty(Some(value));
    }
    if let Some(value) = input.sync_delay_ms {
        file.sync_delay_ms = Some(value);
    }
    if let Some(value) = input.image_concurrency {
        file.image_concurrency = Some(value.clamp(1, 8));
    }
    if let Some(value) = input.image_mirror {
        file.image_mirror = non_empty(Some(value));
    }
    if let Some(value) = input.online_image_quality {
        file.online_image_quality = match value.as_str() {
            "large" => Some("large".to_string()),
            "medium" => Some("medium".to_string()),
            _ => file.online_image_quality,
        };
    }
    if let Some(value) = input.online_preview_quality {
        file.online_preview_quality = Some(normalize_preview_quality(Some(value.as_str())));
    }
    if let Some(value) = input.online_detail_quality {
        file.online_detail_quality = Some(normalize_detail_quality(Some(value.as_str())));
    }
    if let Some(value) = input.online_concurrency {
        file.online_concurrency = Some(value.clamp(1, 8));
    }
    if let Some(value) = input.online_api_delay_ms {
        file.online_api_delay_ms = Some(value.clamp(200, 2000));
    }
    if let Some(value) = input.safe_mode {
        file.safe_mode = Some(value);
    }
    if let Some(value) = input.theme {
        file.theme = non_empty(Some(value));
    }
    if let Some(value) = input.check_update_on_start {
        file.check_update_on_start = Some(value);
    }
    if let Some(value) = input.skipped_version {
        file.skipped_version = non_empty(Some(value));
    }
    if let Some(value) = input.online_auto_download_on_bookmark {
        file.online_auto_download_on_bookmark = Some(value);
    }

    write_file(&file)?;
    Ok((file, token_saved))
}

#[tauri::command]
pub async fn save_settings(app: tauri::AppHandle, input: SettingsInput) -> AppResult<SettingsView> {
    use tauri::Manager;

    let (file, token_saved) = apply_settings_input(input)?;

    // 图片目录刚改过时，立刻把它加进 asset 协议白名单，
    // 否则新目录里的原图会显示为空白（缩略图在 data_dir，本来就放行）
    if let Some(dir) = file.image_source_dir.as_deref() {
        let _ = app.asset_protocol_scope().allow_directory(dir, true);
    }

    // token 保存成功后，把当前账号加进「收藏订阅」（私密收藏）。
    // 识别失败（token 无效 / 网络不通）静默跳过，不能让设置保存失败。
    if token_saved {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(8),
            browse::ensure_self_subscription(),
        )
        .await;
    }

    Ok(to_view(&file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_falls_back_to_defaults() {
        let view = to_view(&SettingsFile::default());
        assert!(!view.has_token);
        assert!(view.image_source_dir.is_none());
        assert_eq!(view.mode, "direct");
        assert_eq!(view.sync_delay_ms, DEFAULT_SYNC_DELAY_MS);
        assert_eq!(view.image_concurrency, DEFAULT_IMAGE_CONCURRENCY);
        assert_eq!(view.thumbnail_size, DEFAULT_THUMBNAIL_SIZE);
        assert_eq!(view.theme, "system");
        assert!(view.check_update_on_start, "更新检查默认开启");
        assert!(!view.online_auto_download_on_bookmark);
        assert!(view.skipped_version.is_none());
    }

    #[test]
    fn blank_paths_are_dropped() {
        assert_eq!(non_empty(Some("   ".to_string())), None);
        assert_eq!(
            non_empty(Some(" D:\\Pics ".to_string())),
            Some("D:\\Pics".to_string())
        );
    }

    #[test]
    fn token_only_counts_when_not_blank() {
        let mut file = SettingsFile::default();
        file.refresh_token = Some("   ".to_string());
        assert!(!to_view(&file).has_token);
        file.refresh_token = Some("abc".to_string());
        assert!(to_view(&file).has_token);
    }
}