import { useCallback, useEffect, useRef, useState } from "react";
import { Bookmark, Download, X } from "lucide-react";

import { CMD, call, isAppError } from "../../lib/ipc";
import { downloadOnlineIllust } from "../../lib/onlineDownload";
import { resolveOnlineImage, useOnlineImage } from "../../lib/onlineImage";
import { openIllustPage } from "../../lib/pixivWeb";
import { sanitizeRichText } from "../../lib/richText";
import { useUi } from "../../stores/ui";
import type { OnlineDetail } from "../../types/ipc";
import { ViewerImage, type ViewerImageHandle } from "../viewer/ViewerImage";
import { Button, IconButton } from "../ui";
import { useOnlineAuth } from "./OnlineAuth";

function AuthorAvatar({ url, name }: { url: string | null; name: string }) {
  const { src, handleImageError } = useOnlineImage(url);
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-2 text-micro text-text-2">
      {src ? (
        <img src={src} alt="" className="h-full w-full object-cover" onError={handleImageError} />
      ) : (
        (name.trim().charAt(0) || "?").toUpperCase()
      )}
    </span>
  );
}

/**
 * 在线作品查看器：信息栏 + 大图，翻页、收藏、跳作者。
 *
 * 大图与每页地址走 `online_illust_detail`（列表接口只给首图），
 * 图片经后端缓存后用 asset 协议显示。
 */
