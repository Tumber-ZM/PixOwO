# 剩余视图组件库迁移 · 施工规格

> 目标：全应用按钮/勾选控件统一走 `src/components/ui/` 原语，消除手写类与原生控件。
> 只改组件写法与勾选视觉，不改任何逻辑、状态、IPC、布局结构与文案。

## 1. 原语补全

### 1.1 Button.tsx 增加 primary 变体
`variant` 现有 `"outline" | "danger" | "danger-solid"`，追加 `"primary"` → 类 `btn btn-primary`。
（视觉升级引入了 `.btn-primary`，原语漏了对应变体，本次补齐。）

### 1.2 新增 Checkbox.tsx
```ts
interface CheckboxProps {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: React.ReactNode;        // 右侧文字，可含额外节点（如数量小字）
  disabled?: boolean;
}
```
- 整行 `<label>` 可点，内含自定义方盒 + 文字；方盒 16×16、1px `var(--color-border)`、
  `border-radius: var(--radius-badge)`、白底（深色 surface-2）。
- 勾选态：盒 `background: var(--color-accent-text)`、边框同色，中央 `Check size={12}`，
  图标色 `var(--color-on-accent)`。
- 样式类 `.checkbox` / `.checkbox-box` 写入 global.css；`:focus-visible` 统一规则追加 `.checkbox`；
  内部真实 `<input type="checkbox">` 用 `sr-only` 保留键盘与表单语义（不要 display:none）。
- hover：盒边框 `var(--color-accent-text)`。

## 2. 原生 checkbox 替换（3 处）

| 文件 | 场景 |
| --- | --- |
| `src/components/viewer/Viewer.tsx:312` | 删除确认「同时删除本地源文件」 |
| `src/components/wall/ArtworkList.tsx:499` | 同上（批量删除确认） |
| `src/components/viewer/FavoritePicker.tsx:113` | 收藏夹多选列表行（保留行内名称 + 件数小字布局） |

行为不变：受控 checked/onChange；危险勾选文案不变。

## 3. 手写按钮迁移映射

- `className="btn"` → `<Button>`；`btn btn-primary` → `<Button variant="primary">`；
  `btn btn-danger` → `variant="danger"`；`btn btn-danger-solid` → `variant="danger-solid"`。
- 带图标文字的 `<button className="btn inline-flex items-center gap-2"><Icon/>文字</button>`
  → `<Button icon={<Icon size={14} />}>文字</Button>`。
- `className="icon-btn"` + title/aria-label → `<IconButton label="...">`；
  危险色（style color danger）→ `danger`；激活态 → `active`。
- `className="tri-btn"` → `<TriButton active={...}>`。
- 附加布局类（`shrink-0` / `ml-auto` / `w-full` 等）与内联 style 通过原语的 `className` / `style` 透传，逐字保留。
- `type` / `disabled` / `onClick` 等原生 props 原样传递。

涉及文件（按手写按钮计数，括号内为处数）：
OnlineTopbar(6)、BatchBar(6)、StorageSection(5)、BookmarkSubs(4)、ArtworkList(4)、OnlineViewer(4)、
ViewerImage(3)、Viewer(3)、UpdateToast(3)、SettingsPanel(3)、OnlineAuthorView(2)、Bookmarks(2)、
NetworkSection(2)、BrowseSection(2)、AboutSection(2)、Dialog(2)、SearchView(1)、OnlineEmpty(1)、
Mine(1)、Favorites(1)、PageTopbar(1)、Sidebar(1)、GeneralSection(1)、TaskProgress(1)、
ScanDialog(1)、OnlineSidebar(1)、OnlineFeed(1)、OnlineCard(1)。

## 4. 明确不动

- 导航类 `.nav-item`、卡片 `.wall-*`、分页 `.page-btn`、`.viewer-chip`、`.quiet-link`。
- Dropdown/菜单项内部样式（OnlineTopbar 的菜单行）、FollowingUsers 作者行卡片、OnlineCard 占位。
- `src/components/ui/` 原语内部实现（除 §1 的扩展）。
- UpdateToast 组件结构（只换其中的按钮）。

## 5. 验收

1. `pnpm build` 通过。
2. `grep -rn 'className="btn\|className="icon-btn\|className="tri-btn' src --include=*.tsx`
   除 `src/components/ui/` 与 global.css 外应为 0（拼接类名的场景逐项说明）。
3. 原生 `type="checkbox"` 在 src 下为 0（Checkbox.tsx 内部的 sr-only input 除外）。
4. 行为抽查：删除确认勾选、收藏夹多选、批量操作条、在线顶栏各按钮功能不变。
5. 无颜色字面量、无布局/文案/IPC 改动。
