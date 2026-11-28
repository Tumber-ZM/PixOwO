# PixOwO UI 原语组件库与体验修复 · 设计规格

> 本文档是唯一实施依据。执行者严格按本文档施工，不自行改变设计；
> 遇到文档未覆盖的歧义，在任务报告里提出，不要自由发挥。
> 对应问题清单编号沿用审查结论（P0 #1/#2，P1 #3~#7，P2 #8/#9/#10；#11 hover 时长本期不动）。

## 0. 总则

- 设计基调不变：无阴影、边框 1px、字重仅 200/300（角标 400）、过渡时长沿用 tokens。
- `src/styles/tokens.css` 仍是唯一真源；组件内禁止颜色字面量、禁止新增字重/阴影。
- 新原语目录 `src/components/ui/`，一组件一文件，`index.ts` 桶导出。
  原语是对 `global.css` 既有类（`.btn` / `.icon-btn` / `.badge` / …）的 React 封装，不引入新 CSS 框架。
- 完成标准：`pnpm build`（tsc + vite）通过；§4 手动验证步骤可复现。
- 本期只迁移 §3 列出的调用点；其余视图后续再逐步迁移，不做全项目替换。

## 1. tokens 与全局样式修订

### 1.1 `src/styles/tokens.css`

浅色 `:root` 新增/调整（数值为设计目标，施工后用对比度脚本核算，不达标只微调明度）：

| 变量 | 原值 | 新值 | 用途 |
| --- | --- | --- | --- |
| `--color-accent-text` | （新增） | `#2b6cb0` | 文字场景的强调色：链接、激活筛选、当前页码、收藏态文字。装饰性 `--color-accent` 不动 |
| `--color-text-2` | `#8a8a83` | `#6e6e67` | 辅助正文，目标对比 ≥4.5:1 |
| `--color-text-3` | `#b0b0a8` | `#83837c` | 仅限占位符、禁用态、纯装饰；内容性小字（如 `.group-label`）改用 `--color-text-2` |
| `--color-focus` | （新增） | `var(--color-accent-text)` | 键盘焦点框 |

深色 `[data-theme="dark"]`：

| 变量 | 原值 | 新值 |
| --- | --- | --- |
| `--color-accent-text` | （新增） | `#8ecdf8`（与 accent 同值即可） |
| `--color-text-3` | `#7a7873` | `#8f8d86` |
| `--color-focus` | （新增） | `var(--color-accent-text)` |

### 1.2 `src/styles/global.css`

- 新增统一焦点规则（放在卡片相关规则之后，保证生效）：

```css
:where(.btn, .icon-btn, .nav-item, .tri-btn, .page-btn, .viewer-chip,
       .ctx-item, .wall-card, .wall-tile, .tag-tile, .author-card):focus-visible {
  outline: 1px solid var(--color-focus);
  outline-offset: 2px;
}
```

- `.group-label` 颜色改 `var(--color-text-2)`。
- 文字强调色从 `--color-accent` 改为 `--color-accent-text` 的位置：
  全局 `a`、`.quiet-link:hover`、`.tri-btn[data-active]`、`.page-btn[data-active]`、
  `.viewer-rich a`、`.viewer-chip:hover`。
  边框、左侧激活竖条等装饰处仍用 `--color-accent`。
- `.wall-action` / `.wall-check`：宽/高 20px → 24px（图标尺寸不变），hover 出现的行为不变。
- `.viewer-rich` 字号 `var(--text-micro)` → `var(--text-body)`（14px），行高 1.65 保留。

## 2. 原语组件 API（`src/components/ui/`）

通用约定：全部 `forwardRef` 不必需要；props 继承对应原生元素属性；类名用模板拼接，允许 `className` 追加。

### Button.tsx
```ts
interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "outline" | "danger" | "danger-solid"; // 默认 outline → .btn
  icon?: React.ReactNode;                          // 有值时渲染在文字前，gap 由 .btn 提供
}
```
渲染 `<button type="button" className={btn + 变体类}>`。`type` 可被调用方覆盖。

### IconButton.tsx
```ts
interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;        // 必填：同时写 aria-label 与 title
  active?: boolean;     // data-active + aria-pressed
  danger?: boolean;     // 文字色 var(--color-danger)
}
```
渲染 `.icon-btn`，子节点即图标。

### Badge.tsx
```ts
interface BadgeProps {
  tone: "r18" | "ai" | "gif" | "deleted" | "local" | "page";
  children: React.ReactNode;
}
```
映射 `.badge badge-{tone}`；`deleted` 的文案由调用方给，统一为「已删除」。

### Chip.tsx
封装 `.viewer-chip`：`{ title?: string; onClick: () => void; children: ReactNode }`。

### TriButton.tsx
```ts
interface TriButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active: boolean;      // data-active
  children: ReactNode;  // 例如 "R18：全部"
}
```

### Dropdown.tsx（排序菜单原语）
```ts
interface DropdownItem { key: string; label: string; hint?: string }
interface DropdownProps {
  label: React.ReactNode;          // 触发按钮内容，如 "排序：添加时间 ↓"
  items: DropdownItem[];
  value: string;
  onChange: (key: string) => void;
}
```
行为要求：
- 触发按钮 `.tri-btn`，`aria-haspopup="menu"`、`aria-expanded`。
- 弹层 `role="menu"`，项 `role="menuitemradio"` + `aria-checked`；样式沿用现有菜单类。
- 打开时焦点移到当前项；↑/↓ 循环移动焦点；Enter/空格选中并关闭；Esc 关闭并把焦点还给触发按钮；点击外部关闭。
- 选中后 `onChange(key)` 并关闭、还焦触发按钮。

