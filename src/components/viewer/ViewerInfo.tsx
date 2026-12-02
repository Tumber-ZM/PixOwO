import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Copy, FolderOpen, Link, Lock, Star, Trash2 } from "lucide-react";

import { CMD, call } from "../../lib/ipc";
import { useUi } from "../../stores/ui";
import type { ArtworkDetail, FavoriteRef } from "../../types/ipc";
import { Button, IconButton } from "../ui";
import { AuthorRow, BadgeRow, DescBlock, SectionTitle, SkeletonInfo, TagList } from "./info";

interface ViewerInfoProps {
  detail: ArtworkDetail | null;
  onFavorite: () => void;
  onDelete: () => void;
  onOpenTag: (name: string) => void;
  onOpenFavorite: (favorite: FavoriteRef) => void;
  /** 点击作者名跳到作者页 */
  onOpenAuthor: (authorId: number, name: string) => void;
  /** 信息栏是否收起（由 Viewer 控制） */
  collapsed?: boolean;
}

function formatDate(raw: string | null): string {
  if (!raw) return "—";
  return raw.replace("T", " ").slice(0, 10);
}

/** 完整时间戳：只作为列表项的 title，不占版面 */
function formatDateTime(raw: string | null): string | undefined {
  if (!raw) return undefined;
  return raw.replace("T", " ").slice(0, 19);
}

function MetaRow({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="shrink-0 text-label" style={{ color: "var(--viewer-text-2)" }}>
        {label}
      </span>
      <span
        className="truncate-1 text-right text-label"
        style={{ color: "var(--viewer-text)" }}
        title={title}
      >
        {value}
      </span>
    </div>
  );
}

/** 本地收藏夹按钮：标签已交给 TagList，这里只保留收藏夹用的 chip */
function Chip({
  children,
  onClick,
  title,
}: {
  children: ReactNode;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button type="button" className="viewer-chip" onClick={onClick} title={title}>
      {children}
    </button>
  );
}

