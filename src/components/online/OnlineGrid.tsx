import { useLayoutEffect, useRef, useState } from "react";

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

interface OnlineGridProps {
  items: OnlineIllust[];
  onOpen: (item: OnlineIllust) => void;
  onBookmark: (item: OnlineIllust) => void;
}

export function OnlineGrid({ items, onOpen, onBookmark }: OnlineGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const columns =
    width > 0 ? Math.max(1, Math.floor((width + GAP) / (MIN_COLUMN_WIDTH + GAP))) : 0;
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
              onOpen={onOpen}
              onBookmark={onBookmark}
            />
          ))}
        </div>
      ))}
    </div>
  );
}