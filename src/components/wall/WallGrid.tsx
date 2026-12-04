import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";

import type { Layout } from "../../stores/ui";
import type { ArtworkCard as Card } from "../../types/ipc";
import { ArtworkCard } from "./ArtworkCard";

const MIN_COLUMN_WIDTH = 210;
const GAP = 16;
/** 缩略图下方标题行的预估高度 */
const LABEL_HEIGHT = 26;

interface WallGridProps {
  items: Card[];
  layout?: Layout;
  selected?: Set<number>;
  onOpen?: (card: Card) => void;
  onToggle?: (card: Card) => void;
  onFavorite?: (card: Card) => void;
  onDelete?: (card: Card) => void;
  onContextMenu?: (card: Card, event: MouseEvent<HTMLElement>) => void;
}

/**
 * 行优先分列：按顺序遍历，每次把卡片放进当前累计高度最矮的那一列。
 *
 * CSS 多列（`column-width`）是列优先——先填满第一列再填第二列，视觉上就是
 * 「从上往下再往右」，没法改成用户想要的「先从左往右铺满第一行」。
 * 所以这里自己算，布局靠 N 个 flex 列实现。
 */
function distribute(items: Card[], columns: number, columnWidth: number): Card[][] {
  const buckets: Card[][] = Array.from({ length: columns }, () => []);
  const heights = new Array<number>(columns).fill(0);

  for (const card of items) {
    const ratio =
      card.cover_width && card.cover_height ? card.cover_width / card.cover_height : 3 / 4;
    const estimated = columnWidth / ratio + LABEL_HEIGHT;

    let target = 0;
    for (let index = 1; index < columns; index += 1) {
      if (heights[index] < heights[target]) target = index;
    }

    buckets[target].push(card);
    heights[target] += estimated + GAP;
  }

  return buckets;
}

function columnsOf(width: number): number {
  return width > 0 ? Math.max(1, Math.floor((width + GAP) / (MIN_COLUMN_WIDTH + GAP))) : 0;
}

export function WallGrid({
  items,
  layout = "grid",
  selected,
  onOpen,
  onToggle,
  onFavorite,
  onDelete,
  onContextMenu,
}: WallGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    if (layout !== "masonry") return;
    const element = containerRef.current;
    if (!element) return;

    // 只有列数变化才需要重新分列：列宽由 flex 均分，窗口连续拖动时
    // 每像素都 setState 会让 1000+ 张卡片整树重渲染，拖窗直接掉帧。
    // 换列时会有一批卡片移动到别的列，跨父节点无法复用，这部分卡片会重新挂载
    // （memo 管不到），是分列布局本身的代价。
    const measure = () => {
      const next = element.clientWidth;
      setWidth((current) => (columnsOf(current) === columnsOf(next) ? current : next));
    };
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [layout]);

  // 回调统一走 ref：卡片 memo 后 props 保持稳定，父组件重渲染/追加分页
  // 不会把已有卡片全部重新渲染，同时闭包里始终是最新的父级状态。
  // ref 放在布局 effect 里更新，并发渲染中途不会把尚未提交的回调暴露出去。
  const latest = useRef({ onOpen, onToggle, onFavorite, onDelete, onContextMenu });
  useLayoutEffect(() => {
    latest.current = { onOpen, onToggle, onFavorite, onDelete, onContextMenu };
  });

  const openCard = useCallback((card: Card) => latest.current.onOpen?.(card), []);
  const toggleCard = useCallback((card: Card) => latest.current.onToggle?.(card), []);
  const favoriteCard = useCallback((card: Card) => latest.current.onFavorite?.(card), []);
  const deleteCard = useCallback((card: Card) => latest.current.onDelete?.(card), []);
  const contextMenuCard = useCallback(
    (card: Card, event: MouseEvent<HTMLElement>) => latest.current.onContextMenu?.(card, event),
    [],
  );

  const render = (card: Card) => (
    <ArtworkCard
      key={card.id}
      card={card}
      layout={layout}
      selected={selected?.has(card.id) ?? false}
      onOpen={onOpen ? openCard : undefined}
      onToggle={onToggle ? toggleCard : undefined}
      onFavorite={onFavorite ? favoriteCard : undefined}
      onDelete={onDelete ? deleteCard : undefined}
      onContextMenu={onContextMenu ? contextMenuCard : undefined}
    />
  );

  if (layout !== "masonry") {
    return <div className="grid-wall">{items.map(render)}</div>;
  }

  const columns = columnsOf(width);
  const columnWidth = columns > 0 ? (width - GAP * (columns - 1)) / columns : 0;
  const buckets = columns > 0 ? distribute(items, columns, columnWidth) : [];

  return (
    <div ref={containerRef} className="flex items-start" style={{ gap: GAP }}>
      {buckets.map((bucket, index) => (
        <div key={index} className="flex min-w-0 flex-1 flex-col" style={{ gap: GAP }}>
          {bucket.map(render)}
        </div>
      ))}
    </div>
  );
}