/** 查看器左栏：320px，可滚动，底部操作固定（`06-界面规格.md` §8）。 */
export function ViewerInfo({
  detail,
  onFavorite,
  onDelete,
  onOpenTag,
  onOpenFavorite,
  onOpenAuthor,
  collapsed = false,
}: ViewerInfoProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const safeMode = useUi((state) => state.safeMode);
  const toggleSafeMode = useUi((state) => state.toggleSafeMode);

  const asideClass = `flex shrink-0 flex-col border-r ${collapsed ? "border-r-0" : ""}`;
  const asideStyle = {
    width: collapsed ? 0 : "var(--viewer-info-w)",
    overflow: "hidden",
    background: "var(--viewer-panel)",
    borderColor: "var(--viewer-line)",
  };

  if (!detail) {
    return (
      <aside className={asideClass} style={asideStyle}>
        <SkeletonInfo />
      </aside>
    );
  }

  const title = detail.title ?? `Pixiv ${detail.pixiv_id}`;
  const authorName = detail.author_name ?? "未知作者";
  const isFaved = detail.favorites.length > 0;
  const sourcePath = detail.images[0]?.path ?? detail.local_path ?? null;
  const pixivUrl =
    detail.pixiv_id > 0 ? `https://www.pixiv.net/artworks/${detail.pixiv_id}` : "";

  const copyText = (text: string, label: string) => {
    if (!text) return;
    navigator.clipboard
      ?.writeText(text)
      .then(() => useUi.getState().pushToast({ title: `${label}已复制`, tone: "info" }))
      .catch(() => useUi.getState().pushToast({ title: "复制失败", tone: "error" }));
  };

  return (
    <aside className={asideClass} style={asideStyle}>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {/* 标题 */}
        <h2
          className="line-clamp-3 text-subheading leading-snug"
          title={title}
          style={{ color: "var(--viewer-text)" }}
        >
          {title}
        </h2>

        {/* 作者行：无头像（P1 补），可点进作者页 */}
        <AuthorRow
          name={authorName}
          onClick={
            detail.author_id !== null
              ? () => onOpenAuthor(detail.author_id as number, authorName)
              : undefined
          }
        />

        {/* 徽章 */}
        <div className="mt-2">
          <BadgeRow
            local={detail.pixiv_id < 0}
            r18={detail.is_r18}
            ai={detail.ai_type === 2}
            gif={detail.is_gif}
            deleted={detail.pixiv_status === "deleted"}
            pages={detail.page_count}
          />
        </div>

        {/* 快捷动作：复制链接 / 复制 ID */}
        <div className="mt-2 flex items-center gap-1">
          {pixivUrl && (
            <IconButton label="复制 Pixiv 链接" onClick={() => copyText(pixivUrl, "链接")}>
              <Link size={14} />
            </IconButton>
          )}
          <IconButton
            label="复制作品 ID"
            onClick={() => copyText(String(detail.pixiv_id), "作品 ID")}
          >
            <Copy size={14} />
          </IconButton>
        </div>

        {/* 标签 */}
        {detail.tags.length > 0 && (
          <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
            <SectionTitle
              extra={
                <span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>
                  共 {detail.tags.length} 个
                </span>
              }
            >
              标签
            </SectionTitle>
            <TagList
              tags={detail.tags.map((tag) => ({
                key: String(tag.id),
                label: tag.translated_name ?? tag.name,
                title: `查看 #${tag.translated_name ?? tag.name} 的作品`,
              }))}
              onTag={(label) => {
                // 列表里显示翻译名，跳转仍要用原始日文标签名查库
                const tag = detail.tags.find(
                  (item) => (item.translated_name ?? item.name) === label,
                );
                onOpenTag(tag?.name ?? label);
              }}
            />
          </section>
        )}

        {/* 所在本地收藏 */}
        {detail.favorites.length > 0 && (
          <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
            <SectionTitle>所在本地收藏</SectionTitle>
            <div className="flex flex-wrap gap-1.5">
              {detail.favorites.map((favorite) => (
                <Chip
                  key={favorite.id}
                  onClick={() => onOpenFavorite(favorite)}
                  title={`打开本地收藏「${favorite.name}」`}
                >
                  {favorite.name}
                </Chip>
              ))}
            </div>
          </section>
        )}

        {/* 描述 */}
        {detail.description && (
          <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
            <SectionTitle>描述</SectionTitle>
            <DescBlock html={detail.description} />
          </section>
        )}

        {/* 作品 */}
        <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
          <SectionTitle>作品</SectionTitle>
          <div className="flex flex-col gap-1">
            <MetaRow label="页数" value={String(detail.page_count)} />
            <MetaRow
              label="尺寸"
              value={detail.width && detail.height ? `${detail.width}×${detail.height}` : "—"}
            />
            <MetaRow
              label="发布"
              value={formatDate(detail.create_date)}
              title={formatDateTime(detail.create_date)}
            />
          </div>
        </section>

        {/* 本地：状态 + 更多信息折叠 */}
        <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
          <SectionTitle>本地</SectionTitle>
          <div className="flex flex-col gap-1">
            <MetaRow
              label="状态"
              value={detail.pixiv_status === "deleted" ? "已删除" : "正常"}
            />
          </div>
          <button
            type="button"
            className="mt-2 flex items-center gap-1 text-micro"
            style={{ color: "var(--viewer-text-2)" }}
            onClick={() => setMoreOpen((value) => !value)}
          >
            {moreOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {moreOpen ? "收起更多信息" : "更多信息"}
          </button>
          {moreOpen && (
            <div className="mt-1 flex flex-col gap-1">
              <MetaRow
                label="首次扫描"
                value={formatDate(detail.first_seen)}
                title={formatDateTime(detail.first_seen)}
              />
              <MetaRow
                label="最后同步"
                value={formatDate(detail.last_synced)}
                title={formatDateTime(detail.last_synced)}
              />
            </div>
          )}
          {detail.sync_error && (
            <p
              className="mt-1 text-micro"
              style={{ color: "var(--color-danger)" }}
              title={detail.sync_error}
            >
              {detail.sync_error}
            </p>
          )}
        </section>
      </div>

      <div
        className="flex shrink-0 items-center gap-2 border-t px-6 py-4"
        style={{ borderColor: "var(--viewer-line)" }}
      >
        <Button
          icon={<Star size={14} fill={isFaved ? "currentColor" : "none"} />}
          variant={isFaved ? "outline" : "primary"}
          style={
            isFaved
              ? {
                  color: "var(--color-accent-text)",
                  borderColor: "var(--color-accent)",
                }
              : undefined
          }
          onClick={onFavorite}
          title={isFaved ? "已收藏，点击管理所属本地收藏" : "收藏（F）"}
        >
          {isFaved ? "已收藏" : "收藏"}
        </Button>
        <IconButton
          className="ml-auto"
          active={safeMode}
          label={safeMode ? "关闭安全模式" : "开启安全模式（模糊所有图片）"}
          style={{ color: safeMode ? "var(--color-accent)" : "var(--viewer-text-2)" }}
          onClick={toggleSafeMode}
        >
          <Lock size={14} />
        </IconButton>
        <IconButton
          label={sourcePath ? "在文件夹中定位" : "该作品没有本地文件"}
          style={{ color: "var(--viewer-text-2)" }}
          disabled={!sourcePath}
          onClick={() => {
            if (!sourcePath) return;
            call(CMD.openInFolder, { path: sourcePath }).catch(() => undefined);
          }}
        >
          <FolderOpen size={14} />
        </IconButton>
        <IconButton label="删除作品" danger onClick={onDelete}>
          <Trash2 size={14} />
        </IconButton>
      </div>
    </aside>
  );
}