# 查看器信息区双方案 · 施工规格

> 依据 `docs/viewer-info-redesign-plan.md`（A~J 全部采纳，K 作者头像下一轮）。
> 共用视觉组件 + 两套独立信息结构。严格执行，不自行改设计。

## A. 共用组件 `src/components/viewer/info/`

### A1. `SectionTitle.tsx`
```tsx
import type { ReactNode } from "react";

/** 分区标题：短横线 + 字距，两套查看器共用 */
export function SectionTitle({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-2">
      <p className="section-title text-micro" style={{ color: "var(--viewer-text-2)" }}>
        {children}
      </p>
      {extra}
    </div>
  );
}
```

### A2. `BadgeRow.tsx`
```tsx
import { Layers } from "lucide-react";

import { Badge } from "../ui";

export interface BadgeRowProps {
  r18?: boolean;
  ai?: boolean;
  gif?: boolean;
  local?: boolean;
  deleted?: boolean;
  pages?: number;
}

/** 徽章行：本地/在线共用，顺序固定 */
export function BadgeRow({ r18, ai, gif, local, deleted, pages }: BadgeRowProps) {
  const showPage = (pages ?? 0) > 1;
  if (!r18 && !ai && !gif && !local && !deleted && !showPage) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {local && <Badge tone="local">本地</Badge>}
      {r18 && <Badge tone="r18">R18</Badge>}
      {ai && <Badge tone="ai">AI</Badge>}
      {gif && <Badge tone="gif">GIF</Badge>}
      {deleted && <Badge tone="deleted">已删除</Badge>}
      {showPage && (
        <Badge tone="page">
          <Layers size={8} />
          {pages}
        </Badge>
      )}
    </div>
  );
}
```

### A3. `TagList.tsx`
```tsx
export interface TagItem {
  key: string;
  label: string;
  title?: string;
}

/** 标签：超过 6 个时限高滚动（隐藏滚动条） */
export function TagList({ tags, onTag }: { tags: TagItem[]; onTag?: (label: string) => void }) {
  if (tags.length === 0) return null;
  const scrollable = tags.length > 6;
  return (
    <div className={scrollable ? "scroll-y-hidden max-h-[116px] overflow-y-auto" : ""}>
      <div className="flex flex-wrap gap-1.5">
        {tags.map((tag) => (
          <button
            key={tag.key}
            type="button"
            className="viewer-chip"
            onClick={() => onTag?.(tag.label)}
            title={tag.title}
          >
            {tag.label}
          </button>
        ))}
      </div>
    </div>
  );
}
```

### A4. `AuthorRow.tsx`
```tsx
import { ChevronRight } from "lucide-react";

interface AuthorRowProps {
  name: string;
  /** 传 undefined 不显示头像；传 null 显示首字母占位 */
  avatar?: string | null;
  onClick?: () => void;
}

/** 作者行：头像（可选）+ 名字 + 可点箭头 */
export function AuthorRow({ name, avatar, onClick }: AuthorRowProps) {
  const inner = (
    <>
      {avatar !== undefined && (
        <span className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-2 text-micro text-text-2">
          {avatar ? (
            <img src={avatar} alt="" className="h-full w-full object-cover" />
          ) : (
            name.slice(0, 1)
          )}
        </span>
      )}
      <span className="text-body" style={{ color: "var(--viewer-text-2)" }}>
        {name}
      </span>
      {onClick && <ChevronRight size={12} className="shrink-0" style={{ color: "var(--viewer-text-2)" }} />}
    </>
  );

  if (!onClick) {
    return <div className="mt-2 flex items-center gap-2">{inner}</div>;
  }
  return (
    <button
      type="button"
      className="mt-2 flex items-center gap-2 self-start text-left transition-opacity duration-200 hover:opacity-70"
      onClick={onClick}
      title={`查看作者「${name}」的作品`}
    >
      {inner}
    </button>
  );
}
```

### A5. `DescBlock.tsx`
```tsx
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";

import { sanitizeRichText } from "../../../lib/richText";

function handleRichLink(event: React.MouseEvent<HTMLDivElement>) {
  const anchor = (event.target as HTMLElement).closest("a");
  if (!anchor) return;
  event.preventDefault();
  const href = anchor.getAttribute("href");
  if (href) openUrl(href).catch(() => undefined);
}

/** 描述：默认 3 行摘要，不足 3 行不显示展开按钮 */
export function DescBlock({ html, color }: { html: string; color?: string }) {
  const [open, setOpen] = useState(false);
  const [canToggle, setCanToggle] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setCanToggle(el.scrollHeight > el.clientHeight + 4);
  }, [html, open]);

  return (
    <>
      <div
        ref={ref}
        className={`viewer-rich ${open ? "" : "line-clamp-3"}`}
        style={{ color: color ?? "var(--viewer-text)" }}
        onClick={handleRichLink}
        // 内容已经过 sanitizeRichText 白名单重建
        dangerouslySetInnerHTML={{ __html: sanitizeRichText(html) }}
      />
      {canToggle && (
        <button
          type="button"
          className="mt-2 flex items-center gap-1 text-micro"
          style={{ color: "var(--viewer-text-2)" }}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          {open ? "收起" : "展开全文"}
        </button>
      )}
    </>
  );
}
```

