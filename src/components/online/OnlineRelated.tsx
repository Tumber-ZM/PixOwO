import { useEffect, useState } from "react";

import { CMD, call } from "../../lib/ipc";
import { useOnlineImage } from "../../lib/onlineImage";
import type { OnlineIllust, OnlinePage } from "../../types/ipc";
import { SectionTitle } from "../viewer/info";

interface OnlineRelatedProps {
  illustId: number;
  onOpen: (item: OnlineIllust) => void;
}

const SKELETONS = [0, 1, 2, 3, 4, 5];

function RelatedTile({ item, onOpen }: { item: OnlineIllust; onOpen: (item: OnlineIllust) => void }) {
  const image = useOnlineImage(item.url_square);
  return (
    <button
      type="button"
      className="min-w-0 text-left"
      title={item.title}
      onClick={() => onOpen(item)}
    >
      <div className="aspect-square overflow-hidden rounded bg-surface-2">
        {image.src && <img src={image.src} alt="" className="h-full w-full object-cover" />}
      </div>
      <p className="mt-1 truncate text-micro" style={{ color: "var(--viewer-text-2)" }}>
        {item.title}
      </p>
    </button>
  );
}

/**
 * 相关推荐：详情末尾的 2 列小图块，最多 12 个。
 *
 * 失败或没有相关作品时整块不显示，免得详情里多一条红色错误。
 */
export function OnlineRelated({ illustId, onOpen }: OnlineRelatedProps) {
  const [items, setItems] = useState<OnlineIllust[]>([]);
  const [loading, setLoading] = useState(true);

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

  // 空/失败不占位：只有加载中或真有结果时才渲染分区
  if (!loading && items.length === 0) return null;

  return (
    <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
      <SectionTitle>相关作品</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        {loading
          ? SKELETONS.map((key) => (
              <div key={key} className="aspect-square rounded bg-surface-2" />
            ))
          : items.map((item) => (
              <RelatedTile key={item.illust_id} item={item} onOpen={onOpen} />
            ))}
      </div>
    </section>
  );
}