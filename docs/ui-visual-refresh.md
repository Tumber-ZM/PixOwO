# PixOwO 视觉升级与设置页重设计 · 方案（待拍板）

> 定位：延续「日系清新 + 纸面分层」的基调，解决当前"线框感太重、控件层级弱、设置页像一列灰字"的问题。
> 本文档是设计方案；确认后才进入施工，施工规格会另出（沿用 ui-primitives.md 的精确度）。

## 1. 现状诊断

### 按钮/控件为什么不美观
- `.btn` 透明底 + `rgba(212,212,207,.30)` 淡边框 + 300 细字重：可点击感弱，主次操作长得一样。
- 所有操作都是"描边幽灵按钮"，没有实心主按钮，视觉没有落点（保存、收藏、扫描都不突出）。
- `.tri-btn` / `.line-input` 只有下边框：密集排布时对齐弱、像草稿；原生 `select` 箭头与整体风格脱节。
- hover 反馈 500ms，操作手感"肉"。
- 浮层（菜单/Toast/Dialog）与纸面同属无阴影 + 淡边框，层级拉不开。

### 设置页为什么不美观
- 分组只靠一行 `text-micro text-text-3` 小灰字，无分隔无容器，页面是"一列灰字 + 下划线"。
- 字段一律 label 在上、控件全宽：纵向冗长、密度低；`gap-5/6/7` 混用节奏不统一。
- 布尔用原生 checkbox、下拉用原生 select，控件语言不统一。
- 内容 `max-w-480/520` 靠左，模态 720px 内右侧留白尴尬。
- 单文件 1247 行，布局与逻辑耦合，后续维护困难。

## 2. 视觉语言升级

### 2.1 按钮三级体系（新增 `--color-on-accent`、`--color-border`）

| 层级 | 样式 | 用途 |
| --- | --- | --- |
| Primary | 实心 `accent-text` 底 + `on-accent` 字（浅 `#ffffff` / 深 `#141413`），hover 明度 −6% | 每区域唯一主操作：保存、收藏、扫描开始、确认导入 |
| Secondary（默认） | `surface` 底 + 1px `--color-border`（浅 `rgba(0,0,0,.12)` / 深 `rgba(255,255,255,.14)`），hover `surface-2` | 普通操作，替代现在的 `.btn` |
| Ghost | 无底无边框，hover `surface-2` | 图标按钮、次要文字按钮 |
| Danger | 平时描边 danger；确认破坏性操作用实心 danger + 白字 | 删除 |

- 尺寸：默认高 34px、padding `6px 16px`、圆角 8；顶栏筛选用 small（30px）。
- 字重：按钮/页签文字 400（见 §4 拍板 A）。
- 对比度已核算：浅色 primary 白字 5.19:1；深色 primary 深字 >10:1。
- `.tri-btn` 三态筛选改为 **SegmentedControl** 风格保留按钮形态，但激活态用 `accent-soft` 底 + `accent-text` 字，不再只是边框变色。

### 2.2 输入控件盒式化
- 新增 `.box-input`：`surface` 底 + 1px `--color-border` + 圆角 8 + padding `6px 10px`；
  focus 时边框 `accent-text` + 外侧 2px `accent-soft` 光晕（非阴影）。
- `.line-input` 仅保留在查看器等极少装饰场景；顶栏搜索同步换盒式。
- 新增原语：
  - `Select`：盒式触发 + ChevronDown，弹层复用 Dropdown 菜单与键盘行为；替换全部原生 `<select>`。
  - `Switch`：32×18 圆头开关，开启 `accent-text` 底；替换布尔 checkbox。
  - `NumberField`：盒式输入 + 右侧单位灰字（ms / 张）。
- 深色下输入底用 `surface-2`，与设置卡片 `surface` 拉开层次。

### 2.3 浮层分层（见 §4 拍板 B）
- 新增 `--shadow-pop` 仅用于浮层：Dropdown 弹层、Toast、Dialog、设置模态、右键菜单。
  浅 `0 4px 16px rgba(0,0,0,.08)` / 深 `0 4px 16px rgba(0,0,0,.40)`。
- 卡片、按钮、输入框仍然无阴影。

