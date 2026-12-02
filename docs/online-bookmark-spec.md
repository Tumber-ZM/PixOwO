# 在线收藏图标统一 + 收藏后自动下载 · 施工规格

> 两个独立需求，一次交付。不改其它在线逻辑、不改 UI 布局。

## 一、收藏图标统一（当前 bug）

现状：
- `src/components/online/OnlineCard.tsx:187-191` — 未收藏 `Bookmark`，已收藏变 `Heart fill`（图标随状态变化，不一致）
- `src/components/online/OnlineViewer.tsx:229` — 用 `Heart`，已收藏 `fill="currentColor"`

统一规则：**在线模式一律用 `Bookmark`（书签语义，对应 Pixiv「收藏到书签」）**，
已收藏态用 `fill="currentColor"` 表示选中，未收藏用描边。

改动：
1. `OnlineCard.tsx`：
   - `187-191` 的三元表达式改为始终渲染 `<Bookmark size={11} fill={bookmarked ? "currentColor" : "none"} />`
   - import 里删掉 `Heart`（若同一文件其它地方未使用）
2. `OnlineViewer.tsx`：
   - `229` 行图标 `<Heart size={14} fill={isBookmarked ? "currentColor" : "none"} />` 改为
     `<Bookmark size={14} fill={isBookmarked ? "currentColor" : "none"} />`
   - import 里 `Heart` 换成 `Bookmark`（保留 `Download`、`X`）
   - 文案 `已收藏 / 收藏` 保持不变
3. 检查 `OnlineCard.tsx` 右键菜单（`menuItems`，约 60-70 行）是否也用了 Heart/Bookmark，
   有则同规则统一；菜单文案不动。

不改：本地查看器 `ViewerInfo` 的 Star（本地收藏语义，保持）。

## 二、收藏后自动下载开关

### 2.1 后端 `src-tauri/src/commands/settings.rs`
- `SettingsFile`（约 63 行区域）新增字段：
  ```rust
  #[serde(default)]
  pub online_auto_download_on_bookmark: Option<bool>,
  ```
- `SettingsView`（约 183 行区域）新增：
  ```rust
  pub online_auto_download_on_bookmark: bool,
  ```
- `view()` 里返回 `file.online_auto_download_on_bookmark.unwrap_or(false)`
- `SettingsInput` 新增 `pub online_auto_download_on_bookmark: Option<bool>`
- `apply()` 里按现有 `check_update_on_start` 同款写法写入（`if let Some(value) = input... { file... = Some(value) }`）
- 在已有单元测试里补一条默认值断言 `assert!(!view.online_auto_download_on_bookmark)`（照抄 check_update_on_start 的写法）。

### 2.2 前端类型 `src/types/ipc.ts`
- `SettingsView` 加 `online_auto_download_on_bookmark: boolean;`
- `SettingsInput` 加 `online_auto_download_on_bookmark?: boolean;`

### 2.3 全局状态 `src/stores/ui.ts`
- 增加 `autoDownloadOnBookmark: boolean;`（默认 `false`）
- 增加 `setAutoDownloadOnBookmark: (value: boolean) => void;`
- 实现与现有简单 setter 同款。

### 2.4 启动初始化 `src/App.tsx`
- 在现有启动 effect 中（`takeStartupNotice` 附近即可）读取一次设置：
  ```ts
  call<SettingsView>(CMD.getSettings).then((view) => {
    useUi.getState().setAutoDownloadOnBookmark(view.online_auto_download_on_bookmark);
  }).catch(() => undefined);
  ```
- 需 import `SettingsView` 类型与 `useUi`（`useUi` 可能已引入，按实际调整）。

### 2.5 设置页 `src/components/settings/sections/BrowseSection.tsx`
- 在「内容显示」SectionCard 里，安全模式 Field 之后新增一个 Field：
  - label：「收藏后自动下载」
  - description：「在在线模式收藏作品后，自动把原图下载进本地资料库」
  - 控件：`<Switch checked={...} onChange={...} label="收藏后自动下载" />`
- 通过 props 从 SettingsPanel 透传值，不新增全局状态读取（保持现有 section 受控风格）。

### 2.6 `src/components/settings/SettingsPanel.tsx`
- 增加 state：`const [autoDownloadOnBookmark, setAutoDownloadOnBookmark] = useState(false);`
- `SettingsSnapshot` 接口加 `autoDownloadOnBookmark: boolean;`
- `getSettings` 回调里 `setAutoDownloadOnBookmark(view.online_auto_download_on_bookmark)`；
  `setSnapshot({...})` 加该字段。
- `dirty` 比较里加入该字段。
- `discardChanges` 里回填。
- `saveAll` 的 `input` 加 `online_auto_download_on_bookmark: autoDownloadOnBookmark`；
  保存成功后 `setSnapshot({...})` 同步，并调用
  `useUi.getState().setAutoDownloadOnBookmark(autoDownloadOnBookmark)` 更新全局开关。
- `BrowseSection` 的调用处透传 `autoDownloadOnBookmark` 与 `setAutoDownloadOnBookmark`。

### 2.7 收藏触发自动下载
两个采集点，行为一致：

**`src/components/online/OnlineFeed.tsx`** — `toggleBookmark`：
在 `setOnlineBookmark(...)`（收藏状态更新成功）之后加：
```ts
if (nextBookmarked && useUi.getState().autoDownloadOnBookmark) {
  downloadOnlineIllust({ ...item, is_bookmarked: true });
}
```
需 import `downloadOnlineIllust`（`../../lib/onlineDownload`）。

**`src/components/online/OnlineViewer.tsx`** — `toggleBookmark`：
在 `setBookmark(nextBookmarked); setOnlineBookmark(...)` 之后加同样的判断，
item 为当前作品对象。需 import `downloadOnlineIllust`。

注意：
- 只在「收藏」（`nextBookmarked === true`）时触发，「取消收藏」不触发。
- `downloadOnlineIllust` 内部已有去重（running/done 跳过）与失败提示，不重复实现。
- 不改 `downloadOnlineIllust` 本身。

## 三、验收
1. `pnpm build` 通过；`src-tauri` 下 `cargo check` 通过。
2. `grep -n "Heart" src/components/online/OnlineCard.tsx src/components/online/OnlineViewer.tsx` 应为 0。
3. 设置页「浏览与内容 → 内容显示」出现新开关；关闭时收藏不下载、开启时收藏触发一次下载。
4. 设置开关有未保存修改时「有未保存修改」提示出现；放弃修改能还原；保存后关闭面板再进仍保持。
5. 无颜色字面量、无布局/文案回归、`src/lib`/`src/types`/`src-tauri` 改动仅限上述项。

## 四、非目标
- 不实现"收藏夹批量自动下载"、不做 Pixiv 侧订阅自动同步。
- 不改在线模式的下载按钮、不改下载队列视图。
- 不改本地收藏（Star 图标）语义。
