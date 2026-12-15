import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { IconButton } from "../ui";

interface ViewerPageStripProps {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
  thumbnail?: (page: number) => ReactNode;
}

/**
 * 单页缩略图：进入可视区域前不挂载图片。
 * 在线模式每页缩略图都要经后端缓存，全部挂载会一次请求整件作品的所有页。
 */
function PageThumb({
  page,
  active,
  rootRef,
  onPage,
  thumbnail,
}: {
  page: number;
  active: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  onPage: (page: number) => void;
  thumbnail?: (page: number) => ReactNode;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (visible) return;
    const button = buttonRef.current;
    const root = rootRef.current;
    if (!button || !root) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root, rootMargin: "0px 160px" },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, [visible, rootRef]);

  return (
    <button
      ref={buttonRef}
      type="button"
      className="viewer-thumbnail"
      aria-label={`第 ${page + 1} 页`}
      aria-current={active ? "page" : undefined}
      onClick={() => onPage(page)}
    >
      <span aria-hidden="true">{page + 1}</span>
      {visible && thumbnail?.(page)}
    </button>
  );
}

/**
 * 多页作品的页码条：横向滚动的全部缩略图，点击任意缩略图直达该页。
 * 当前页变化时只把它滚进可视范围，不打扰用户自己拖滚动条。
 */
export function ViewerPageStrip({ page, pageCount, onPage, thumbnail }: ViewerPageStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const active = strip.querySelector<HTMLElement>('[aria-current="page"]');
    if (!active) return;
    const stripRect = strip.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const margin = 8;
    if (activeRect.left < stripRect.left + margin) {
      strip.scrollLeft -= stripRect.left + margin - activeRect.left;
    } else if (activeRect.right > stripRect.right - margin) {
      strip.scrollLeft += activeRect.right - (stripRect.right - margin);
    }
  }, [page, pageCount]);

  // 鼠标滚轮在缩略图条上转成横向滚动，和原生滚动条一起使用
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      if (strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
    // 多页作品数据晚到时 pageCount 从 1 变成 N，缩略图条此时才挂载，需要重新绑定
  }, [pageCount]);

  if (pageCount <= 1) return null;

  return (
    <div className="viewer-pagination" aria-label="作品页码">
      <IconButton label="上一页" onClick={() => onPage(page - 1)} disabled={page <= 0}>
        <ChevronLeft size={16} />
      </IconButton>
      <div ref={stripRef} className="viewer-thumbnail-strip" role="group" aria-label="页码缩略图">
        {Array.from({ length: pageCount }, (_, index) => (
          <PageThumb
            key={index}
            page={index}
            active={index === page}
            rootRef={stripRef}
            onPage={onPage}
            thumbnail={thumbnail}
          />
        ))}
      </div>
      <IconButton label="下一页" onClick={() => onPage(page + 1)} disabled={page >= pageCount - 1}>
        <ChevronRight size={16} />
      </IconButton>
      <span className="whitespace-nowrap text-label tabular-nums">{page + 1} / {pageCount}</span>
    </div>
  );
}
