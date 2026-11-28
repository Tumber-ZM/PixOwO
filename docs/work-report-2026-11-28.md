# PixOwO 工作报告（2026-11-28）

> 本报告记录本轮在线模式修复、图片加载修复与 Web 登录接入。
> 当前代码是未提交状态，基于 `f03ee27 Initial commit: PixOwO v1.0.0` 之上的工作区改动。

---

## 1. 本轮完成内容

### 1.1 在线模式功能修复

- **关注列表字段错误**
  - `src-tauri/src/net/pixiv.rs`：`/v1/user/following` 实际返回 `user_previews`，原代码读 `users`，导致「关注」页永远为空。
  - 已改为优先读 `user_previews`，兼容 `users`；并新增解析测试 `parses_following_user_previews`。

- **作者页关注数**
  - `pixiv.rs`：`profile.total_follows` 改为实际字段 `profile.total_follow_users`。

- **取消收藏接口**
  - `pixiv.rs`：新增 `/v2/illust/bookmark/add` 与删除 `/v1/illust/bookmark/delete` 分开处理；原代码统一拼 v2，取消收藏会 404。
  - 收藏状态变化后清理详情与收藏列表缓存。
  - 写操作增加 429 冷却检查和 `note_blocked(60)`。

- **取消关注参数**
  - `pixiv.rs`：`follow/delete` 不再传 `restrict`；非 2xx 响应会带出服务端 `error.message`。

- **推荐接口参数**
  - `src-tauri/src/commands/online.rs`：`illust_type=illust` 改为 `content_type=illust`。

- **搜索收藏数筛选**
  - `online.rs`：同时发送 `bookmark_num_min` 和旧版 `bookmark_num` 枚举，兼容不同 App API 版本。
  - `OnlineTopbar.tsx`：移除 `10000+` 档，保留 `100 / 1000 / 5000`。

- **收藏状态跨列表同步**
  - `stores/ui.ts` 新增 `onlineBookmarks` 覆盖层；`OnlineFeed`、`OnlineViewer`、`OnlineCard` 统一读取，避免在查看器收藏后重开仍显示旧状态。

- **作者页错误提示**
  - `OnlineAuthorView.tsx` 不再吞掉 `online_user_detail` 错误，显示错误文案。
  - `OnlineViewer.tsx` 作者信息优先使用详情接口的 `author_id/author_name`，兼容 discovery 列表缺 `user` 字段。

### 1.2 启动认证与图片加载

- **启动 OAuth 失败**
  - `pixiv.rs`：`access_token` 增加单飞锁 `token_refresh`，避免多个在线请求并发换票互相吊销 refresh token。
  - OAuth 请求最多 4 次瞬时错误退避重试（`MAX_AUTH_ATTEMPTS`）。
  - `OnlineFeed.tsx`：首屏失败 3 秒后自动重试一次，并调用 `online_reset_client` 重新读取网络/代理配置；手动重试也会重建客户端。

- **缩略图破图/加载失败**
  - `commands/online.rs`：`online_image` 增加图片文件头校验（JPEG/PNG/GIF/BMP/WebP），拒绝把 HTML 错误页写入缓存；缓存命中时也校验旧文件。
  - `onlineImage.ts`：新增 `handleImageError`，浏览器解码失败时清前端缓存并显示可重试状态。
  - `OnlineCard`、`OnlineViewer`、`OnlineAuthorView`、`Downloads` 的 `<img>` 接入失败处理，避免原生破图图标。
  - `ViewerImage` 增加错误/重试按钮。

### 1.3 Web 登录（新功能）

- **能力**
  - 设置 → 网络 / 在线新增「网页登录 Pixiv」按钮。
  - 独立 WebView 登录窗口打开 Pixiv App PKCE 登录页。
  - 登录成功后：
    - 拦截回调 `code`；
    - 用 `code + code_verifier` 换 `refresh_token`；
    - 从 WebView2 Cookie 读取 `PHPSESSID`；
    - 写入 `settings.json` 的 `refresh_token` / `web_session`；
    - 重置在线客户端。