### A6. `SkeletonInfo.tsx`
```tsx
/** 查看器信息区加载骨架：静态占位，不做动画 */
export function SkeletonInfo() {
  return (
    <div className="flex flex-col gap-3 p-6">
      <div className="h-5 w-4/5 rounded bg-surface-2" />
      <div className="h-5 w-3/5 rounded bg-surface-2" />
      <div className="h-4 w-1/3 rounded bg-surface-2" />
      <div className="mt-2 flex gap-1.5">
        <div className="h-4 w-10 rounded-full bg-surface-2" />
        <div className="h-4 w-10 rounded-full bg-surface-2" />
      </div>
    </div>
  );
}
```

### A7. `index.ts`
桶导出上述 6 个组件。

### A8. `src/styles/global.css` 追加
```css
/* 分区标题的短横线装饰（查看器信息区） */
.section-title::before {
  content: "";
  display: inline-block;
  width: 12px;
  height: 1px;
  margin-right: 6px;
  vertical-align: middle;
  background: var(--color-text-3);
}

/* 纵向滚动容器：可滚动但不显示滚动条 */
.scroll-y-hidden {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.scroll-y-hidden::-webkit-scrollbar {
  display: none;
}
```

## B. 本地查看器 `src/components/viewer/ViewerInfo.tsx` 重构

### B1. Props 增加
```ts
interface ViewerInfoProps {
  // ...现有
  /** 信息栏是否收起（由 Viewer 控制） */
  collapsed?: boolean;
}
```

### B2. 加载态
用 `<SkeletonInfo />` 替代现有「加载中…」的 `<p>`（aside 结构保留）。

