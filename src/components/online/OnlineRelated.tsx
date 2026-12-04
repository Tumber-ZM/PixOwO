import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw, X } from "lucide-react";

import { CMD, call } from "../../lib/ipc";
import { useOnlineImage } from "../../lib/onlineImage";
import type { OnlineIllust, OnlinePage } from "../../types/ipc";
import { Button, IconButton } from "../ui";
import "./OnlineRelated.css";

interface OnlineRelatedProps {
  illustId: number;
  /** 详情栏标题：展开后沿用同一标题 */
  title: string;
  /** 展开为占满侧栏内容区的双列面板 */
  expanded: boolean;
  /** 评论面板打开时隐藏；组件保持挂载，返回详情不重新拉数据 */
  visible: boolean;
  onToggle: () => void;
  onClose: () => void;
  onOpen: (item: OnlineIllust) => void;
}

const SKELETONS = [0, 1, 2, 3, 4, 5];
/** 紧凑横条只露前 12 条；展开后显示首批响应里的全部作品 */
const COMPACT_LIMIT = 12;
const PANEL_ID = "online-related-panel";
const EXPAND_ID = "online-related-expand";
const COLLAPSE_ID = "online-related-collapse";

/** 紧凑横条里的 96px 方图 */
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

/** 展开态的双列大卡：中图优先，标题截断两行 */
function RelatedCard({ item, onOpen }: { item: OnlineIllust; onOpen: (item: OnlineIllust) => void }) {
  const image = useOnlineImage(item.url_medium || item.url_square);
  return (
    <button
      type="button"
      className="viewer-related-card min-w-0 text-left"
      title={item.title}
      onClick={() => onOpen(item)}
    >
      <div
        className="w-full overflow-hidden rounded-card bg-surface-2"
        style={{ aspectRatio: "4 / 5" }}
      >
        {image.src && <img src={image.src} alt="" className="h-full w-full object-cover" />}
      </div>
      <p
        className="mt-2 line-clamp-2 text-label"
        style={{ color: "var(--viewer-text)" }}
      >
        {item.title}
      </p>
      <p className="mt-1 truncate text-micro" style={{ color: "var(--viewer-text-2)" }}>
        {item.user_name}
      </p>
    </button>
  );
}

/**
 * 相关作品：收起时是信息区底部的紧凑横条，展开后占满侧栏内容区。
 *
 * 数据只按 illustId 取一次（首批接口响应，不追加分页），展开 / 收起只换布局；
 * 打开推荐卡片时随主图一起换作品，展开态保持，可连续浏览。
 */
export function OnlineRelated({
  illustId,
  title,
  expanded,
  visible,
  onToggle,
  onClose,
  onOpen,
}: OnlineRelatedProps) {
  const [items, setItems] = useState<OnlineIllust[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const expandedScrollerRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setItems([]);
    call<OnlinePage>(CMD.onlineIllustRelated, { illustId, cursor: null })
      .then((page) => {
        if (!cancelled) setItems(page.items);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [illustId, attempt]);

  // 展开 / 收起后把焦点交给对应的按钮：键盘操作不会掉回面板外
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    document.getElementById(expanded ? COLLAPSE_ID : EXPAND_ID)?.focus();
  }, [expanded]);

  // 展开态换作品：列表回到顶部，焦点交给仍可见的「收起」。
  // 点击的推荐卡片随旧列表一起卸载，不补焦点就会掉到 body。
  useEffect(() => {
    if (!expanded) return;
    expandedScrollerRef.current?.scrollTo({ top: 0 });
    document.getElementById(COLLAPSE_ID)?.focus();
  }, [illustId, expanded]);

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
  }, [expanded, visible, failed, loading]);

  if (!visible) return null;
  // 收起态没有相关数据时整条隐藏，维持原有信息区高度；
  // 失败时保留标题行和重试入口，不能把失败状态一起藏掉。
  if (!expanded && !loading && items.length === 0 && !failed) return null;

  const gridSkeleton = SKELETONS.map((key) => (
    <div key={key} className="min-w-0">
      <div className="w-full rounded-card bg-surface-2" style={{ aspectRatio: "4 / 5" }} />
      <div className="mt-2 h-3 w-4/5 rounded bg-surface-2" />
      <div className="mt-1 h-3 w-3/5 rounded bg-surface-2" />
    </div>
  ));

  return (
    <section
      id={PANEL_ID}
      aria-label="相关作品"
      className={expanded ? "flex min-h-0 flex-1 flex-col border-t" : "shrink-0 border-t"}
      style={{ borderColor: "var(--viewer-line)" }}
    >
      {expanded ? (
        <>
          {/* 展开态顶部：沿用详情栏标题 + 收起 + 既有关闭动作 */}
          <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-3 pt-4">
            <div className="min-w-0">
              <p className="section-title text-micro" style={{ color: "var(--viewer-text-2)" }}>
                相关作品
              </p>
              <p
                className="mt-1 line-clamp-2 text-subheading"
                title={title}
                style={{ color: "var(--viewer-text)" }}
              >
                {title}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                id={COLLAPSE_ID}
                aria-expanded
                aria-controls={PANEL_ID}
                icon={<ChevronDown size={14} />}
                onClick={onToggle}
              >
                收起
              </Button>
              <IconButton label="关闭（Esc）" onClick={onClose}>
                <X size={16} />
              </IconButton>
            </div>
          </div>

          <div
            ref={expandedScrollerRef}
            className="scroll-y-hidden min-h-0 flex-1 overflow-y-auto px-5 pb-5"
          >
            {loading ? (
              <div className="grid grid-cols-2 gap-x-3 gap-y-5">{gridSkeleton}</div>
            ) : failed ? (
              <div className="flex flex-col items-start gap-2 py-2">
                <p className="text-micro text-danger">相关作品加载失败</p>
                <Button
                  icon={<RefreshCw size={14} />}
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  重试
                </Button>
              </div>
            ) : items.length === 0 ? (
              <p className="py-8 text-center text-micro" style={{ color: "var(--viewer-text-2)" }}>
                暂无相关作品
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-x-3 gap-y-5">
                {items.map((item) => (
                  <RelatedCard key={item.illust_id} item={item} onOpen={onOpen} />
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
            <p className="section-title text-micro" style={{ color: "var(--viewer-text-2)" }}>
              相关作品
            </p>
            <Button
              id={EXPAND_ID}
              aria-expanded={false}
              aria-controls={PANEL_ID}
              icon={<ChevronUp size={14} />}
              onClick={onToggle}
            >
              展开
            </Button>
          </div>
          {failed ? (
            <div className="flex items-center justify-between gap-3 px-4 pb-3">
              <p className="text-micro text-danger">相关作品加载失败</p>
              <Button
                icon={<RefreshCw size={14} />}
                onClick={() => setAttempt((value) => value + 1)}
              >
                重试
              </Button>
            </div>
          ) : (
            <div
              ref={scrollerRef}
              className="scroll-x-hidden flex gap-2 overflow-x-auto px-4 pb-3"
            >
              {loading
                ? SKELETONS.slice(0, 4).map((key) => (
                    <div key={key} className="h-24 w-24 shrink-0 rounded bg-surface-2" />
                  ))
                : items
                    .slice(0, COMPACT_LIMIT)
                    .map((item) => (
                      <RelatedTile key={item.illust_id} item={item} onOpen={onOpen} />
                    ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}