### 2.4 动效（见 §4 拍板 C）
- `--dur-hover` 500ms → 180ms；`--dur-overlay` 400ms → 240ms。
- reduced-motion 规则不变。这是原清单 #11 的正式提案。

## 3. 设置页重设计

### 3.1 结构
- 模态：720×80vh → **880px × min(84vh, 860px)**；`max-w-[92vw]` 保留。
- 左导航 160 → 184px，每项加图标：
  基础 FolderCog / 网络 Globe / 在线 Images / 屏蔽 Ban / 数据迁移 DatabaseBackup / 关于 Info。
- 右侧标题栏：页签名（subheading）+ 一句话页签描述（micro, text-2）。
- 内容区改为**分组卡片 + 列表行字段**：
  - `SectionCard`：`surface` 底 + 1px `border` + `radius-card` + padding 20；组标题 `text-label` + 可选组描述。
  - `Field` 行：左 label（`text-body`）+ 可选描述（`text-micro text-2`），右控件（宽 200–240px 或自适应）；
    行 min-height 56px，行间 1px `--color-line` 分隔；容器宽 <560px 时自动堆叠为 label 在上。
- 保存栏 sticky 底部：左侧未保存小圆点 +「有未保存修改」，右侧「放弃修改」Ghost +「保存」Primary；
  保存成功复用 Toast。未保存关闭确认逻辑不变。

### 3.2 各页归组
- **基础**：图片目录（输入 + 浏览…，Primary 之外的 Secondary）。
- **网络**：连接（模式 Select / 代理 / 镜像）；账号（token 输入 + 网页登录状态与按钮）；下载（间隔 NumberField / 并发 NumberField，两列）。
- **在线**：画质（列表/详情用 SegmentedControl：中图/大图/原图）；请求（并发/间隔）；缓存（已用量 + 清空 Secondary）。
- **屏蔽**：标签/用户两条"输入 + 添加"行；已有规则用 Chip 列表 + 删除图标。
- **数据迁移**：存储占用一览；操作列表每行「标题 + 描述 + 按钮」（导出/导入/导入旧项目/重新关联），危险操作 Danger 描边。
- **关于**：版本信息 MetaRow 风格；启动检查更新 Switch + 立即检查 Secondary；开源链接。

### 3.3 文件拆分
```
src/components/settings/
  SettingsPanel.tsx        # 壳、页签、保存栏、快照/校验逻辑（<300 行）
  fields.tsx               # Field / SectionCard / 行内布局
  sections/BasicSection.tsx
  sections/NetworkSection.tsx
  sections/OnlineSection.tsx
  sections/PrivacySection.tsx
  sections/DataSection.tsx
  sections/AboutSection.tsx
```
各 section 为受控展示组件，状态仍集中在 SettingsPanel；IPC 调用位置不变。

## 4. 需要拍板（均有推荐，可整体回复"按推荐"）

| # | 决策点 | 推荐 |
| --- | --- | --- |
| A | 引入 Inter 400 字重文件（按钮/页签专用，约 +30KB；中文走系统字 400） | 引入；不引入则按钮维持 300，靠底色分层 |
| B | 浮层允许 `--shadow-pop` 微阴影（修订 tokens"无阴影"规则，仅限浮层） | 允许 |
| C | `--dur-hover` 500→180ms、`--dur-overlay` 400→240ms | 采纳（即原 #11） |
| D | Primary 实心主按钮（accent-text 底） | 采纳；不接受则全部 Secondary，靠边框升级分层 |
| E | 顶栏搜索框同步盒式化 | 采纳 |

## 5. 施工顺序（确认后执行）
1. tokens + 按钮/输入/Select/Switch/SegmentedControl 原语（组件库扩容）。
2. 顶栏 / 查看器 / 侧栏 / 卡片操作迁移到新按钮体系。
3. 设置页按 §3 重构拆分。
4. 审查 + 构建 + 对比度复核；实机验证清单另附。

## 6. 非目标
- 不改画廊网格/瀑布流的卡片本体设计（图片即内容，保持现状）。
- 不改信息架构（侧栏入口、页签划分、字段与 IPC 契约不变）。
- 不引入 UI 框架/依赖；全部基于现有 tokens + Tailwind。