### B3. 内容结构（从上到下，逐段）
```tsx
<aside className="flex w-[320px] shrink-0 flex-col border-r ..." style={...}>
  <div className="min-h-0 flex-1 overflow-y-auto p-6">
    {/* 1. 标题 */}
    <h2 className="line-clamp-3 text-subheading leading-snug" title={title} style={{ color: "var(--viewer-text)" }}>
      {title}
    </h2>

    {/* 2. 作者行：无头像（avatar 不传），可点进作者页 */}
    <AuthorRow name={authorName} onClick={detail.author_id !== null ? () => onOpenAuthor(detail.author_id as number, authorName) : undefined} />

    {/* 3. 徽章 */}
    <div className="mt-2">
      <BadgeRow local={detail.pixiv_id < 0} r18={detail.is_r18} ai={detail.ai_type === 2} gif={detail.is_gif} deleted={detail.pixiv_status === "deleted"} pages={detail.page_count} />
    </div>

    {/* 4. 快捷动作：复制链接 / 复制 ID */}
    <div className="mt-2 flex items-center gap-1">
      <IconButton label="复制 Pixiv 链接" onClick={() => copyText(pixivUrl, "链接")}>
        <Link size={14} />
      </IconButton>
      <IconButton label="复制作品 ID" onClick={() => copyText(String(detail.pixiv_id), "作品 ID")}>
        <Copy size={14} />
      </IconButton>
    </div>

    {/* 5. 标签 */}
    {detail.tags.length > 0 && (
      <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
        <SectionTitle extra={<span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>共 {detail.tags.length} 个</span>}>标签</SectionTitle>
        <TagList
          tags={detail.tags.map((tag) => ({ key: String(tag.id), label: tag.translated_name ?? tag.name, title: `查看 #${tag.translated_name ?? tag.name} 的作品` }))}
          onTag={onOpenTag}
        />
      </section>
    )}

    {/* 6. 所在本地收藏（保留现有 Section 结构，标题换 SectionTitle） */}
    {/* 7. 描述 */}
    {detail.description && (
      <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
        <SectionTitle>描述</SectionTitle>
        <DescBlock html={detail.description} />
      </section>
    )}

    {/* 8. 作品 */}
    <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
      <SectionTitle>作品</SectionTitle>
      <div className="flex flex-col gap-1">
        <MetaRow label="页数" value={String(detail.page_count)} />
        <MetaRow label="尺寸" value={detail.width && detail.height ? `${detail.width}×${detail.height}` : "—"} />
        <MetaRow label="发布" value={formatDate(detail.create_date)} title={formatDateTime(detail.create_date)} />
      </div>
    </section>

    {/* 9. 本地：状态 + 更多信息折叠 */}
    <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
      <SectionTitle>本地</SectionTitle>
      <div className="flex flex-col gap-1">
        <MetaRow label="状态" value={detail.pixiv_status === "deleted" ? "已删除" : "正常"} />
      </div>
      <button type="button" className="mt-2 flex items-center gap-1 text-micro" style={{ color: "var(--viewer-text-2)" }} onClick={() => setMoreOpen((v) => !v)}>
        {moreOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        {moreOpen ? "收起更多信息" : "更多信息"}
      </button>
      {moreOpen && (
        <div className="mt-1 flex flex-col gap-1">
          <MetaRow label="首次扫描" value={formatDate(detail.first_seen)} title={formatDateTime(detail.first_seen)} />
          <MetaRow label="最后同步" value={formatDate(detail.last_synced)} title={formatDateTime(detail.last_synced)} />
        </div>
      )}
      {detail.sync_error && <p className="mt-1 text-micro" style={{ color: "var(--color-danger)" }} title={detail.sync_error}>{detail.sync_error}</p>}
    </section>
  </div>

  {/* 底部操作条：完全保持现状（收藏 / 安全模式 / 文件夹 / 删除） */}
</aside>
```

补充实现：
- 需要 `import { Copy, Link } from "lucide-react"`（`Link` 图标若冲突可改名 `Link2`）；
- `pixivUrl = detail.pixiv_id > 0 ? \`https://www.pixiv.net/artworks/${detail.pixiv_id}\` : ""`；
- `copyText` 工具（文件内局部函数即可）：
  ```ts
  const copyText = (text: string, label: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text)
      .then(() => useUi.getState().pushToast({ title: `${label}已复制`, tone: "info" }))
      .catch(() => useUi.getState().pushToast({ title: "复制失败", tone: "error" }));
  };
  ```
- 本地文件（pixiv_id<0）时隐藏复制链接按钮，仅保留复制 ID；
- 新增 `const [moreOpen, setMoreOpen] = useState(false);`
- 删除文件内原 `Section` 组件（改用 `SectionTitle` 包裹 section），保留 `MetaRow`、`formatDate`、`formatDateTime`；
- 删除原 `Chip`（标签改用 `TagList`；本地收藏夹仍用 `viewer-chip` 内联按钮，可保留一个局部 Chip 组件供收藏夹用）。

### B4. `src/components/viewer/Viewer.tsx` 增加信息栏收起
- 新增 `const [infoCollapsed, setInfoCollapsed] = useState(false);`
- `<ViewerInfo ... collapsed={infoCollapsed} />`；
- 顶部工具栏（返回按钮那一行）右侧加：
  ```tsx
  <IconButton
    className="ml-auto"
    label={infoCollapsed ? "展开信息栏" : "收起信息栏"}
    onClick={() => setInfoCollapsed((value) => !value)}
  >
    {infoCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
  </IconButton>
  ```
- `ViewerInfo` 的 aside 宽度改 `style={{ width: collapsed ? 0 : "var(--viewer-info-w)" }}` + `overflow-hidden`，其余 `shrink-0` 保留；收起时 `border-r` 也应隐藏（`collapsed && "border-r-0"`）。

## C. 在线查看器 `src/components/online/OnlineViewer.tsx` 重构

### C1. 布局改为「内容区 + 底部固定条」
```tsx
<aside className="flex w-[360px] shrink-0 flex-col border-r" style={{ background: "var(--viewer-panel)", borderColor: "var(--viewer-line)" }}>
  <div className="min-h-0 flex-1 overflow-y-auto p-6">
    {/* 标题 + 关闭 */}
    <div className="flex items-start justify-between gap-3">
      <p className="line-clamp-3 text-subheading" title={detail?.title ?? item.title} style={{ color: "var(--viewer-text)" }}>
        {detail?.title ?? item.title}
      </p>
      <IconButton className="shrink-0" label="关闭（Esc）" onClick={close}>
        <X size={16} />
      </IconButton>
    </div>

    {/* 作者行（有头像） */}
    <AuthorRow name={authorName} avatar={authorAvatar} onClick={() => openAuthor(authorId, authorName)} />

    {/* 徽章 */}
    <div className="mt-2">
      <BadgeRow r18={item.is_r18} ai={item.ai_type === 2} gif={item.is_ugoira} pages={pageCount} />
    </div>

    {/* 数据块 */}
    <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
      <SectionTitle>Pixiv 数据</SectionTitle>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="text-subheading" style={{ color: "var(--viewer-text)" }}>{item.total_bookmarks.toLocaleString("en-US")}</p>
          <p className="text-micro" style={{ color: "var(--viewer-text-2)" }}>收藏</p>
        </div>
        <div>
          <p className="text-subheading" style={{ color: "var(--viewer-text)" }}>{item.total_view.toLocaleString("en-US")}</p>
          <p className="text-micro" style={{ color: "var(--viewer-text-2)" }}>浏览</p>
        </div>
      </div>
    </section>

    {/* 标签：可点搜索 */}
    {tags.length > 0 && (
      <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
        <SectionTitle extra={<span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>共 {tags.length} 个</span>}>标签</SectionTitle>
        <TagList
          tags={tags.map((tag) => ({ key: tag.name, label: tag.translated_name ?? tag.name, title: `搜索 #${tag.name}` }))}
          onTag={(name) => { close(); submitOnlineQuery(name); }}
        />
      </section>
    )}

    {/* 描述 */}
    {detail?.description && (
      <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
        <SectionTitle>描述</SectionTitle>
        <DescBlock html={detail.description} color="var(--viewer-text-2)" />
      </section>
    )}

    {error && <p className="mt-2 text-micro text-danger">{error}</p>}
  </div>

  {/* 底部固定条：右下角三个图标按钮 */}
  <div className="flex shrink-0 items-center gap-2 border-t px-6 py-4" style={{ borderColor: "var(--viewer-line)" }}>
    {downloadTask?.status === "running" && <span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>下载中…</span>}
    {downloadTask?.status === "done" && <span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>已入库</span>}
    {downloadTask?.status === "failed" && <span className="text-micro text-danger">{downloadTask.message}</span>}
    <div className="ml-auto flex items-center gap-2">
      <IconButton
        label={isBookmarked ? "已收藏（F）" : "收藏（F）"}
        active={isBookmarked}
        disabled={busy}
        onClick={() => void toggleBookmark()}
      >
        <Bookmark size={16} fill={isBookmarked ? "currentColor" : "none"} />
      </IconButton>
      <IconButton
        label={downloadTask?.status === "done" ? "已入库" : downloadTask?.status === "running" ? "下载中…" : "下载到本地"}
        disabled={downloadTask?.status === "running" || downloadTask?.status === "done"}
        onClick={() => downloadOnlineIllust(item)}
      >
        <Download size={16} />
      </IconButton>
      <IconButton label="在浏览器打开" onClick={() => openIllustPage(item.illust_id)}>
        <ExternalLink size={16} />
      </IconButton>
    </div>
  </div>
