import { useEffect, useRef, useState } from "react";

import { CMD, call } from "../../lib/ipc";
import { useOnlineImage } from "../../lib/onlineImage";
import type { OnlineIllust, OnlinePage } from "../../types/ipc";

interface OnlineRelatedProps {
  illustId: number;
  onOpen: (item: OnlineIllust) => void;
}

const SKELETONS = [0, 1, 2, 3];

function RelatedTile({ item, onOpen }: { item: OnlineIllust; onOpen: (item: OnlineIllust) => void }) {
  const image = useOnlineImage(item.url_square);
  return (
    <button
      type="button"
      className="w-24 shrink-0 text-left"
      title={item.title}
      onClick={() => onOpen(item)}
    >
      <div className="h-24 w-24 overflow-hidden rounded bg-surface-2">
        {image.src && <img src={image.src} alt="" className="h-full w-full object-cover" />}
      </div>
      <p className="mt-1 truncate text-micro" style={{ color: "var(--viewer-text-2)" }}>
        {item.title}
      </p>
    </button>
  );
}

/**
 * 相关作品横向卷轴条：固定在信息区底部操作条上方，不随上方内容滚动。
 * 指针在本条上滚动滚轮时，纵向增量转成横向滚动。
 */
export function OnlineRelated({ illustId, onOpen }: OnlineRelatedProps) {
  const [items, setItems] = useState<OnlineIllust[]>([]);
  const [loading, setLoading] = useState(true);
  const scrollerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setItems([]);
    call<OnlinePage>(CMD.onlineIllustRelated, { illustId, cursor: null })
      .then((page) => {
        if (!cancelled) setItems(page.items.slice(0, 12));
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [illustId]);

  // 滚轮转横向：React 的 onWheel 在根部是 passive，preventDefault 无效，必须手动挂非 passive
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  if (!loading && items.length === 0) return null;

  return (
    <div
      ref={scrollerRef}
      className="scroll-x-hidden flex shrink-0 gap-2 overflow-x-auto border-t px-4 py-3"
      style={{ borderColor: "var(--viewer-line)" }}
    >
      {loading
        ? SKELETONS.map((key) => (
            <div key={key} className="h-24 w-24 shrink-0 rounded bg-surface-2" />
          ))
        : items.map((item) => (
            <RelatedTile key={item.illust_id} item={item} onOpen={onOpen} />
          ))}
    </div>
  );
}
