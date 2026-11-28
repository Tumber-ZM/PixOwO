# PixOwO 视觉升级与设置页重构 · 施工规格

> 依据：`docs/ui-visual-refresh.md`（拍板结论：A~E 全采纳，设置页签改五类）。
> 执行者严格按本规格施工，不改设计、不扩大范围、不引入新依赖；歧义写进任务报告。
> 字体 `src/assets/fonts/Inter-400.woff2` 已就位（fontsource 官方包，latin 子集）。

## 1. tokens 与全局样式

### 1.1 `src/styles/tokens.css`

浅色 `:root` 新增/调整：

| 变量 | 值 |
| --- | --- |
| `--color-on-accent` | `#ffffff` |
| `--color-on-danger` | `#ffffff` |
| `--color-border` | `rgba(0, 0, 0, 0.12)` |
| `--shadow-pop` | `0 4px 16px rgba(0, 0, 0, 0.08)` |
| `--fw-control` | `400` |
| `--dur-hover` | `500ms` → `180ms` |
| `--dur-overlay` | `400ms` → `240ms` |

深色 `[data-theme="dark"]` 新增：

| 变量 | 值 |
| --- | --- |
| `--color-on-accent` | `#141413` |
| `--color-on-danger` | `#141413` |
| `--color-border` | `rgba(255, 255, 255, 0.14)` |
| `--shadow-pop` | `0 4px 16px rgba(0, 0, 0, 0.40)` |

文件头规则注释更新为：字重 200/300（控件 400、角标 400）；阴影仅 `--shadow-pop`，只用于浮层。

### 1.2 `src/styles/global.css`

- 新增 `@font-face`：Inter 400 → `../assets/fonts/Inter-400.woff2`（写法同 200/300）。
- `.btn` 改 Secondary：`background: var(--color-surface)`；`border: 1px solid var(--color-border)`；
  `min-height: 34px`；`padding: 6px 16px`；`font-weight: var(--fw-control)`；
  hover 改 `background: var(--color-surface-2)`（边框不变）。
- 新增 `.btn-primary`：`background: var(--color-accent-text)`；`color: var(--color-on-accent)`；
  `border-color: transparent`；hover `background: color-mix(in srgb, var(--color-accent-text) 92%, #000)`。
- `.btn-danger-solid` 改实心：`background: var(--color-danger)`；`color: var(--color-on-danger)`；
  `border-color: transparent`；hover 用同款 color-mix 92%。`.btn-danger` 描边款保留，字重改 control。
- `.tri-btn`：`border: 1px solid transparent`；背景 transparent；`font-weight: var(--fw-control)`；
  hover `background: var(--color-surface-2)`；`[data-active="true"]` 改
  `background: var(--color-accent-soft); color: var(--color-accent-text)`（不再变边框）。
- `.nav-item` / `.page-btn`：`font-weight: var(--fw-control)`。
- 新增 `.box-input`：`width:100%`；`background: var(--color-surface)`；`border: 1px solid var(--color-border)`；
  `border-radius: var(--radius-input)`；`padding: 6px 10px`；`font-size: var(--text-body)`；
  `:focus`：`outline: 2px solid var(--color-accent-soft); border-color: var(--color-accent-text)`（无 outline:none 之外的残留）。
  深色下背景用 `var(--color-surface-2)`。placeholder 色 `text-3`。
- 新增 `.pop-shadow { box-shadow: var(--shadow-pop); }`。
- 新增开关/分段控件样式：
  - `.switch`：32×18、`border-radius: var(--radius-full)`、相对定位、transition 180ms；
    关闭 `background: var(--color-surface-3)`；开启 `[aria-checked="true"]` `background: var(--color-accent-text)`。
  - `.switch-thumb`：14px 圆、absolute `left:2px; top:2px`、`background: var(--color-surface)`、transition 180ms；
    开启时 `transform: translateX(14px)`。
  - `.seg`：inline-flex、gap 2、padding 2、`background: var(--color-surface-2)`、`border-radius: var(--radius-btn)`。
  - `.seg-item`：padding `4px 12px`、圆角 6、`text-label`、色 `text-2`；hover 色 `text`；
    `[data-active="true"]`：`background: var(--color-surface); color: var(--color-text); font-weight: var(--fw-control)`。