</aside>
```

### C2. 需要的 import / store
- 图标：`Bookmark, Download, ExternalLink, X`（移除不再使用的 `Button`，保留 `IconButton`）；
- `AuthorAvatar` 局部组件可删除（由 `AuthorRow` 的 avatar 替代）；
- `submitOnlineQuery` 从 `useUi` 取：`const submitOnlineQuery = useUi((state) => state.submitOnlineQuery);`
- 共用组件从 `../viewer/info` 引入。

### C3. 保留不动
- 键盘交互（Esc/F/←→/+/-）；
- `ViewerImage` 与翻页、`downloadOnlineIllust`、`openIllustPage`、`toggleBookmark`；
- `downloadTask` 状态读取逻辑。

## D. 验收

1. `pnpm build` 通过。
2. 本地查看器：
   - 标题 20px 且超长 3 行截断；
   - 作者行有 `›` 且可点；
   - 徽章含页数；
   - 复制链接/复制 ID 可用并 Toast（无剪贴板权限时显示复制失败）；
   - 标签超 6 个时内部滚动，标题右侧有「共 N 个」；
   - 描述默认 3 行 + 展开；
   - 元信息只剩「作品」3 行 + 「本地」状态 1 行；首次扫描/最后同步在「更多信息」内；
   - 顶部工具栏可收起/展开信息栏，收起后图片区变宽；
   - 底部操作条功能不变。
3. 在线查看器：
   - 标题 20px/3 行；
   - 徽章行出现；
   - Pixiv 数据块两列大数字（千分位）；
   - 标签可点 → 关闭查看器并切到搜索页搜该标签；
   - 描述 3 行摘要；
   - 底部固定条右下角三个图标按钮（收藏/下载/浏览器），收藏态填充 + 强调色，下载态文案与禁用正确；
   - 关闭、F、←→、+/- 快捷键不变。
4. `grep -rn "text-heading" src/components/viewer/ViewerInfo.tsx src/components/online/OnlineViewer.tsx` 应为 0（标题已降级）。
5. 无新增颜色字面量（`var(--...)` 除外）；不改 `ViewerImage`、不改后端。

## E. 非目标
- 本地作者头像（P1，下一轮）。
- 在线查看器信息栏收起。
- 在线查看器本地元信息/收藏夹/删除。
