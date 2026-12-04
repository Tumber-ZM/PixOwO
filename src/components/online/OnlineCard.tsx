import { Bookmark, Download, Layers, RotateCw } from "lucide-react";
import { memo, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { downloadOnlineIllust } from "../../lib/onlineDownload";
import { useOnlineImage } from "../../lib/onlineImage";
import { CMD, call, isAppError } from "../../lib/ipc";
import { muteTag, muteUser } from "../../lib/mute";
import { openIllustPage } from "../../lib/pixivWeb";
import type { OnlineDetail, OnlineIllust } from "../../types/ipc";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { Dialog } from "../dialog/Dialog";
import { TriButton } from "../ui";
import { useOnlineAuth } from "./OnlineAuth";

interface OnlineCardProps {
  item: OnlineIllust;
  onOpen: (item: OnlineIllust) => void;
  onBookmark: (item: OnlineIllust) => void;
  bookmarked: boolean;
  resolveOriginal?: boolean;
}

/**
 * 在线作品卡片：延续本地瀑布流卡片的视觉（`.wall-tile`），
 * 图片按原始比例铺满，悬停浮出标题与快捷操作。
 */
function OnlineCardView({ item, onOpen, onBookmark, bookmarked, resolveOriginal }: OnlineCardProps) {
  const { previewQuality } = useOnlineAuth();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [tagPicker, setTagPicker] = useState(false);
  const [mutedHere, setMutedHere] = useState<ReadonlySet<string>>(new Set());
  const [muteError, setMuteError] = useState<string | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const [resolvedOriginal, setResolvedOriginal] = useState<string | null>(null);
  const needsOriginal = resolveOriginal && previewQuality === "original" && !item.url_original;

  useEffect(() => {
    const card = cardRef.current;
    if (!card || !needsOriginal || resolvedOriginal !== null) return;

    let cancelled = false;
    // 发现列表的原图地址可从详情补齐，只在原图档的卡片进入视口时请求。
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      call<OnlineDetail>(CMD.onlineIllustDetail, { illustId: item.illust_id }).then(
        (detail) => {
          if (!cancelled) setResolvedOriginal(detail.original_urls[0] ?? "");
        },
        () => {
          if (!cancelled) setResolvedOriginal("");
        },
      );
    });
    observer.observe(card);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [item.illust_id, needsOriginal, resolvedOriginal]);

  const fallback = item.url_medium || item.url_square;
  const large = item.url_large || fallback;
  let preferred: string | null = previewQuality === "large" ? large : fallback;
  if (previewQuality === "original") {
    preferred = needsOriginal && resolvedOriginal === null
      ? null
      : item.url_original || resolvedOriginal || large;
  }
  const { src, error: imageError, retry, handleImageError } = useOnlineImage(preferred);
  // 宽高比来自接口元数据；拿不到就不锁比例，让图片自然撑开一次
  const lockRatio = item.width > 0 && item.height > 0;
  const ratio = lockRatio ? item.width / item.height : 3 / 4;



  const stop = (event: MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    event.preventDefault();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(item);
    }
  };

  const fail = (reason: unknown) => {
    setMuteError(isAppError(reason) ? reason.message : String(reason));
  };

  const menuItems: MenuItem[] = [
    { label: "打开", onSelect: () => onOpen(item) },
    {
      label: bookmarked ? "取消收藏" : "收藏",
      onSelect: () => onBookmark(item),
    },
    { label: "下载到本地库", onSelect: () => downloadOnlineIllust(item) },
    {
      label: "屏蔽该作者",
      danger: true,
      separatorBefore: true,
      onSelect: () => {
        void muteUser(item.user_id, item.user_name).catch(fail);
      },
    },
    {
      label: "屏蔽标签…",
      danger: true,
      onSelect: () => setTagPicker(true),
    },
    { label: "在浏览器打开", separatorBefore: true, onSelect: () => openIllustPage(item.illust_id) },
    {
      label: "复制作品链接",
      onSelect: () => {
        void navigator.clipboard
          ?.writeText(`https://www.pixiv.net/artworks/${item.illust_id}`)
          .catch(() => undefined);
      },
    },
  ];

  return (
    <>
      <div
        ref={cardRef}
        className="wall-tile overflow-hidden"
        role="button"
        tabIndex={0}
        title={item.title || `Pixiv ${item.illust_id}`}
        style={lockRatio ? { aspectRatio: String(ratio) } : undefined}
        onClick={() => onOpen(item)}
        onKeyDown={handleKeyDown}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        {src ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onError={handleImageError}
            // 淡入交给 CSS 动画：用 state 控制 opacity 时，缓存命中的图
            // 会在 onLoad 之后才被 effect 置回 0，永远不显示
            className="online-tile-img"
            // 内联样式压过 `.wall-tile img { height:auto }`：
            // 盒子尺寸在加载前后不变，列高就不会被图片撑得抖一下
            style={
              lockRatio
                ? {
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                  }
                : {
                    // 没有宽高元数据时只能让图片自己撑开，此时不锁盒子尺寸
                    display: "block",
                    width: "100%",
                    height: "auto",
                  }
            }
          />
        ) : imageError ? (
          <button
            type="button"
            className={`wall-tile-placeholder border-0 bg-transparent p-0 ${lockRatio ? "absolute inset-0" : ""}`}
            style={lockRatio ? undefined : { aspectRatio: String(ratio) }}
            title="图片加载失败，点击重试"
            aria-label="图片加载失败，点击重试"
            onClick={(event) => {
              stop(event);
              retry();
            }}
          >
            <RotateCw size={14} className="text-text-3" />
          </button>
        ) : (
          <span
            className={`wall-tile-placeholder ${lockRatio ? "absolute inset-0" : ""}`}
            style={lockRatio ? undefined : { aspectRatio: String(ratio) }}
          />
        )}

        <div className="absolute left-1.5 top-1.5 flex flex-wrap gap-1">
          {item.is_r18 && <span className="badge badge-r18">R18</span>}
          {item.ai_type === 2 && <span className="badge badge-ai">AI</span>}
          {item.is_ugoira && <span className="badge badge-gif">GIF</span>}
          {item.page_count > 1 && (
            <span className="badge badge-page">
              <Layers size={8} />
              {item.page_count}
            </span>
          )}
        </div>

        <div className="wall-actions absolute right-1.5 top-1.5 z-[2] flex gap-1.5">
          <button
            type="button"
            className="wall-action"
            title={bookmarked ? "取消收藏" : "收藏"}
            aria-label={bookmarked ? "取消收藏" : "收藏"}
            style={
              bookmarked
                ? { color: "var(--color-accent)", borderColor: "var(--color-accent)" }
                : undefined
            }
            onClick={(event) => {
              stop(event);
              onBookmark(item);
            }}
          >
            <Bookmark size={11} fill={bookmarked ? "currentColor" : "none"} />
          </button>

          <button
            type="button"
            className="wall-action"
            title="下载到本地库"
            aria-label="下载到本地库"
            onClick={(event) => {
              stop(event);
              downloadOnlineIllust(item);
            }}
          >
            <Download size={11} />
          </button>
        </div>

        <div className="online-tile-caption">
          <span className="truncate-1 text-label">{item.title || `Pixiv ${item.illust_id}`}</span>
          <span className="flex items-center gap-2 text-micro opacity-80">
            <span className="truncate-1 flex-1">{item.user_name}</span>
            <span className="shrink-0">{item.total_bookmarks}</span>
          </span>
        </div>
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      )}

      <Dialog
        open={tagPicker}
        title="屏蔽标签"
        confirmLabel="完成"
        onConfirm={() => setTagPicker(false)}
        onCancel={() => setTagPicker(false)}
      >
        <div className="flex flex-col gap-3">
          <p className="text-micro text-text-2">
            屏蔽后，带这个标签的作品不再出现在在线列表里（本地画廊不受影响）。点一下即生效。
          </p>
          <div className="flex flex-wrap gap-2">
            {item.tags.map((tag) => (
              <TriButton
                key={tag}
                active={mutedHere.has(tag)}
                disabled={mutedHere.has(tag)}
                onClick={() => {
                  setMutedHere((previous) => new Set(previous).add(tag));
                  void muteTag(tag).catch((reason) => {
                    setMutedHere((previous) => {
                      const next = new Set(previous);
                      next.delete(tag);
                      return next;
                    });
                    fail(reason);
                  });
                }}
              >
                {tag}
              </TriButton>
            ))}
          </div>
          {muteError && <p className="text-micro text-danger">{muteError}</p>}
        </div>
      </Dialog>
    </>
  );
}

/**
 * 默认浅比较：回调 prop 变化时正常重渲染；父级 OnlineGrid 已用 ref 包装回调，
 * 追加分页时引用稳定，已有卡片仍会命中缓存。
 */
export const OnlineCard = memo(OnlineCardView);