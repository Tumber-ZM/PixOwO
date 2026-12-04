import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { OnlineIllust } from "../../types/ipc";
import { OnlineCard } from "./OnlineCard";

const MIN_COLUMN_WIDTH = 210;
const GAP = 16;

/**
 * 行优先分列：按顺序把卡片放进当前累计高度最矮的一列。
 *
 * 和本地 `WallGrid` 同一套算法，只是比例改用在线作品的 width/height。
 */
function distribute(items: OnlineIllust[], columns: number, columnWidth: number): OnlineIllust[][] {
  const buckets: OnlineIllust[][] = Array.from({ length: columns }, () => []);
  const heights = new Array<number>(columns).fill(0);

  for (const item of items) {
    const ratio = item.width > 0 && item.height > 0 ? item.width / item.height : 3 / 4;
    const estimated = columnWidth / ratio;
    let target = 0;
    for (let index = 1; index < columns; index += 1) {
      if (heights[index] < heights[target]) target = index;
    }
    buckets[target].push(item);
    heights[target] += estimated + GAP;
  }

  return buckets;
}

function columnsOf(width: number): number {
  return width > 0 ? Math.max(1, Math.floor((width + GAP) / (MIN_COLUMN_WIDTH + GAP))) : 0;
}

interface OnlineGridProps {
  items: OnlineIllust[];
  onOpen: (item: OnlineIllust) => void;
  onBookmark: (item: OnlineIllust) => void;
  resolveOriginal?: boolean;
}

export function OnlineGrid({ items, onOpen, onBookmark, resolveOriginal }: OnlineGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    // 只有列数变化才重新分列：列宽由 flex 均分，否则窗口连续拖动时
    // 每像素都整树重渲染上千张卡片。换列时会有一批卡片移动到别的列，
    // 跨父节点无法复用，这部分卡片会重新挂载（memo 管不到），是分列布局本身的代价。
    const measure = () => {
      const next = element.clientWidth;
      setWidth((current) => (columnsOf(current) === columnsOf(next) ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 回调走 ref：卡片 memo 后 props 保持稳定，追加分页不会重渲染已有卡片，
  // 回调里始终读到父级最近一次提交的状态。ref 放在布局 effect 里更新，
  // 并发渲染中途不会把尚未提交的回调暴露出去。
  const latest = useRef({ onOpen, onBookmark });
  useLayoutEffect(() => {
    latest.current = { onOpen, onBookmark };
  });
  const openCard = useCallback((item: OnlineIllust) => latest.current.onOpen(item), []);
  const bookmarkCard = useCallback((item: OnlineIllust) => latest.current.onBookmark(item), []);

  const columns = columnsOf(width);
  const columnWidth = columns > 0 ? (width - GAP * (columns - 1)) / columns : 0;
  const buckets = columns > 0 ? distribute(items, columns, columnWidth) : [];

  return (
    <div ref={containerRef} className="flex items-start" style={{ gap: GAP }}>
      {buckets.map((bucket, index) => (
        <div key={index} className="flex min-w-0 flex-1 flex-col" style={{ gap: GAP }}>
          {bucket.map((item) => (
            <OnlineCard
              key={item.illust_id}
              item={item}
              bookmarked={item.is_bookmarked}
              resolveOriginal={resolveOriginal}
              onOpen={openCard}
              onBookmark={bookmarkCard}
            />
          ))}
        </div>
      ))}
    </div>
  );
}