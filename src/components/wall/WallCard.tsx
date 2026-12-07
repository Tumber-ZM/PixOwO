import { Check, RotateCw } from "lucide-react";
import type { MouseEventHandler, ReactNode, Ref } from "react";

import type { Layout } from "../../stores/ui";
import { BadgeRow, type BadgeRowProps } from "../viewer/info";

interface WallCardProps {
  cardRef?: Ref<HTMLDivElement>;
  layout: Layout;
  title: string;
  author: string;
  stats?: ReactNode;
  src: string | null;
  aspectRatio?: number;
  onImageError?: () => void;
  onRetryImage?: () => void;
  badges: BadgeRowProps;
  actions?: ReactNode;
  selected?: boolean;
  onSelect?: () => void;
  onOpen?: () => void;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
}

export function WallCard({
  cardRef, layout, title, author, stats, src, aspectRatio, onImageError, onRetryImage,
  badges, actions, selected = false, onSelect, onOpen, onContextMenu,
}: WallCardProps) {
  const grid = layout === "grid";
  const reserved = grid || aspectRatio !== undefined;
  const meta = (
    <span className="flex items-center gap-2 text-micro">
      <span className="truncate-1 flex-1">{author}</span>
      {stats && <span className="shrink-0">{stats}</span>}
    </span>
  );
  const media = (
    <>
      {src ? (
        <img
          src={src}
          data-r18={badges.r18 || undefined}
          alt=""
          loading="lazy"
          decoding="async"
          onError={onImageError}
          className={onImageError ? "online-tile-img" : undefined}
          style={reserved ? { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" } : undefined}
        />
      ) : onRetryImage ? (
        <button
          type="button"
          className={`wall-tile-placeholder border-0 bg-transparent p-0 ${reserved ? "absolute inset-0 h-full" : ""}`}
          aria-label="图片加载失败，点击重试"
          title="图片加载失败，点击重试"
          onClick={(event) => {
            event.stopPropagation();
            onRetryImage();
          }}
        >
          <RotateCw size={14} />
        </button>
      ) : (
        <span className={`wall-tile-placeholder ${reserved ? "absolute inset-0 h-full" : ""}`}>
          {onImageError ? null : "无缩略图"}
        </span>
      )}
      <BadgeRow {...badges} className="absolute left-1.5 top-1.5 gap-1" />
      {(actions || onSelect) && (
        <div className="absolute right-1.5 top-1.5 z-[2] flex items-center gap-1.5">
          {actions && <div className="wall-actions flex gap-1.5">{actions}</div>}
          {onSelect && (
            <button
              type="button"
              className="wall-check"
              data-checked={selected}
              role="checkbox"
              aria-checked={selected}
              aria-label="选择此作品"
              onClick={(event) => {
                event.stopPropagation();
                onSelect();
              }}
            >
              {selected && <Check size={12} />}
            </button>
          )}
        </div>
      )}
    </>
  );

  return (
    <div
      ref={cardRef}
      className={grid ? "wall-card" : "wall-tile"}
      style={!grid && aspectRatio !== undefined ? { aspectRatio } : undefined}
      role="button"
      tabIndex={0}
      title={title}
      aria-label={title}
      data-selected={selected}
      onContextMenu={onContextMenu}
      onClick={(event) => {
        if (onSelect && (event.ctrlKey || event.metaKey)) onSelect();
        else onOpen?.();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        if (event.key === " " && onSelect) onSelect();
        else onOpen?.();
      }}
    >
      {grid ? (
        <>
          <div className="relative aspect-square overflow-hidden rounded-thumb bg-surface-2">{media}</div>
          <div className="mt-2.5">
            <p className="truncate-1 text-label text-text">{title}</p>
            <div className="text-text-2">{meta}</div>
          </div>
        </>
      ) : (
        <>
          {media}
          <div className="wall-tile-title">
            <div className="truncate-1">{title}</div>
            {stats && meta}
          </div>
        </>
      )}
    </div>
  );
}

export function WallAction({ label, active, danger, onClick, children }: {
  label: string;
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={danger ? "wall-action wall-action-danger" : "wall-action"}
      title={label}
      aria-label={label}
      style={active ? { color: "var(--color-accent-text)", borderColor: "var(--color-accent)" } : undefined}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {children}
    </button>
  );
}
