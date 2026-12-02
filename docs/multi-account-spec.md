# 多账号切换 · 施工规格

> 目标：支持多个 Pixiv 账号（各自独立的 refresh token 与网页会话 PHPSESSID），在设置页切换。
> 不做侧栏快速切换（用户确认）。自动迁移现有单 token 配置。

## A. 数据结构（`src-tauri/src/commands/settings.rs`）

### A1. 新增账号结构
```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
struct AccountFile {
    id: String,
    name: String,
    refresh_token: String,
    web_session: Option<String>,
}
```

### A2. `SettingsFile` 增加
```rust
    /// 多账号列表；旧配置没有该字段
    #[serde(default)]
    accounts: Option<Vec<AccountFile>>,
    #[serde(default)]
    active_account_id: Option<String>,
```
保留旧字段 `refresh_token` / `web_session` 作为迁移来源与兜底，不再主动写入（迁移后置空可选：迁移时清空旧字段，避免重复迁移）。

### A3. 迁移函数
```rust
/// 把旧的单 token 配置迁移成账号列表；幂等。返回是否有改动。
fn ensure_accounts(file: &mut SettingsFile) -> bool {
    let mut changed = false;
    if file.accounts.is_none() {
        file.accounts = Some(Vec::new());
        changed = true;
    }
    let accounts = file.accounts.as_mut().expect("accounts initialized");
    if accounts.is_empty() {
        if let Some(token) = non_empty(file.refresh_token.clone()) {
            accounts.push(AccountFile {
                id: "a1".to_string(),
                name: "账号 1".to_string(),
                refresh_token: token,
                web_session: non_empty(file.web_session.clone()),
            });
            file.old_cleared = true; // 见下：用一个 bool 标记，迁移后清空旧字段
            changed = true;
        }
    }
    // active 无效或缺失时回退第一个
    let active_ok = file
        .active_account_id
        .as_deref()
        .map(|id| accounts.iter().any(|account| account.id == id))
        .unwrap_or(false);
    if !active_ok {
        file.active_account_id = accounts.first().map(|account| account.id.clone());
        changed = true;
    }
    changed
}
```
> 实现提示：不要引入 `old_cleared` 字段；迁移时直接 `file.refresh_token = None; file.web_session = None;` 并 `changed = true`。

在 `read_file()` 的 `Ok(file)` 分支后调用：
```rust
Ok(mut file) => {
    if ensure_accounts(&mut file) {
        // 迁移落盘：read_file 内部直接写回（幂等）
        let _ = write_file(&file);
    }
    Ok(file)
}
```

### A4. 当前账号辅助
```rust
fn active_account(file: &SettingsFile) -> Option<&AccountFile> {
    let id = file.active_account_id.as_deref()?;
    file.accounts.as_ref()?.iter().find(|account| account.id == id)
}

fn active_account_mut(file: &mut SettingsFile) -> Option<&mut AccountFile> {
    let id = file.active_account_id.clone()?;
    file.accounts.as_mut()?.iter_mut().find(|account| account.id == id)
}
```

### A5. 改造现有读取
- `refresh_token()`：优先 `active_account(&file).map(|a| a.refresh_token.clone())`，为空再回退旧 `file.refresh_token`；
- `web_session()`：优先 `active_account(&file).and_then(|a| a.web_session.clone())`，回退旧 `file.web_session`；
- `to_view()` 的 `has_token` / `has_web_session` 改用上述逻辑；
- `replace_refresh_token(expected, new)`：比较并写入**当前账号**（没有账号时回退旧字段）；
- `save_web_login(refresh_token, web_session)`：更新**当前账号**的 token 与 web_session；若当前没有账号则创建 `a1` 并设为 active；
- `apply_settings_input` 里 `input.refresh_token` 的写入：更新**当前账号**（没有则创建），不再写旧字段。

## B. 账号命令（同文件 `settings.rs`）

### B1. 返回结构
```rust
#[derive(Debug, Clone, Serialize)]
pub struct AccountView {
    pub id: String,
    pub name: String,
    pub is_active: bool,
    pub has_token: bool,
    pub has_web_session: bool,
}
```
定义在 `models/mod.rs`（与 SettingsView 同区）或 settings.rs（Serialize 即可）。

