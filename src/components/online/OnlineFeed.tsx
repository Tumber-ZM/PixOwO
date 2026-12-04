import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { CMD, call, isAppError } from "../../lib/ipc";
import { isOnlineIllustMuted } from "../../lib/mute";
import { downloadOnlineIllust } from "../../lib/onlineDownload";
import { useUi } from "../../stores/ui";
import type { AppError, OnlineIllust, OnlinePage } from "../../types/ipc";
import { EmptyState } from "../common/EmptyState";
import { Button } from "../ui";
import { OnlineGrid } from "./OnlineGrid";

interface OnlineFeedProps {
  /** 换筛选条件时改这个值：列表清空并从第一页重来 */
  feedKey: string;
  load: (cursor?: string) => Promise<OnlinePage>;
  onOpen: (item: OnlineIllust) => void;
  emptyTitle: string;
  emptyHint?: string;
  discovery?: boolean;
}

/**
 * 在线列表本体：所有在线分区共用。
 *
 * 游标分页（Pixiv 的 `next_url`），底部哨兵提前 800px 取下一页；
 * 同一个 `feedKey` 下累积，换条件时 generation 递增，在途的旧请求直接作废。
 */
export function OnlineFeed({
  feedKey,
  load,
  onOpen,
  emptyTitle,
  emptyHint,
  discovery = false,
}: OnlineFeedProps) {
  const [items, setItems] = useState<OnlineIllust[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [repeatedBatch, setRepeatedBatch] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [bookmarkError, setBookmarkError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());

  const inFlight = useRef(false);
  const nextRef = useRef<string | null>(null);
  const seen = useRef(new Set<number>());
  const generation = useRef(0);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // 启动时网络/代理可能比应用晚就绪：首屏失败自动再试一次，避免必须手动刷新
  const autoRetried = useRef(false);
  // load 每次渲染都是新函数：放进 ref，避免 effect 反复触发
  const loadRef = useRef(load);
  loadRef.current = load;

  const fetchPage = useCallback(async (cursor: string | undefined) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const startedAt = generation.current;
    setLoading(true);
    try {
      const page = await loadRef.current(cursor);
      if (startedAt !== generation.current) return;
      const fresh = page.items.filter((item) => {
        if (seen.current.has(item.illust_id)) return false;
        seen.current.add(item.illust_id);
        return true;
      });
      if (fresh.length > 0) setItems((previous) => [...previous, ...fresh]);
      const nextPage = page.next !== null && page.next !== cursor && page.items.length > 0;
      nextRef.current = page.next;
      setHasMore(nextPage);
      setRepeatedBatch(discovery && nextPage && fresh.length === 0);
      setError(null);
    } catch (reason: unknown) {
      if (startedAt !== generation.current) return;
      setError(isAppError(reason) ? reason : { code: "INTERNAL", message: String(reason) });
    } finally {
      if (startedAt === generation.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, [discovery]);

  // 条件变化：清空，从第一页重来。generation 递增让旧请求的结果作废。
  useLayoutEffect(() => {
    inFlight.current = false;
    nextRef.current = null;
    seen.current.clear();
    setItems([]);
    setHasMore(true);
    setRepeatedBatch(false);
    setError(null);
    autoRetried.current = false;
    void fetchPage(undefined);
    return () => {
      generation.current += 1;
    };
  }, [feedKey, fetchPage]);

  const retryPage = useCallback(async () => {
    if (inFlight.current) return;
    const startedAt = generation.current;
    const cursor = nextRef.current ?? undefined;
    autoRetried.current = true;
    setError(null);
    if (cursor === undefined) {
      // 启动时代理可能还没就绪，重试首屏前重新建客户端。
      inFlight.current = true;
      setLoading(true);
      await call(CMD.onlineResetClient).catch(() => undefined);
      if (startedAt !== generation.current) return;
      inFlight.current = false;
    }
    await fetchPage(cursor);
  }, [fetchPage]);

  useEffect(() => {
    if (!error || nextRef.current !== null || autoRetried.current) return undefined;
    const timer = window.setTimeout(() => void retryPage(), 3000);
    return () => window.clearTimeout(timer);
  }, [error, retryPage]);

  // 底部哨兵：进入视口就取下一页
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || error || repeatedBatch) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (inFlight.current || !hasMore || loading) return;
        void fetchPage(nextRef.current ?? undefined);
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [error, fetchPage, hasMore, loading, repeatedBatch]);

  const setOnlineBookmark = useUi((state) => state.setOnlineBookmark);
  const onlineBookmarks = useUi((state) => state.onlineBookmarks);

  const session = useUi((state) => state.onlineSession);
  const toggleBookmark = async (item: OnlineIllust) => {
    if (busy.has(item.illust_id) || session !== useUi.getState().onlineSession) return;
    const nextBookmarked = !item.is_bookmarked;
    setBusy((previous) => new Set(previous).add(item.illust_id));
    try {
      await call(CMD.onlineSetBookmark, {
        illustId: item.illust_id,
        bookmarked: nextBookmarked,
      });
      if (session !== useUi.getState().onlineSession) return;
      setItems((previous) =>
        previous.map((row) =>
          row.illust_id === item.illust_id
            ? { ...row, is_bookmarked: nextBookmarked }
            : row,
        ),
      );
      setOnlineBookmark(item.illust_id, nextBookmarked);
      // 收藏成功且开关打开时，顺带入库一份（下载内部自己去重）
      if (nextBookmarked && useUi.getState().autoDownloadOnBookmark) {
        downloadOnlineIllust({ ...item, is_bookmarked: true });
      }
      setBookmarkError(null);
    } catch (reason: unknown) {
      setBookmarkError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setBusy((previous) => {
        const next = new Set(previous);
        next.delete(item.illust_id);
        return next;
      });
    }
  };

  const muteTags = useUi((state) => state.muteTags);
  const muteUsers = useUi((state) => state.muteUsers);

  // 屏蔽在前端过滤：不改翻页游标，也不影响「还有没有下一页」的判断。
  // 收藏状态来自 store 覆盖层：在查看器里收藏后，卡片也能立刻跟着变。
  const visible = useMemo(
    () =>
      items
        .filter((item) => !isOnlineIllustMuted(item, muteTags, muteUsers))
        .map((item) => {
          const bookmarked = onlineBookmarks[item.illust_id];
          return bookmarked === undefined ? item : { ...item, is_bookmarked: bookmarked };
        }),
    [items, muteTags, muteUsers, onlineBookmarks],
  );

  // 把当前列表交给 store：查看器靠它做「上一个 / 下一个作品」。
  // 存的是过滤后的列表，切作品时不会跳到被 R18 开关挡住的条目。
  const setOnlineList = useUi((state) => state.setOnlineList);
  useEffect(() => {
    if (session === useUi.getState().onlineSession) setOnlineList(feedKey, visible);
  }, [feedKey, session, visible, setOnlineList]);

  // 打开查看器前记下来源分区，多份列表同时存在时才知道该用哪份
  const setOnlineSourceKey = useUi((state) => state.setOnlineSourceKey);
  const handleOpen = useCallback(
    (item: OnlineIllust) => {
      setOnlineSourceKey(feedKey);
      onOpen(item);
    },
    [feedKey, onOpen, setOnlineSourceKey],
  );

  return (
    <div className="flex flex-col gap-4 px-6 py-4">
      {bookmarkError && <p className="text-micro text-danger">{bookmarkError}</p>}

      {visible.length === 0 && loading && (
        <div className="grid-wall">
          {Array.from({ length: 12 }).map((_, index) => (
            <div key={index} className="aspect-square rounded-thumb bg-surface-2 opacity-60" />
          ))}
        </div>
      )}

      {items.length === 0 && !loading && error && (
        <EmptyState title="加载失败" hint={error.message}>
          <Button onClick={() => void retryPage()}>重试</Button>
        </EmptyState>
      )}

      {visible.length === 0 && !loading && !error && (
        <EmptyState title={emptyTitle} hint={emptyHint} />
      )}

      {visible.length > 0 && (
        <OnlineGrid
          items={visible}
          onOpen={handleOpen}
          onBookmark={toggleBookmark}
          resolveOriginal={discovery}
        />
      )}

      <div ref={sentinelRef} className="flex min-h-10 flex-wrap items-center justify-center gap-2">
        {loading && items.length > 0 && <Loader2 size={16} className="animate-spin text-text-3" />}
        {!loading && error && items.length > 0 && (
          <>
            <span role="status" className="text-micro text-danger">加载更多失败：{error.message}</span>
            <Button onClick={() => void retryPage()}>重试</Button>
          </>
        )}
        {!loading && !error && repeatedBatch && (
          <Button onClick={() => void retryPage()}>再加载一批</Button>
        )}
        {!loading && !error && !hasMore && items.length > 0 && (
          <span className="text-micro text-text-3">没有更多了</span>
        )}
      </div>
    </div>
  );
}