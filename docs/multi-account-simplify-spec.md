# 多账号：复用现有输入框为「添加账号」· 施工规格

> 用户否决了独立的「添加账号」表单/弹窗。改为：
> - 现有 Refresh Token 输入框 = 添加新账号（保存时生效）；
> - 现有「网页登录 Pixiv」按钮 = 网页登录添加账号（登录成功自动新增并切换）；
> - 两者都默认"新增账号"，不再单独做入口。

## A. 后端

### A1. `AccountFile` 增加 `user_id`
```rust
struct AccountFile {
    id: String,
    name: String,
    refresh_token: String,
    web_session: Option<String>,
    #[serde(default)]
    user_id: Option<i64>,
}
```
迁移旧账号（`ensure_accounts` 创建 a1）时 `user_id: None`。

### A2. `save_web_login` 改为 upsert
签名：
```rust
pub fn save_web_login(
    refresh_token: &str,
    web_session: Option<&str>,
    user_id: Option<i64>,
    name: Option<&str>,
) -> AppResult<()>
```
行为：
1. `lock_settings_io`，`read_file`；
2. `ensure_accounts` 已由 read_file 完成；
3. 查找已有账号：优先 `user_id` 相等（Some 时），否则 `refresh_token` 相等；
4. 找到 → 更新该账号的 `refresh_token`、`web_session`、`user_id`（若传入 Some）、`name`（若传入非空），**并设为 active**；
5. 未找到 → `push_account` 追加（name 传登录返回的用户名；为空则「账号 N」），设置 `user_id`，**设为 active**；
6. `write_file`。

### A3. `apply_settings_input` 的 `refresh_token` 改为 upsert
在 `apply_settings_input` 中，`input.refresh_token` 非空时：
1. 去空；
2. 若与现有任一账号 token 相同 → 不新增（避免重复），但设为 active？——**保持不动**，避免误切换；
3. 否则 `push_account` 追加新账号（name None → 「账号 N」），并设为 active；
4. 旧字段 `file.refresh_token` 不再写入（迁移后为空）。

### A4. 删除 `add_account` 命令
- `settings.rs` 删除 `pub fn add_account`；
- `lib.rs` 删除注册；
- 其余 `list_accounts` / `switch_account` / `remove_account` / `rename_account` 保留。

### A5. `web_login.rs` 调用点
`finish_login` 中：
```rust
settings::save_web_login(
    &tokens.refresh_token,
    web_session.as_deref(),
    tokens.user_id,
    tokens.name.as_deref(),
)
```
`tokens.user_id` / `tokens.name` 字段按 `ExchangeTokens` 实际结构取（现有代码已用 `tokens.name`、`tokens.user_id`）。
不再需要区分 current/new 模式。

## B. 前端

### B1. 删除「添加账号」独立入口
`src/components/settings/sections/NetworkSection.tsx`：
- 删除「添加账号」Field（token 输入 + 添加按钮）及相关状态/函数：`newToken`、`setNewToken`、`addAccount`；
- 保留 `accountBusy`、`accountError`、重命名/删除 Dialog 等账号管理逻辑。

`src/lib/ipc.ts` 删除 `addAccount` 映射；`src/types/ipc.ts` 不变（AccountView 保留）。

### B2. 现有 token 输入框文案调整
`NetworkSection` 的「Pixiv Refresh Token」Field：
- label 改为「添加账号（Refresh Token）」；
- description 改为「粘贴另一个 Pixiv 账号的 refresh token，点底部「保存」后加入账号列表并切换」；
- placeholder 保持「粘贴 refresh_token」（hasToken 时不再显示"已保存；留空则不修改"——因为该框现在只用于新增；改为固定「粘贴 refresh_token」）；
- 不再显示 `hasToken` 相关占位。

### B3. 网页登录按钮文案
- 「网页登录 Pixiv」→「网页登录添加账号」；
- 说明改为「登录成功后自动创建账号并切换」；
- 点击逻辑不变（`onWebLogin` → `CMD.webLoginStart`，无参数）。

### B4. `SettingsPanel`
- 网页登录结果监听里，成功后必须 `loadAccounts()` 刷新列表（现有实现已刷新，确认保留）；
- `saveAll` 成功后仍需 `loadAccounts()`（因为 token 输入可能新增了账号）。

## C. 验收
1. `cargo check`、`cargo test --lib`、`pnpm build` 通过。
2. 设置页「网络与账号」只有一处 token 输入框（不再有独立「添加账号」表单/弹窗）。
3. 粘贴新账号 token → 点「保存」→ 账号列表新增一条并成为当前账号；再点保存不会重复添加同一 token。
4. 点「网页登录添加账号」→ 登录成功 → 账号列表新增/更新对应账号并切换。
5. 切换/重命名/删除功能不受影响。
6. `grep -rn "addAccount\|add_account" src src-tauri/src` 为 0。

## D. 非目标
- 不做账号头像/昵称自动同步（网页登录时会用返回的 name 作为账号名）；
- 不做快速切换入口。