### B2. 命令
```rust
#[tauri::command]
pub fn list_accounts() -> AppResult<Vec<AccountView>>

#[tauri::command]
pub fn add_account(refresh_token: String, name: Option<String>) -> AppResult<AccountView>

#[tauri::command]
pub fn switch_account(id: String) -> AppResult<()>

#[tauri::command]
pub fn remove_account(id: String) -> AppResult<()>

#[tauri::command]
pub fn rename_account(id: String, name: String) -> AppResult<()>
```
实现要求：
- 全部 `lock_settings_io()` 包住；
- `add_account`：token 去空校验；id 生成规则 `a{n}`（找现有最大 n + 1）；name 为空时 `账号 {n}`；追加到列表；**不自动切换**（返回新账号视图，is_active=false）；
- `switch_account`：id 必须存在；写 `active_account_id`；写文件成功后返回（前端负责清在线状态）；
- `remove_account`：至少保留一个，否则 `AppError::invalid("至少保留一个账号")`；删除当前账号时 active 切到剩余第一个；
- `rename_account`：名字去空，空则 `AppError::invalid("账号名不能为空")`。

### B3. 注册
`lib.rs` 注册 `settings::list_accounts`、`add_account`、`switch_account`、`remove_account`、`rename_account`。

## C. 前端

### C1. `src/types/ipc.ts`
```ts
export interface AccountView {
  id: string;
  name: string;
  is_active: boolean;
  has_token: boolean;
  has_web_session: boolean;
}
```

### C2. `src/lib/ipc.ts`
```ts
listAccounts: "list_accounts",
addAccount: "add_account",
switchAccount: "switch_account",
removeAccount: "remove_account",
renameAccount: "rename_account",
```

### C3. `src/stores/ui.ts`
新增 action：
```ts
resetOnlineSession: () => void;
// 实现：
resetOnlineSession: () => set({ onlineLists: {}, onlineViewer: null, onlineAuthor: null, onlineBookmarks: {} }),
```

### C4. 设置页 `NetworkSection.tsx` / `SettingsPanel.tsx`
- `SettingsPanel` 增加状态 `accounts: AccountView[]` 与加载函数 `loadAccounts()`（`call<AccountView[]>(CMD.listAccounts)`），打开设置时加载；
- 透传给 `NetworkSection`：`accounts`、`onRefreshAccounts`（重新拉列表）；
- `NetworkSection` 在「账号」SectionCard 顶部新增：
  - 账号列表：每行显示「名称（当前标记）· token 状态 · 网页会话状态」，右侧按钮「切换」（非当前时）/「重命名」/「删除」；
  - 重命名用 Dialog + 输入框；删除用 Dialog 确认；
  - 「添加账号」：输入框（粘贴 refresh token）+「添加」按钮；成功后刷新列表并 toast「账号已添加」；
  - 切换成功后：`useUi.getState().resetOnlineSession()` + toast「已切换到 {name}」+ 刷新列表；
  - 删除成功后刷新列表 + toast；
- 现有 token 输入框、网页登录按钮保留，作用于**当前账号**（文案不用改，行为由后端保证）；
- 账号列表为空时显示「还没有账号，粘贴 refresh token 添加」。

### C5. 不改
- 本地库数据不分账号；
- 在线图片缓存不清（按 URL，账号切换不影响已缓存图片）；
- 同步/订阅逻辑（它们自然使用当前 active 账号的 token）。

## D. 验收
1. `cd src-tauri && cargo check` 通过；`cargo test --lib` 通过；`pnpm build` 通过。
2. 用旧 `settings.json`（只有 refresh_token）启动：自动生成一个账号并成为当前账号，旧 token 保留；`settings.json` 出现 `accounts` 与 `active_account_id`。
3. 添加第二个账号 → 列表出现两个；切换 → `active_account_id` 变化；再启动仍保持。
4. 删除当前账号 → 自动切到剩余账号；删除最后一个 → 报「至少保留一个账号」。
5. 重命名生效并持久化。
6. 切换账号后在线模式用新账号请求（旧 access token 已丢弃，重新换票）。
7. 无颜色字面量；不改其它设置项。

## E. 非目标
- 不做侧栏/顶栏快速切换；
- 不做账号头像/昵称自动同步（名称可手动改）；
- 不做本地数据按账号隔离。
