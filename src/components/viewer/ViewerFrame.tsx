import { useEffect, useRef, type ComponentProps, type MouseEventHandler, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

import { useUi, type ListPagination } from "../../stores/ui";
import { isEditingText, useKeyboardLayer } from "../dialog/useKeyboardLayer";
import { Button, IconButton } from "../ui";
import { ViewerImage, type ViewerImageHandle } from "./ViewerImage";

interface ViewerFrameProps {
  title: string;
  online?: boolean;
  info: ReactNode;
  index: number;
  count: number;
  page: number;
  pageCount: number;
  image: Pick<ComponentProps<typeof ViewerImage>, "src" | "isR18" | "loading" | "error" | "onError" | "onRetry">;
  error?: string;
  pagination?: ListPagination;
  onClose: () => void;
  onPage: (page: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onFavorite: () => void;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
  children?: ReactNode;
}

export function ViewerFrame({
  title, online = false, info, index, count, page, pageCount, image, error, pagination,
  onClose, onPage, onPrev, onNext, onFavorite, onContextMenu, children,
}: ViewerFrameProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<ViewerImageHandle>(null);
  const mode = useUi((state) => state.mode);
  const visible = mode === (online ? "online" : "local");
  const canPrev = index > 0;
  const canNext = index >= 0 && index < count - 1;
  const atEnd = index >= 0 && index === count - 1;

  const requestedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!atEnd || !pagination) {
      requestedAt.current = null;
      return;
    }
    if (!visible || pagination.loading || pagination.error || pagination.manual || requestedAt.current === count) return;
    requestedAt.current = count;
    pagination.loadMore();
  }, [visible, atEnd, count, pagination]);

  useKeyboardLayer(panelRef, {
    open: visible,
    onEscape: (event) => {
      if (!isEditingText(event.target)) onClose();
    },
    onKeyDown: (event) => {
      if (isEditingText(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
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
          if (page > 0) onPage(page - 1);
          else if (canPrev) onPrev();
          break;
        case "ArrowRight":
          if (page < pageCount - 1) onPage(page + 1);
          else if (canNext) onNext();
          break;
        case "ArrowUp":
        case ",":
          onPage(Math.max(0, page - 1));
          break;
        case "ArrowDown":
        case ".":
          onPage(Math.min(pageCount - 1, page + 1));
          break;
        case "f":
        case "F":
          onFavorite();
          break;
        default:
          return;
      }
      event.preventDefault();
    },
  });

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      className={`fixed inset-0 z-40 flex ${online ? "" : "pa-viewer"}`}
      data-viewer={online ? "" : undefined}
      style={{ background: "var(--viewer-bg)" }}
      onContextMenu={onContextMenu}
    >
      <aside
        className="flex min-w-0 shrink-0 flex-col overflow-hidden border-r"
        style={{ width: "min(var(--viewer-info-w), 50vw)", background: "var(--viewer-panel)", borderColor: "var(--viewer-line)" }}
      >
        {info}
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="grid min-h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 px-4 py-1">
          <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {count > 0 && (
              <div className="flex items-center gap-1">
                <IconButton label="上一个作品" disabled={!canPrev} onClick={onPrev}>
                  <ChevronLeft size={16} />
                </IconButton>
                <span className="min-w-[52px] text-center text-micro" style={{ color: "var(--viewer-text-2)" }}>
                  {index + 1} / {count}
                </span>
                <IconButton label="下一个作品" disabled={!canNext} onClick={onNext}>
                  <ChevronRight size={16} />
                </IconButton>
              </div>
            )}
            {error && <span className="truncate text-micro text-danger" role="alert" title={error}>{error}</span>}
            {atEnd && pagination && (
              pagination.loading ? <span role="status" className="text-micro text-text-2">加载中…</span> :
              pagination.error ? (
                <>
                  <span role="status" className="truncate text-micro text-danger" title={pagination.error}>加载更多失败</span>
                  <Button onClick={pagination.retry}>重试</Button>
                </>
              ) : (
                <Button onClick={pagination.manual ? pagination.retry : pagination.loadMore}>
                  {pagination.manual ? "再加载一批" : "加载更多"}
                </Button>
              )
            )}
          </div>
          <IconButton
            className="mt-1"
            label="关闭查看器（Esc）"
            style={{ color: "var(--viewer-text-2)" }}
            onClick={onClose}
          >
            <X size={18} />
          </IconButton>
        </div>
        <ViewerImage
          ref={imageRef}
          {...image}
          pageIndex={page}
          pageCount={pageCount}
          onPageChange={onPage}
          onPrevArtwork={onPrev}
          onNextArtwork={onNext}
          canPrevArtwork={canPrev}
          canNextArtwork={canNext}
        />
      </div>
      {children}
    </div>
  );
}
