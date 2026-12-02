# 运行日志功能 · 施工规格

> 每次启动生成一个日志文件：`data/logs/pixowo-YYYYMMDD-HHMMSS.log`，保留最近 20 个。
> 记录启动信息、所有后端错误、前端未捕获错误、关键操作。

## A. 依赖
`src-tauri/Cargo.toml` 的 `[dependencies]` 增加：
```toml
chrono = { version = "0.4", default-features = false, features = ["clock", "std"] }
```

## B. 新增 `src-tauri/src/logging.rs`

```rust
//! 运行日志：每次启动在 data/logs 下新建一个文件，保留最近 N 个。
//! 只记录诊断信息，绝不写入 token、密码等敏感字段。

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

static LOG: OnceLock<Mutex<File>> = OnceLock::new();
static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();

const KEEP_FILES: usize = 20;

/// 初始化日志文件。失败时静默降级为仅 stderr，不影响应用启动。
pub fn init() -> Option<PathBuf> {
    let dir = crate::platform::paths::data_dir().ok()?.join("logs");
    std::fs::create_dir_all(&dir).ok()?;
    prune_old(&dir, KEEP_FILES);

    let name = format!("pixowo-{}.log", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    let path = dir.join(name);
    let file = OpenOptions::new().create(true).append(true).open(&path).ok()?;
    let _ = LOG_PATH.set(path.clone());
    let _ = LOG.set(Mutex::new(file));

    write(
        "INFO",
        "app",
        &format!(
            "启动 v{} | data={} | debug={}",
            env!("CARGO_PKG_VERSION"),
            dir.display(),
            cfg!(debug_assertions)
        ),
    );
    Some(path)
}

/// 写一行日志：文件 + stderr。未初始化时只写 stderr。
pub fn write(level: &str, tag: &str, message: &str) {
    let line = format!(
        "[{}] [{}] [{}] {}\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"),
        level,
        tag,
        message
    );
    if let Some(lock) = LOG.get() {
        if let Ok(mut file) = lock.lock() {
            let _ = file.write_all(line.as_bytes());
            let _ = file.flush();
        }
    }
    eprint!("{line}");
}

pub fn path() -> Option<PathBuf> {
    LOG_PATH.get().cloned()
}

/// 只保留按文件名排序最新的 keep 个 .log
fn prune_old(dir: &Path, keep: usize) {
    let Ok(read) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<PathBuf> = read
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("log"))
        .collect();
    files.sort();
    if files.len() > keep {
        for path in &files[..files.len() - keep] {
            let _ = std::fs::remove_file(path);
        }
    }
}
```

## C. 接入点

### C1. `src-tauri/src/lib.rs`
- `pub mod logging;`（与其它 mod 同区）。
- `run()` 开头、`data_dir` 可用之后调用 `logging::init();`（在设置 WEBVIEW2 的 `if let Ok(data)` 块内或紧随其后均可）。
- 注册命令 `commands::log::log_frontend`、`commands::log::log_directory`。

### C2. `src-tauri/src/error.rs`
`AppError::new` 内增加日志（**只加在 `new` 里，其它构造都走 new**）：
```rust
pub fn new(code: &str, message: impl Into<String>) -> Self {
    let message = message.into();
    crate::logging::write("ERROR", "app_error", &format!("[{code}] {message}"));
    Self {
        code: code.to_string(),
        message,
    }
}
```
注意：`logging::write` 不构造 AppError，不会递归。

### C3. 新增 `src-tauri/src/commands/log.rs`
```rust
use std::path::PathBuf;

use crate::logging;

/// 前端把未捕获错误或关键事件写入同一份运行日志。
#[tauri::command]
pub fn log_frontend(level: String, message: String) {
    let level = match level.as_str() {
        "error" => "ERROR",
        "warn" => "WARN",
        _ => "INFO",
    };
    logging::write(level, "frontend", &message);
}

/// 日志目录；尚未创建时返回 None。
#[tauri::command]
pub fn log_directory() -> Option<String> {
    logging::path()
        .and_then(|path| path.parent().map(PathBuf::from))
        .map(|dir| dir.to_string_lossy().to_string())
}
```
在 `src-tauri/src/commands/mod.rs` 加 `pub mod log;`（按现有模块声明方式）。

### C4. 关键操作打点（`src-tauri/src/net/pixiv.rs`）
- `add_comment` 成功 `return Ok(())` 前：
  `crate::logging::write("INFO", "comment", &format!("发布评论成功 illust={illust_id} parent={parent_comment_id:?}"));`
- `delete_comment` 成功前：
  `crate::logging::write("INFO", "comment", &format!("删除评论成功 comment={comment_id}"));`
- `read_api_json` 中 404 分支（1793 行附近）记录目标：
  `crate::logging::write("WARN", "online", &format!("HTTP 404: {}", response.url()));`
  （该函数已有 response，可直接取 url）

### C5. 前端
`src/lib/ipc.ts` CMD 增加：
```ts
logFrontend: "log_frontend",
logDirectory: "log_directory",
```

`src/main.tsx` 增加全局捕获：
```tsx
import { call } from "./lib/ipc";

function report(level: string, message: string) {
  void call("log_frontend", { level, message }).catch(() => undefined);
}

window.addEventListener("error", (event) => {
  report("error", `${event.message} @ ${event.filename}:${event.lineno}`);
});
window.addEventListener("unhandledrejection", (event) => {
  report("error", `unhandled rejection: ${String(event.reason)}`);
});
```
（`call` 的写法与现有 `CMD` 用法保持一致；若直接传命令名不合法，则用 `CMD.logFrontend`。）

### C6. 设置页「关于」加「打开日志目录」
`src/components/settings/sections/AboutSection.tsx`：
- 增加一个 `Field label="运行日志" description="每次启动在 data/logs 下生成一个日志文件，保留最近 20 个"`；
- 右侧 `Button`「打开日志目录」：`call<string | null>(CMD.logDirectory)` 取路径，非空则 `call(CMD.openInFolder, { path })`；为空时 `pushToast({ title: "还没有日志文件", tone: "info" })`。

## D. 验收
1. `cd src-tauri && cargo check` 通过；`cargo test --lib` 通过；`pnpm build` 通过。
2. 启动一次应用后 `data/logs/` 下出现 `pixowo-*.log`，首行含「启动 v… data=… debug=…」。
3. 触发一个后端错误（例如评论 404），日志文件出现 `[ERROR] [app_error]` 行；前端异常出现 `[ERROR] [frontend]` 行。
4. 连续启动 21 次以上，日志文件数量不超过 20（旧文件被清理）。
5. 日志中不含 token / 密码字段（人工检查 `settings.json` 相关值不出现）。
6. 设置页关于页出现「打开日志目录」按钮且可用。

## E. 非目标
- 不做日志级别配置界面；
- 不做日志上传/分享；
- 不改现有 `eprintln!` 调试输出（保留）。
