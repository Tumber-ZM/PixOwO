import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Tag as TagIcon } from "lucide-react";

import { EmptyState } from "../components/common/EmptyState";
import { useScrollToTop, useSubpageScroll } from "../components/layout/ViewStack";
import { ArtworkList } from "../components/wall/ArtworkList";
import { CMD, call, isAppError } from "../lib/ipc";
import { planRepeat } from "../lib/viewNav";
import { useUi } from "../stores/ui";
import type { Page, TagRow } from "../types/ipc";

const SEARCH_DEBOUNCE_MS = 300;
const PAGE_SIZE = 60;

/** 当前正在看的标签。跳转只需要名字，不必带完整 TagRow。 */
interface CurrentTag {
  name: string;
  label: string;
}

/**
 * 标签墙。和画廊一致用无限滚动：每批 60 条，底部哨兵进入视口就取下一批并追加。
 *
 * 切页回来保持已加载的标签与分页；隐藏时（其它页面 / 另一模式）不发请求。
 * 重复点「标签列表」：在标签作品里就回父页，否则清空重取第一页。
 */
export function Tags() {
  const q = useUi((state) => state.pageSearch.tags);
  const setNestedView = useUi((state) => state.setNestedView);
  const active = useUi((state) => state.mode === "local" && state.view === "tags");
  const refreshSignal = useUi((state) => state.viewActivate.tags);
  // 搜索词存在 store 里：切回标签页时直接用上次的关键词取数，不必先闪一屏全量
  const [debouncedQ, setDebouncedQ] = useState(() => useUi.getState().pageSearch.tags);
  const [items, setItems] = useState<TagRow[]>([]);
  const [request, setRequest] = useState<{ key: string; page: number } | null>(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<CurrentTag | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadedKey = useRef<string | null>(null);
  // 防止同一批被重复请求（哨兵重建时会立刻回调一次）
  const inFlight = useRef(false);
  const lastRefresh = useRef(refreshSignal);

  // 查看器里点标签会写 pendingTag，这里消费一次后清空
  const pendingTag = useUi((state) => state.pendingTag);
  const consumePending = useUi((state) => state.consumePending);
  // 整库被替换（恢复备份等）后已访问标签页必须重取；普通写操作不再影响列表
  const libraryEpoch = useUi((state) => state.libraryEpoch);
  const rememberScroll = useSubpageScroll(current !== null);
  const scrollToTop = useScrollToTop();

  const listKey = `${debouncedQ}|${libraryEpoch}|${reloadKey}`;
  const page = request?.key === listKey ? request.page : 1;

  // 打开某个标签的作品列表时，把顶栏交还给全局筛选（标签搜索框只在列表态显示）
  useLayoutEffect(() => {
    if (!active) return undefined;
    setNestedView(current !== null);
    return () => setNestedView(false);
  }, [active, current, setNestedView]);

  useEffect(() => {
    if (!pendingTag) return;
    setCurrent({ name: pendingTag, label: pendingTag });
    consumePending();
  }, [pendingTag, consumePending]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  // 重复点击当前侧栏项：子列表回父页（不重拉），根列表刷新第一页
  useEffect(() => {
    if (refreshSignal === lastRefresh.current) return;
    lastRefresh.current = refreshSignal;
    if (planRepeat(current !== null) === "back-to-parent") {
      setCurrent(null);
      return;
    }
    scrollToTop();
    // 刷新用当前搜索词：不等待 300ms 防抖，避免紧接着又因防抖再取一次
    setDebouncedQ(q);
    setReloadKey((key) => key + 1);
  }, [current, q, refreshSignal, scrollToTop]);

  // 搜索词 / 整库版本 / 手动刷新变化：清空累积结果，退回第 1 批（仅前台根列表）
  useEffect(() => {
    if (!active || current !== null || loadedKey.current === listKey) return;
    loadedKey.current = listKey;
    setItems([]);
    setTotal(0);
    setTotalPages(1);
    setRequest({ key: listKey, page: 1 });
  }, [active, current, listKey]);

  // 已发出的请求在页面隐藏时继续结算；只有查询真的变化才在 cleanup 里作废
  useEffect(() => {
    if (!request || request.key !== listKey) return;
    const fetchPage = request.page;

    let cancelled = false;
    inFlight.current = true;
    if (fetchPage === 1) setLoading(true);
    else setLoadingMore(true);

    call<Page<TagRow>>(CMD.listTags, {
      query: { q: debouncedQ.trim() || undefined, page: fetchPage, page_size: PAGE_SIZE },
    })
      .then((result) => {
        if (cancelled) return;
        setItems((previous) => {
          // 数据变动后可能重复出现同一个标签，按 id 去重
          const seen = new Set(fetchPage === 1 ? [] : previous.map((item) => item.id));
          const fresh = result.items.filter((item) => !seen.has(item.id));
          return fetchPage === 1 ? fresh : [...previous, ...fresh];
        });
        setTotal(result.total);
        setTotalPages(Math.max(1, result.total_pages));
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(isAppError(reason) ? reason.message : String(reason));
        // 失败后不自动重试：换搜索词或重新点侧栏项才会再取
      })
      .finally(() => {
        inFlight.current = false;
        if (cancelled) return;
        setLoading(false);
        setLoadingMore(false);
      });

    return () => {
      cancelled = true;
      inFlight.current = false;
    };
  }, [request, listKey, debouncedQ]);

  // 底部哨兵：出现即加载下一批。提前 800px 预取，滚动时才不会卡顿。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !active || current !== null) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (inFlight.current || loading || loadingMore || page >= totalPages) return;
        setRequest({ key: listKey, page: page + 1 });
      },
      { rootMargin: "800px 0px" },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, current, listKey, loading, loadingMore, page, totalPages]);

  if (current) {
    return (
      <ArtworkList
        refreshOnImport
        extraQuery={{ tag: current.name }}
        heading={`# ${current.label}`}
        active={active}
        onChanged={() => setReloadKey((key) => key + 1)}
        onBack={() => setCurrent(null)}
      />
    );
  }

  return (
    <div className="px-6 py-4">
      <div>
        {error ? (
          <EmptyState title="加载失败" hint={error} />
        ) : loading && items.length === 0 ? (
          <p className="py-8 text-center text-micro text-text-2">加载中…</p>
        ) : items.length === 0 ? (
          <EmptyState icon={TagIcon} title="没有找到标签" hint="换个关键词，或先同步元数据" />
        ) : (
          <>
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(170px,1fr))]">
              {items.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="tag-tile"
                  onClick={() => {
                    rememberScroll();
                    setCurrent({ name: row.name, label: row.translated_name ?? row.name });
                  }}
                  title={`# ${row.translated_name ?? row.name}（${row.count} 件）`}
                >
                  {row.cover_path && (
                    <img
                      src={convertFileSrc(row.cover_path)}
                      data-r18={row.cover_is_r18 || undefined}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />
                  )}
                  <span className="tag-tile-count">{row.count}</span>
                  <span className="tag-tile-label">
                    <span># {row.translated_name ?? row.name}</span>
                    {row.translated_name && <em>{row.name}</em>}
                  </span>
                </button>
              ))}
            </div>

            <div ref={sentinelRef} className="h-12" />

            {loadingMore && (
              <p className="pb-4 text-center text-micro text-text-2">加载中…</p>
            )}
            {!loading && !loadingMore && page >= totalPages && (
              <p className="pb-4 text-center text-micro text-text-3">共 {total} 个标签</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