- 统一 `:focus-visible` 规则的选择器列表追加 `.switch`、`.seg-item`。
- `.viewer-rich`、`.wall-*`、`.badge-*` 等其它规则不动。

## 2. 组件库扩容（`src/components/ui/`）

- **Switch.tsx**：`{ checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }`；
  `<button type="button" role="switch" aria-checked aria-label={label} className="switch">` 内含 `.switch-thumb`。
- **Dropdown.tsx 扩展**：新增 `variant?: "tri" | "box"`（默认 tri，现有行为不变）。
  box 时触发按钮用 `.box-input` + 行内 flex 两端布局，右侧 `ChevronDown size={14}`；
  弹层、键盘、fixed 定位、scroll/resize 关闭逻辑完全复用。弹层容器加 `.pop-shadow`。
- **Select.tsx**：`{ value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; ariaLabel: string }`，
  内部渲染 `<Dropdown variant="box" ...>`，label 为当前选项文字。
- **SegmentedControl.tsx**：`{ value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; ariaLabel: string }`；
  容器 `.seg` + `role="group"`，项 `.seg-item` + `data-active` + `aria-pressed`。
- **NumberField.tsx**：`{ value: string; onChange: (v: string) => void; unit?: string; min?: number; step?: number; ariaLabel: string }`；
  容器 relative，`input.box-input` type=number，单位 span 右置 `text-micro text-3`、pointer-events-none。
- **Field.tsx**：`{ label: ReactNode; description?: ReactNode; children: ReactNode }`；
  结构 `.field`：左列（label `text-body` + 可选描述 `text-micro text-2`）右列控件（右对齐、min-w-0）。
  CSS：`.field { display:flex; align-items:center; justify-content:space-between; gap:24px; min-height:56px; padding:12px 0; }`
  `.field + .field { border-top: 1px solid var(--color-line); }`
  `@media (max-width: 760px) { .field { flex-direction:column; align-items:stretch; gap:8px; } }`。
- **SectionCard.tsx**：`{ title: string; description?: string; children: ReactNode }`；
  `border border-line rounded-card bg-surface p-5`，标题 `text-label text-text`，描述 `text-micro text-2 mb-2`。
- **Toast.tsx / Dialog.tsx**：面板加 `.pop-shadow`。
- `index.ts` 导出新组件。

## 3. 现有调用点视觉迁移（非设置页）

- **Dialog.tsx**：确认按钮默认 `btn btn-primary`；`danger` 时 `btn btn-danger-solid`；取消/次要按钮保持 `.btn`。
- **ViewerInfo.tsx** 底部：收藏按钮改 `btn btn-primary`（已收藏态不变：accent-text 字 + accent 边框的描边款，
  即已收藏时用回 `.btn` + 原收藏态内联色；未收藏用 primary）。
- **Topbar.tsx**：搜索 `line-input` 换 `.box-input`；搜索图标保留。排序 Dropdown 维持 tri 变体。
- **ContextMenu.tsx**：`.ctx-menu` 加 `.pop-shadow`。
- 其余视图不动；Sidebar/画廊卡片仅靠全局类自动继承新视觉。

## 4. 设置页重构

### 4.1 页签与壳
- `TABS` 改为五项（顺序固定）：
  | key | 标签 | 图标 | 标题栏描述 |
  | --- | --- | --- | --- |
  | general | 通用 | SlidersHorizontal | 图片目录、外观与启动行为 |
  | network | 网络与账号 | Globe | Pixiv 凭据、连接与请求参数 |
  | browse | 浏览与内容 | Images | 画质、安全模式与屏蔽规则 |
  | storage | 存储与备份 | DatabaseBackup | 占用、缓存与数据包迁移 |
  | about | 关于 | Info | 版本与更新 |
- 模态尺寸：`w-[720px] h-[80vh]` → `w-[880px] h-[min(84vh,860px)] max-w-[92vw]`，面板加 `.pop-shadow`。
- 左导航宽 160 → 184px，项为图标 + 文字的 `.nav-item`；标题栏为页签名 + 描述（`text-micro text-2`）。
- 底部保存栏 sticky：`border-t px-6 py-3 flex items-center`；
  左侧未保存指示（8px 圆点 `bg-accent-text` + `text-micro text-2`「有未保存修改」，无修改时不渲染）；
  右侧「放弃修改」`.btn` +「保存」`btn btn-primary`。
  - 放弃修改：把所有快照字段重置为 `snapshot` 中的值（token 输入框清空即可，不参与快照）。
  - 保存成功：`pushToast({ title: "设置已保存", tone: "info" })`，替换原「已保存」状态提示（如有重复提示则移除旧的）。
  - 未保存关闭确认、保存校验与 IPC 调用不变。

