# PixOwO 交接文档

> 更新时间：2026-11-28
> 当前版本：v1.0.0（工作区未提交）
> 项目：D:\Little Tool\PixOwO
> 详细本轮记录见：[docs/work-report-2026-11-28.md](work-report-2026-11-28.md)

---

## 1. 当前状态

- 技术栈：Tauri 2 + Rust + React 19 + TypeScript + Zustand + Tailwind 3
- 代码状态：基于 `f03ee27 Initial commit: PixOwO v1.0.0` 的工作区改动，**尚未提交 git**。
- 验证状态：
  - `cargo test --manifest-path src-tauri/Cargo.toml`：80 passed / 0 failed / 1 ignored
  - `pnpm build`：通过
- 已删除：`docs/internal/` 下所有旧交接、实现记录、优化方案、Tauri 重写规格书（均已过时）。
- 保留：`docs/screenshots/`（README 引用）。

---

## 2. 本轮新增/变更的核心能力

### 2.1 在线模式

- 关注列表修复：`/v1/user/following` 读 `user_previews`。
- 关注数修复：`profile.total_follow_users`。
- 收藏：新增 `/v2/illust/bookmark/add`、删除 `/v1/illust/bookmark/delete` 分开；收藏列表/详情缓存失效。
- 取消关注不再发送 `restrict`；429 冷却、服务端错误文字带出。
- 搜索收藏数筛选同时兼容 `bookmark_num_min` 与 `bookmark_num`。
- 收藏状态使用 `onlineBookmarks` 覆盖层，列表/查看器同步。
- 作者页错误提示、查看器作者信息兜底。

### 2.2 启动与图片

- 换票单飞锁 + OAuth 瞬时错误重试；在线列表首屏失败 3 秒自动重试并重建客户端。
- 在线图片缓存校验文件头，杜绝 HTML 错误页写入；`<img>` 解码失败显示重试而不是破图。
- 查看器图片、作者头像、下载队列缩略图均有失败兜底。

### 2.3 Web 登录

- 设置 → 网络 / 在线：「网页登录 Pixiv」。
- 流程：独立 WebView 打开 Pixiv App PKCE 登录 → `on_page_load` 捕获 callback `code` → `exchange_auth_code` 换 `refresh_token` → 读取 WebView2 Cookie 的 `PHPSESSID` → 写入 `settings.json`。
- **手动 PHPSESSID 输入已移除**；`web_session` 仅由网页登录写入。
- 登录失败/关闭窗口/未捕获 PHPSESSID 都会通过 `web-login-result` 事件提示。
- 相关文件：
  - `src-tauri/src/commands/web_login.rs`
  - `src-tauri/src/net/pixiv.rs`（`exchange_auth_code`）
  - `src-tauri/src/commands/settings.rs`（`save_web_login`）
  - `src/components/settings/SettingsPanel.tsx`

---

## 3. 目录与入口

```text
src/
  components/online/      在线模式外壳、卡片、查看器
  views/online/           在线各分区
  components/settings/    设置面板（含网页登录入口）
  lib/                    图片缓存、屏蔽、IPC 封装
  stores/ui.ts            全局 UI 状态
src-tauri/src/
  net/pixiv.rs            Pixiv 客户端、OAuth/换票、API 缓存、图片
  commands/online.rs      在线模式命令、搜索、图片缓存
  commands/web_login.rs   网页登录窗口与 PKCE
  commands/settings.rs    settings.json 读写
  commands/mute.rs        在线屏蔽规则
  db/                     schema / query
```

---

## 4. 必须遵守的约束

1. **不要重新加手动 PHPSESSID 输入**：已确定由网页登录自动获取；后端 `web_session` 字段仅内部使用。
2. **不要重新引入滚动位置恢复 / 视图保活**：用户此前明确要求移除；切换视图会影响滚动位置。
3. **在线 API 必须带完整 App 头**：`stamp()` 的 `X-Client-Time` / `X-Client-Hash` / `App-OS` / `App-Version`，以及 `filter=for_android` 与 Android UA 保持一致。
4. **写操作（关注/收藏）必须尊重 429 冷却**：`ensure_online_ready` 已加入；新增写接口也要用。
5. **不要自行截图查看画廊区域**：旧交接中的用户约束仍然有效，避免内容触发审核；需要 UI 验证时让用户自己看。
6. **settings.json 解析失败不得静默回写默认配置**：`read_file` 会先备份 `.broken-<时间戳>.json` 再报错；不要改回 `unwrap_or_default` 后继续 `write_file`。
7. **不要改 `docs/internal/`**：已被删除；历史方案如需追溯，从旧项目或 git 历史找，不要凭空补文档。

---

## 5. 环境坑（原 `docs/internal` 已删除，保留此摘要）

### WebView2 Low 完整性 / 启动崩溃

- 症状：窗口一闪而过，事件日志 `0x8000FFFF` / `0x800700AA`。
- 根因：工作区产物被 DSH 打上 Low Mandatory Level，WebView2 子进程无法创建命名管道。
- 解决：
  - 临时：把 exe 复制到非工作区目录运行，例如 `D:\Little Tool\pa-medium-test\`。
  - 根治（管理员 PowerShell）：`icacls "D:\Little Tool\PixOwO" /setintegritylevel "(OI)(CI)Medium" /T /C /Q`。
- 当前 DSH 的 `danger-full-access` 下产物通常正常；如果再次出现，先检查 `icacls <目录> | Select-String "Mandatory"`。

### 其他

- Vite 开发端口：`5173`（1420 落在 Windows 保留端口段）。
- `cargo test` 里临时目录已改用 `target/test-tmp`，避免系统 TEMP 权限问题。
- 后端编译 bundled SQLite 时 `[profile.dev] debug = false` 已保留，勿删。

---

## 6. 运行与验证

```bash
pnpm install
pnpm tauri dev
pnpm build
cd src-tauri && cargo test
cd src-tauri && cargo test -- --ignored --nocapture   # 性能样例（依赖本机样本）
```

发布便携版：

```bash
pnpm tauri build --no-bundle
```

---

## 7. 待验证 / 下一步

1. **Web 登录真实账号验证**（最高优先）：
   - 打开设置 → 网络 / 在线 →「网页登录 Pixiv」；
   - 确认 Token + PHPSESSID 都保存；
   - 确认 R18 发现可用；
   - 若提示未捕获 PHPSESSID，抓取回调响应确认 Set-Cookie 下发点。
2. **PHPSESSID 复用策略**：当前逻辑是「与登录前相同视为未捕获并清空」；如果实际登录会复用同一会话，需要改成「完全没抓到才清空」的三态处理。
3. **R18 discovery**：真实账号抓一次响应，按实际结构补 `parse_discovery` / `parse_web_illust` 测试。
4. **头像空白 / 图片跳动**：结合 debug 日志 `online_image failed:` 继续定位。
5. 在线搜索 `bookmark_num_min` 与 `bookmark_num` 的实际生效情况需真机确认。
6. 所有改动尚未提交：建议按「在线基础 / 关注收藏修复 / 图片修复 / Web 登录」拆 commit，不要一次把未跟踪文件混在一起。

---

## 8. 已知产品决定

- 在线 R18 内容是否出现由 Pixiv 账号「浏览与显示」设置决定，不再做前端 R18 开关。
- 本地画廊不受在线屏蔽规则影响。
- 收藏/关注接口的 `restrict` 目前只做公开关注/公开收藏；私密关注列表可读，但作者页关注动作固定公开。