### Toast 通知（`Toast.tsx` + store 扩展）
- `src/stores/ui.ts` 增加：
  ```ts
  interface ToastItem { id: number; title: string; detail?: string; tone: "info" | "error" }
  toasts: ToastItem[];
  pushToast: (t: Omit<ToastItem, "id">) => void;
  dismissToast: (id: number) => void;
  ```
  `pushToast` 8 秒后自动 dismiss。
- `Toast.tsx` 导出 `ToastHost`，挂在 `AppShell` 根节点内：`fixed bottom-4 right-4 z-[70]`，
  纵向堆叠，`role="status"`；卡片样式 `rounded-card border border-line bg-surface p-4`，
  标题 `text-body text-text`，明细 `text-micro text-text-2`，右上角 `.icon-btn` 关闭；
  `tone="error"` 时标题色 `var(--color-danger)`。无阴影。

### Dialog 还焦（改现有 `src/components/dialog/Dialog.tsx`）
打开时记录 `document.activeElement`，关闭（含 Esc/遮罩/按钮）后恢复焦点到该元素；
元素已不在 DOM 则跳过。

### index.ts
桶导出以上全部。

## 3. 调用点迁移与体验修复

### 3.1 `src/components/wall/ArtworkCard.tsx`（#1 键盘修复 + #7 命中区 + #8 文案）
- `handleKeyDown` 第一行加：
  ```ts
  if (event.target !== event.currentTarget) return;
  ```
  使卡片内收藏/删除/复选按钮的空格/Enter 不再被卡片劫持。
- 「已隐藏」角标文案改「已删除」；Badge/操作按钮可改用 ui 原语，但 DOM 结构与类名必须保持一致。

### 3.2 `src/components/topbar/Topbar.tsx`（#3 响应式 + #6 菜单 + #8 文案）
- 排序菜单迁移到 `Dropdown`，删除本地 `menuOpen/menuRef` 逻辑。
- R18/AI/GIF 用 `TriButton`；布局切换用 `IconButton`。
- 「已隐藏」筛选按钮文案改「已删除」。
- 响应式：搜索容器 `flex w-[320px]` → `flex min-w-0 flex-1 max-w-[320px]`；
  排序+筛选+布局切换包进一个 `flex min-w-0 items-center gap-3 overflow-x-auto` 容器，
  内部各项 `shrink-0`，保证任意窗口宽度不溢出、可横向滚动。
- `PageTopbar.tsx` 若有同样写死宽度的搜索/筛选结构，按同法处理。

### 3.3 `src/components/sidebar/Sidebar.tsx`（#4 反馈减负）
- 同步/订阅/校验的「完成」Dialog 全部删除，改为 `pushToast`：
  - 同步完成：标题「同步完成」，明细 `成功 X · 已删除 Y · 失败 Z`；有 `auth_error` 时 tone=error。
  - 订阅更新完成：标题「订阅更新完成」，明细汇总新增/下载件数；逐订阅明细不再展示（保留在控制台日志即可，不新增文件）。
  - 校验完成：标题「校验完成」，明细 `检查 X · 补齐 Y · 失败 Z`。
- 「有任务在运行，请稍候」类提示改 `pushToast({ tone: "info" })`，不再弹模态。
- 真正的失败（syncError/subError/repairError）保留原 Dialog。
- 统计行、导航、底部操作区不动。

### 3.4 `src/components/viewer/ViewerInfo.tsx`（#5 元信息 + #8 文案 + #9 字号）
- `formatDate`：列表只显示 `YYYY-MM-DD`；`MetaRow` 增加可选 `title` 属性，时间字段把原 19 位时间戳放进 `title`。
- 状态：「活跃」→「正常」；「已隐藏」→「已删除」。
- `sync_error` 从 `MetaRow` 移出，独立 `<p>`：`text-micro`、`color: var(--color-danger)`、正常换行，并带 `title` 全文。
- `MetaRow` 标签与值字号 `text-micro` → `text-label`。
- 底部操作迁移到 `Button`/`IconButton` 原语，视觉不变；收藏态文字色用 `var(--color-accent-text)`，边框仍 `var(--color-accent)`。

### 3.5 `src/components/wall/ArtworkCard.tsx` 收藏态（#2 收尾）
收藏按钮的文字/边框色：文字改 `var(--color-accent-text)`，边框保留 `var(--color-accent)`。

## 4. 验收

1. `pnpm build` 通过。
2. 键盘：
   - Tab 到画廊卡片，能看到 1px 焦点框；
   - Tab 进入卡片「收藏」按钮，按 Enter 只收藏，不打开查看器、不切换选中；
   - 打开排序菜单，↑/↓ 移动、Esc 关闭且焦点回到「排序」按钮；
   - 任意 Dialog 关闭后，焦点回到打开它的按钮。
3. 对比度脚本核算：`accent-text`、`text-2` 在 `paper`/`surface` 底上 ≥4.5:1（浅色）；深色 `text-3` ≥4.5:1。
4. 窗口拖到约 1000px 宽，顶栏不溢出，筛选组可横滚。
5. 同步完成后出现右下角 Toast，8 秒自动消失，可手动关闭。

## 5. 非目标（本期不做）

- hover 过渡 500ms 的调整（#11，需另行拍板）。
- 其余视图（Authors/Tags/Favorites/在线模式等）向原语的全面迁移。
- README 截图更新（需运行应用另做）。
