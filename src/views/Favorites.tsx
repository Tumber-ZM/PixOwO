import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Heart, Plus, Search } from "lucide-react";

import { ContextMenu } from "../components/common/ContextMenu";
import { EmptyState } from "../components/common/EmptyState";
import { Dialog } from "../components/dialog/Dialog";
import { useScrollToTop, useSubpageScroll } from "../components/layout/ViewStack";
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

/** 封面拼图：取该收藏夹前 4 张缩略图铺 2×2（`06-界面规格.md` §6）。 */
function Cover({ covers }: { covers: ArtworkCover[] }) {
  return (
    <div className="grid grid-cols-2 gap-px bg-line">
      {Array.from({ length: 4 }).map((_, index) => {
        const cover = covers[index];
        return (
          <div key={index} className="aspect-square overflow-hidden bg-surface-2">
            {cover ? (
              <img
                src={convertFileSrc(cover.path)}
                data-r18={cover.is_r18 || undefined}
                alt=""
                className="h-full w-full object-cover"
                loading="lazy"
                decoding="async"
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function Favorites() {
  const q = useUi((state) => state.pageSearch.favorites);
  const setNestedView = useUi((state) => state.setNestedView);
  const active = useUi((state) => state.mode === "local" && state.view === "favorites");
  const refreshSignal = useUi((state) => state.viewActivate.favorites);
  // 整库被替换（恢复备份等）后已访问收藏夹必须重取；普通写操作不再影响列表
  const libraryEpoch = useUi((state) => state.libraryEpoch);
  const [rows, setRows] = useState<FavoriteRow[]>([]);
  const [covers, setCovers] = useState<Record<number, ArtworkCover[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<CurrentFavorite | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const loadedKey = useRef<string | null>(null);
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

  // 打开某个本地收藏时，把顶栏交还给全局筛选（收藏搜索框只在列表态显示）
  useLayoutEffect(() => {
    if (!active) return undefined;
    setNestedView(current !== null);
    return () => setNestedView(false);
  }, [active, current, setNestedView]);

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

  const listKey = `${refreshKey}|${libraryEpoch}`;

  // 回到前台且查询变了才排加载；离开页面前的请求继续结算，回来不重发
  useEffect(() => {
    if (!active || current !== null || loadedKey.current === listKey) return;
    loadedKey.current = listKey;
    setRequestKey(listKey);
  }, [active, current, listKey]);

  // 请求对应的查询仍是当前查询时执行；查询变化会先 cleanup 作废旧请求
  useEffect(() => {
    if (!requestKey || requestKey !== listKey) return undefined;
    let cancelled = false;
    setLoading(true);

    call<FavoriteRow[]>(CMD.listFavorites)
      .then(async (favorites) => {
        if (cancelled) return;
        setRows(favorites);
        setError(null);

        // 封面单独拉，收藏夹数量很少，逐个取 4 张可接受
        for (const favorite of favorites) {
          const page = await call<Page<ArtworkCard>>(CMD.listArtworks, {
            query: { favorite_id: favorite.id, page_size: 4 },
          }).catch(() => null);
          if (cancelled || !page) continue;
          setCovers((previous) => ({
            ...previous,
            [favorite.id]: page.items.flatMap(({ cover_path, is_r18 }) =>
              cover_path ? [{ path: cover_path, is_r18 }] : [],
            ),
          }));
        }
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(isAppError(reason) ? reason.message : String(reason));
        // 失败后不自动重试：重新点侧栏项或做一次收藏夹操作才会再取
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey, listKey]);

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
    <div className="px-6 py-4">
      <div className="mb-4 flex h-10 items-center">
        <span className="text-body text-text">本地收藏</span>
        <Button
          className="ml-auto"
          onClick={() => setCreateOpen(true)}
          icon={<Plus size={14} />}
        >
          新建本地收藏
        </Button>
      </div>

      {error ? (
        <EmptyState title="加载失败" hint={error} />
      ) : loading ? (
        <p className="py-8 text-center text-micro text-text-2">加载中…</p>
      ) : rows.length === 0 ? (
        <EmptyState icon={Heart} title="还没有本地收藏" hint="新建本地收藏后可以把作品归档进去" />
      ) : visibleRows.length === 0 ? (
        <EmptyState icon={Search} title="没有匹配的本地收藏" hint="换个关键词试试" />
      ) : (
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(240px,1fr))]">
          {visibleRows.map((row) => (
            <div
              key={row.id}
              className="overflow-hidden rounded-card border border-line bg-surface"
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ x: event.clientX, y: event.clientY, row });
              }}
            >
              <button type="button" className="block w-full" onClick={() => {
                rememberScroll();
                setCurrent({ id: row.id, name: row.name });
              }}>
                <Cover covers={covers[row.id] ?? []} />
                <div className="flex items-baseline gap-2 px-3 py-2.5 text-left">
                  <span className="truncate-1 text-body text-text">{row.name}</span>
                  <span className="ml-auto shrink-0 text-micro text-text-2">
                    {row.artwork_count} 件
                  </span>
                </div>
              </button>
            </div>
          ))}
        </div>
      )}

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