export function OnlineViewer() {
  const item = useUi((state) => state.onlineViewer);
  const close = useUi((state) => state.closeOnlineViewer);
  const openAuthor = useUi((state) => state.openOnlineAuthor);
  const openOnlineViewer = useUi((state) => state.openOnlineViewer);
  // 打开查看器的那个分区里的列表：用来切「上一个 / 下一个作品」
  const list = useUi((state) =>
    state.onlineSourceKey ? (state.onlineLists[state.onlineSourceKey] ?? null) : null,
  );
  const onlineBookmarks = useUi((state) => state.onlineBookmarks);
  const setOnlineBookmark = useUi((state) => state.setOnlineBookmark);

  const [detail, setDetail] = useState<OnlineDetail | null>(null);
  const [page, setPage] = useState(0);
  const [bookmarked, setBookmarked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBookmarked = item ? (onlineBookmarks[item.illust_id] ?? bookmarked) : false;

  const index = item && list ? list.findIndex((row) => row.illust_id === item.illust_id) : -1;
  const canPrev = index > 0;
  const canNext = index >= 0 && list !== null && index < list.length - 1;

  const goPrev = useCallback(() => {
    if (index > 0 && list) openOnlineViewer(list[index - 1]);
  }, [index, list, openOnlineViewer]);

  const goNext = useCallback(() => {
    if (list && index >= 0 && index < list.length - 1) openOnlineViewer(list[index + 1]);
  }, [index, list, openOnlineViewer]);

  const imageRef = useRef<ViewerImageHandle>(null);

  // 提前定义：键盘 `f` 要用，不能等渲染到按钮那里才有
  const toggleBookmark = useCallback(async () => {
    if (!item || busy) return;
    const nextBookmarked = !isBookmarked;
    setBusy(true);
    try {
      await call(CMD.onlineSetBookmark, {
        illustId: item.illust_id,
        bookmarked: nextBookmarked,
      });
      setBookmarked(nextBookmarked);
      setOnlineBookmark(item.illust_id, nextBookmarked);
      // 收藏成功且开关打开时，顺带入库一份（下载内部自己去重）
      if (nextBookmarked && useUi.getState().autoDownloadOnBookmark) {
        downloadOnlineIllust({ ...item, is_bookmarked: true });
      }
      setError(null);
    } catch (reason: unknown) {
      setError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }, [item, busy, isBookmarked, setOnlineBookmark]);

  useEffect(() => {
    if (!item) return undefined;
    setPage(0);
    setBookmarked(item.is_bookmarked);
    setDetail(null);
    setError(null);
    let cancelled = false;
    call<OnlineDetail>(CMD.onlineIllustDetail, { illustId: item.illust_id })
      .then((value) => {
        if (!cancelled) setDetail(value);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(isAppError(reason) ? reason.message : String(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  const { detailQuality } = useOnlineAuth();
  // 列表接口偶尔缺 user 字段（尤其是网页 discovery），详情里作者信息更完整
  const authorId = detail?.author_id || item?.user_id || 0;
  const authorName = detail?.author_name || item?.user_name || "";
  const authorAvatar = detail?.author_avatar ?? item?.user_avatar ?? null;
  const pageCount = detail?.page_count ?? item?.page_count ?? 1;
  // 原图数组可能缺页：长度对不上就退回 1200px 那组，避免页码错位
  const urls = detail
    ? detailQuality === "original" && detail.original_urls.length === detail.image_urls.length
      ? detail.original_urls
      : detail.image_urls
    : item
      ? [item.url_large]
      : [];
  const currentUrl = urls[Math.min(page, Math.max(urls.length - 1, 0))] ?? null;
  const currentImage = useOnlineImage(currentUrl);

  // 预取下一页：翻页时不必再等一轮网络
  useEffect(() => {
    if (!detail) return;
    const upcoming = detail.image_urls[page + 1];
    if (upcoming) void resolveOnlineImage(upcoming).catch(() => undefined);
  }, [detail, page]);

  const illustId = item?.illust_id ?? null;
  const downloadTask = useUi((state) =>
    state.onlineDownloads.find((task) => task.illust_id === illustId),
  );

  // 键位与本地查看器一致：Esc 关闭、←/→ 先翻页再换作品、
  // ↑/↓ 与 ,/. 翻页、+/- 缩放、f 收藏
  useEffect(() => {
    if (!item) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
        return;
      }
      if (event.key === "+" || event.key === "=" || event.code === "NumpadAdd") {
        event.preventDefault();
        imageRef.current?.zoomIn();
        return;
      }
      if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract") {
        event.preventDefault();
        imageRef.current?.zoomOut();
        return;
      }
      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          if (page > 0) setPage(page - 1);
          else goPrev();
          break;
        case "ArrowRight":
          event.preventDefault();
          if (page < pageCount - 1) setPage(page + 1);
          else goNext();
          break;
        case "ArrowUp":
        case ",":
          event.preventDefault();
          setPage((current) => Math.max(0, current - 1));
          break;
        case "ArrowDown":
        case ".":
          event.preventDefault();
          setPage((current) => Math.min(pageCount - 1, current + 1));
          break;
        case "f":
        case "F":
          event.preventDefault();
          void toggleBookmark();
          break;
        default:
          break;
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [item, close, goPrev, goNext, page, pageCount, toggleBookmark]);

  if (!item) return null;

  const tags =
    detail?.tags ?? item.tags.map((name) => ({ name, translated_name: null as string | null }));

  return (
    <div
      className="fixed inset-0 z-50 flex"
      data-viewer
      style={{ background: "var(--viewer-bg)" }}
    >
      <aside
        className="flex w-[360px] shrink-0 flex-col gap-5 overflow-y-auto border-r p-6"
        style={{ background: "var(--viewer-panel)", borderColor: "var(--viewer-line)" }}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="text-heading" style={{ color: "var(--viewer-text)" }}>
            {detail?.title ?? item.title}
          </p>
          <IconButton className="shrink-0" label="关闭（Esc）" onClick={close}>
            <X size={16} />
          </IconButton>
        </div>

        <button
          type="button"
          className="flex items-center gap-2 self-start"
          onClick={() => openAuthor(authorId, authorName)}
          title={`查看 ${authorName} 的主页`}
        >
          <AuthorAvatar url={authorAvatar} name={authorName} />
          <span className="text-body" style={{ color: "var(--viewer-text)" }}>
            {authorName}
          </span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={busy}
            onClick={toggleBookmark}
            icon={<Bookmark size={14} fill={isBookmarked ? "currentColor" : "none"} />}
          >
            {isBookmarked ? "已收藏" : "收藏"}
          </Button>
          <Button onClick={() => openIllustPage(item.illust_id)}>
            在浏览器打开
          </Button>
          <Button
            disabled={downloadTask?.status === "running" || downloadTask?.status === "done"}
            onClick={() => downloadOnlineIllust(item)}
            icon={<Download size={14} />}
          >
            {downloadTask?.status === "done"
              ? "已入库"
              : downloadTask?.status === "running"
                ? "下载中…"
                : "下载到本地"}
          </Button>
        </div>

        {downloadTask?.status === "failed" && (
          <p className="text-micro text-danger">{downloadTask.message}</p>
        )}

        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <span
              key={tag.name}
              className="rounded-full border px-2 py-0.5 text-micro"
              style={{ borderColor: "var(--viewer-line)", color: "var(--viewer-text-2)" }}
            >
              {tag.name}
            </span>
          ))}
        </div>

        <p className="text-micro" style={{ color: "var(--viewer-text-2)" }}>
          Pixiv {item.illust_id} · {pageCount} 页 · 收藏 {item.total_bookmarks} · 浏览{" "}
          {item.total_view}
        </p>

        {detail?.description && (
          <div
            className="viewer-rich"
            style={{ color: "var(--viewer-text-2)" }}
            dangerouslySetInnerHTML={{ __html: sanitizeRichText(detail.description) }}
          />
        )}

        {error && <p className="text-micro text-danger">{error}</p>}
      </aside>

      {/* 图片区与本地查看器共用同一套缩放 / 拖拽 / 换作品交互 */}
      <ViewerImage
        ref={imageRef}
        src={currentImage.src}
        loading={!currentImage.src && !currentImage.error && !error}
        onError={currentImage.handleImageError}
        error={currentImage.error}
        onRetry={currentImage.retry}
        pageIndex={page}
        pageCount={pageCount}
        onPageChange={(next) => setPage(Math.min(Math.max(next, 0), pageCount - 1))}
        onPrevArtwork={goPrev}
        onNextArtwork={goNext}
        canPrevArtwork={canPrev}
        canNextArtwork={canNext}
      />
    </div>
  );
}