### 4.2 五个 section（全部为受控展示组件，状态集中在壳）
- **GeneralSection**：SectionCard「图片目录」：Field 图片目录 = `.box-input` + 「浏览…」`.btn`；
  SectionCard「外观与启动」：Field 主题（描述「侧栏的主题按钮可快速切换」）= SegmentedControl
  （light 浅色 / dark 深色 / system 跟随系统），用 `useUi` 的 `theme` / `setTheme`（已存在）；
  Field 启动时检查更新 = Switch（checkOnStart）。
- **NetworkSection**：SectionCard「账号」：token 输入 `.box-input`（hasToken 提示保留）+ 网页登录区（原逻辑原按钮换 `.btn`）；
  SectionCard「连接」：Field 连接模式 = Select（直连/指定代理/跟随系统代理）；代理地址（mode=proxy 时显示）、图片镜像 = `.box-input`；
  SectionCard「请求参数」：Field 本地任务请求间隔 = NumberField unit「ms」；Field 本地下载并发 = NumberField unit「张」；
  Field 在线浏览请求间隔 / 在线图片并发同法（描述注明「仅在线模式」）。
- **BrowseSection**：SectionCard「在线画质」：Field 列表画质 = SegmentedControl（medium 中图 / large 大图 / original 原图）；
  Field 详情画质 = SegmentedControl（large 大图 / original 原图）；
  SectionCard「内容显示」：Field 安全模式（描述「模糊所有图片，侧栏可快速切换」）= Switch（safeMode/toggleSafeMode）；
  SectionCard「屏蔽规则」：标签与用户各一条「`.box-input` + 添加 `.btn`」行；
  已有规则 Chip 列表，每个 Chip 带删除 IconButton；mute 相关 IPC 与校验原样搬迁。
- **StorageSection**：SectionCard「存储占用」：DataSizes 各条目 Field 行展示；
  Field 在线图片缓存 = 用量文本 + 「清空缓存」`.btn`（原 clearCache 逻辑）；
  SectionCard「备份与迁移」：导出数据包 / 导入数据包 / 导入旧项目数据 / 重新关联图片路径，
  每项一个 Field（label + 描述 + 右侧 `.btn`，危险项 `btn-danger`）；全部确认框与迁移逻辑原样保留。
- **AboutSection**：SectionCard「关于」：版本等 AppInfo 字段 Field 行；「检查更新」`.btn` + updateMessage；
  项目链接（openUrl）。启动检查更新已挪到 GeneralSection。

### 4.3 文件拆分
```
src/components/settings/
  SettingsPanel.tsx        # 壳、页签、保存栏、快照/校验/IPC（目标 <300 行逻辑可超但 JSX 只留壳）
  sections/GeneralSection.tsx
  sections/NetworkSection.tsx
  sections/BrowseSection.tsx
  sections/StorageSection.tsx
  sections/AboutSection.tsx
```
各 section 接收 value + onChange props；IPC 触发类操作（登录、缓存清空、迁移、检查更新）以回调 props 注入。
不新增全局状态。

## 5. 验收
1. `pnpm build` 通过。
2. 对比度复核：primary（浅 5.19 / 深 >10）、tri-btn 激活（accent-text on accent-soft ≥4.5）、
   seg-item 激活、开关对比度非文字 ≥3:1；出数值。
3. 代码级自查：Select 键盘行为与 Dropdown 一致；Switch 有 role/aria-checked；
   五页签字段无遗漏（对照旧 TABS 全部字段逐项打勾列出）；放弃修改可还原；未保存关闭确认仍在。
4. 无新增颜色字面量（tokens 除外）、无 §6 非目标改动。

## 6. 非目标
- 不改画廊卡片、在线模式组件、ViewerImage。
- 不改字段、校验、IPC 契约与持久化键。
- 不删除 `.line-input` 定义（保留给装饰场景）。
