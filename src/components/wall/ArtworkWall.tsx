import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { Layout } from "../../stores/ui";

const MIN_COLUMN_WIDTH = 210;
const GAP = 16;
const FALLBACK_RATIO = 3 / 4;

function columnsOf(width: number) {
  return width > 0 ? Math.max(1, Math.floor((width + GAP) / (MIN_COLUMN_WIDTH + GAP))) : 0;
}

interface ArtworkWallProps<T> {
  items: T[];
  layout: Layout;
  aspectRatio: (item: T) => number | undefined;
  estimatedCaptionHeight?: number;
  renderCard: (item: T) => ReactNode;
}

export function ArtworkWall<T>({
  items, layout, aspectRatio, estimatedCaptionHeight = 0, renderCard,
}: ArtworkWallProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    if (layout !== "masonry") return;
    const element = containerRef.current;
    if (!element) return;

    const measure = () => {
      const next = element.clientWidth;
      // 列宽由 flex 均分，只在列数变化时重新分列。
      if (next > 0) setWidth((current) => columnsOf(current) === columnsOf(next) ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [layout]);

  if (layout === "grid") return <div className="grid-wall">{items.map(renderCard)}</div>;

  const columns = columnsOf(width);
  const columnWidth = columns > 0 ? (width - GAP * (columns - 1)) / columns : 0;
  const buckets: T[][] = Array.from({ length: columns }, () => []);
  const heights = Array.from({ length: columns }, () => 0);

  // 按列表顺序，将下一张卡片放进当前最矮的一列。
  if (columns > 0) {
    for (const item of items) {
      let target = 0;
      for (let column = 1; column < columns; column += 1) {
        if (heights[column] < heights[target]) target = column;
      }
      buckets[target].push(item);
      heights[target] += columnWidth / (aspectRatio(item) ?? FALLBACK_RATIO) + estimatedCaptionHeight + GAP;
    }
  }

  return (
    <div ref={containerRef} className="flex items-start" style={{ gap: GAP }}>
      {buckets.map((bucket, column) => (
        <div key={column} className="flex min-w-0 flex-1 flex-col" style={{ gap: GAP }}>
          {bucket.map(renderCard)}
        </div>
      ))}
    </div>
  );
}
