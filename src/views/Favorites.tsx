import { useEffect, useRef, useState } from "react";
import { localMediaSrc as convertFileSrc } from "../lib/ipc";
import { Heart, Plus, Search } from "lucide-react";

import { CoverImage } from "../components/common/CoverImage";
import { ContextMenu } from "../components/common/ContextMenu";
import { EmptyState } from "../components/common/EmptyState";
import { Dialog } from "../components/dialog/Dialog";
import { useScrollToTop, useSubpageScroll } from "../components/layout/ViewStack";
import { PageTopbar } from "../components/topbar/PageTopbar";
import { ActionMenu } from "../components/ui/ActionMenu";
import { Button } from "../components/ui";
import { ArtworkList } from "../components/wall/ArtworkList";
import { CMD, call, isAppError } from "../lib/ipc";
import { planRepeat } from "../lib/viewNav";
import { useUi } from "../stores/ui";
import type { ArtworkCard, ArtworkCover, BatchResult, FavoriteRow, Page } from "../types/ipc";

/** 当前正在看的收藏夹。跳转只需要 id + 名称。 */
interface CurrentFavorite {
  id: number;
  name: string;
}

export function Favorites() {
  const q = useUi((state) => state.pageSearch.favorites);
  const setPageSearch = useUi((state) => state.setPageSearch);
  const active = useUi((state) => state.mode === "local" && state.view === "favorites");
  const refreshSignal = useUi((state) => state.viewActivate.favorites);
  const libraryEpoch = useUi((state) => state.libraryEpoch);
  const [rows, setRows] = useState<FavoriteRow[]>([]);
  const [covers, setCovers] = useState<Record<number, ArtworkCover[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<CurrentFavorite | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const lastRefresh = useRef(refreshSignal);
  const rememberScroll = useSubpageScroll(current !== null);
  const scrollToTop = useScrollToTop();

  // 查看器里点收藏夹会写 pendingFavorite，这里消费一次后清空
  const pendingFavorite = useUi((state) => state.pendingFavorite);
  const consumePending = useUi((state) => state.consumePending);

  useEffect(() => {
    if (!pendingFavorite) return;
    setCurrent(pendingFavorite);
    consumePending();
  }, [pendingFavorite, consumePending]);

  const keyword = q.trim().toLowerCase();
  const visibleRows = keyword
    ? rows.filter((row) => row.name.toLowerCase().includes(keyword))
    : rows;

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<FavoriteRow | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; row: FavoriteRow } | null>(null);
  const [busy, setBusy] = useState(false);

  // 重复点击当前侧栏项：在收藏夹里就回父页，否则刷新收藏夹列表
  useEffect(() => {
    if (refreshSignal === lastRefresh.current) return;
    lastRefresh.current = refreshSignal;
    if (planRepeat(current !== null) === "back-to-parent") {
      setCurrent(null);
      return;
    }
    scrollToTop();
    setRefreshKey((key) => key + 1);
  }, [current, refreshSignal, scrollToTop]);

  // 页面会保留挂载，其他页面也能修改收藏。每次回到列表时更新，保留旧卡片和滚动位置。
  const listVisible = active && current === null && !pendingFavorite;
  useEffect(() => {
    setLoading(true);
  }, [libraryEpoch]);

  useEffect(() => {
    if (!listVisible) return;
    let cancelled = false;

    call<FavoriteRow[]>(CMD.listFavorites)
      .then(async (favorites) => {
        if (cancelled) return;
        const nextCovers: Record<number, ArtworkCover[]> = {};
        for (const favorite of favorites) {
          if (!favorite.artwork_count) continue;
          const page = await call<Page<ArtworkCard>>(CMD.listArtworks, {
            query: { favorite_id: favorite.id, page_size: 4 },
          }).catch(() => null);
          if (cancelled) return;
          if (!page) continue;
          nextCovers[favorite.id] = page.items.flatMap(({ cover_path, is_r18 }) =>
            cover_path ? [{ path: cover_path, is_r18 }] : [],
          );
        }
        // 数量与封面一同替换，清空或删除收藏夹后不再沿用旧封面。
        setRows(favorites);
        setCovers(nextCovers);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(isAppError(reason) ? reason.message : String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [listVisible, refreshKey, libraryEpoch]);

  const create = async () => {
    setBusy(true);
    try {
      await call(CMD.createFavorite, { name: newName.trim() });
      setCreateOpen(false);
      setNewName("");
      setRefreshKey((key) => key + 1);
    } catch (reason: unknown) {
      setError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await call<BatchResult>(CMD.deleteFavorite, { favoriteId: deleteTarget.id });
      setDeleteTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (reason: unknown) {
      setError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  if (current) {
    return (
      <ArtworkList
        extraQuery={{ favorite_id: current.id }}
        heading={current.name}
        active={active}
        onChanged={() => setRefreshKey((key) => key + 1)}
        onBack={() => setCurrent(null)}
      />
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <PageTopbar view="favorites" total={!loading && !error ? visibleRows.length : undefined}>
        <Button variant="primary" onClick={() => setCreateOpen(true)} icon={<Plus size={16} />}>新建收藏夹</Button>
      </PageTopbar>
      <div className="page-content flex flex-1 flex-col">
        {error ? (
          <EmptyState title="加载失败" hint={error}>
            <Button onClick={() => setRefreshKey((key) => key + 1)}>重试</Button>
          </EmptyState>
        ) : loading ? (
          <p className="py-8 text-center text-micro text-text-2">加载中…</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={Heart} title="还没有本地收藏" hint="新建本地收藏后可以把作品归档进去" />
        ) : visibleRows.length === 0 ? (
          <EmptyState icon={Search} title="没有匹配的本地收藏" hint="换个关键词试试。">
            <Button onClick={() => setPageSearch("favorites", "")}>清除搜索</Button>
          </EmptyState>
        ) : (
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(240px,1fr))]">
            {visibleRows.map((row) => (
              <div
                key={row.id}
                className="min-w-0"
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY, row });
                }}
              >
                <button type="button" className="favorite-cover-button block w-full text-left" onClick={() => {
                  rememberScroll();
                  setCurrent({ id: row.id, name: row.name });
                }}>
                  <div className="favorite-cover">
                    <CoverImage src={covers[row.id]?.[0] ? convertFileSrc(covers[row.id][0].path) : null}
                      isR18={covers[row.id]?.[0]?.is_r18} />
                  </div>
                  <p className="mt-1 truncate-1 text-body text-text">{row.name}</p>
                </button>
                <div className="flex items-center justify-between">
                  <span className="text-label text-text-2 tabular-nums">{row.artwork_count} 件作品</span>
                  <ActionMenu label={`管理「${row.name}」`} items={[
                    { label: "删除收藏夹", danger: true, onSelect: () => setDeleteTarget(row) },
                  ]} />
                </div>
              </div>
            ))}
          </div>
        )}

      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "打开", onSelect: () => {
              rememberScroll();
              setCurrent({ id: menu.row.id, name: menu.row.name });
            } },
            { label: "删除", danger: true, onSelect: () => setDeleteTarget(menu.row) },
          ]}
        />
      )}

      <Dialog
        open={createOpen}
        title="新建本地收藏"
        confirmLabel="创建"
        busy={busy}
        onCancel={() => setCreateOpen(false)}
        onConfirm={create}
      >
        <input
          className="box-input"
          placeholder="本地收藏名称"
          value={newName}
          onChange={(event) => setNewName(event.currentTarget.value)}
          autoFocus
        />
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        title="删除本地收藏"
        danger
        busy={busy}
        confirmLabel="删除"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={remove}
      >
        <p>将删除「{deleteTarget?.name}」。本地收藏里的作品不会被删除。</p>
      </Dialog>
    </div>
  );
}