- **实现文件**
  - `src-tauri/src/commands/web_login.rs`：登录窗口、PKCE、回调、Cookie、事件。
  - `src-tauri/src/net/pixiv.rs`：`exchange_auth_code`。
  - `src-tauri/src/commands/settings.rs`：`save_web_login`。
  - `src/components/settings/SettingsPanel.tsx`：登录按钮、`web-login-result` 事件处理。
  - `src/types/ipc.ts` / `src/lib/ipc.ts`：`WebLoginResult`、`web_login_start`。
  - `Cargo.toml`：新增 `getrandom`。
- **手动 PHPSESSID 输入已删除**
  - 设置 → 在线不再提供 PHPSESSID 粘贴框，只显示「已获取/尚未获取网页会话」和登录按钮。
  - 后端仍保留 `web_session` 字段，仅由网页登录写入。

- **成员审查后的补强**
  - `settings.rs`：`settings.json` 解析失败先备份为 `settings.broken-<时间戳>.json`，再报错，不再用默认配置静默覆盖。
  - `save_web_login` 在未捕获新会话时清空旧 `web_session`。
  - 设置保存、token 轮换、网页登录写回增加进程内 Mutex 串行化。
  - `web_login.rs` 回调改用 `on_page_load`，严格校验 https/`app-api.pixiv.net`/回调路径/非空 code；Cookie 读取改为约 3 秒轮询并排除旧值。

### 1.4 账号诊断

- 「我的主页」识别失败时显示「账号识别失败」和重试按钮。
- 设置 → 在线新增「检查账号 / 私密收藏」入口，可显示 `auth_shape` 等换票诊断信息。

### 1.5 文档清理

- 删除 `docs/internal/` 下全部过时档案：
  - 旧交接 `HANDOVER.md`
  - `IMPLEMENTATION.md`
  - `OPTIMIZATION.md`
  - `WEBVIEW2-CRASH.md`
  - `tauri-rewrite-spec/` 全部重写方案文档
- 保留 `docs/screenshots/`（README 使用）。
- 新增本报告与新的 `docs/handover.md`。
- 修正 README 中「两套界面保留位置与滚动」的过时描述，改为「切换视图会重新请求并回到顶部」。

---

## 2. 当前验证状态

- `cargo test --manifest-path src-tauri/Cargo.toml`：**80 passed，0 failed，1 ignored**
- `pnpm build`：**通过（exit 0）**
- 前端类型检查 `tsc` 通过。

---

## 3. 仍未真机验证 / 风险

1. **Web 登录未在真实 Pixiv 账号上完整跑过**
   - 未验证登录窗口实际回调、`PHPSESSID` 是否下发、Cookie 读取是否成功。
   - 当前策略：捕获到的 `PHPSESSID` 与登录前相同则视为未捕获并清空；若 Pixiv 复用同一会话，R18 发现会暂时不可用。
2. **R18 discovery 响应结构仍未真实账号验证**（历史遗留）。
3. **头像偶发空白** 仍未 100% 定位根因；本次已加图片错误重试/占位。
4. **搜索收藏数筛选参数** 同时兼容新旧两套参数，实际生效情况需真机确认。
5. 在线图片缓存自动清理时，前端缓存依赖 `onError` 重试兜底；极端情况下需要清空一次缓存。

---

## 4. 涉及的主要文件

### 后端

- `src-tauri/src/net/pixiv.rs`
- `src-tauri/src/commands/online.rs`
- `src-tauri/src/commands/settings.rs`
- `src-tauri/src/commands/web_login.rs`（新增）
- `src-tauri/src/lib.rs`
- `src-tauri/src/commands/mod.rs`
- `src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`

### 前端

- `src/components/settings/SettingsPanel.tsx`
- `src/components/online/OnlineFeed.tsx`
- `src/components/online/OnlineViewer.tsx`
- `src/components/online/OnlineCard.tsx`
- `src/components/viewer/ViewerImage.tsx`
- `src/views/online/OnlineAuthorView.tsx`
- `src/views/online/Mine.tsx`
- `src/views/online/Downloads.tsx`
- `src/stores/ui.ts`
- `src/types/ipc.ts`
- `src/lib/ipc.ts`
- `src/lib/onlineImage.ts`

> 注意：工作区还存在本轮之前在线模式的历史未提交改动（online 组件、mute、ModeSwitch 等），本轮没有回退它们。
