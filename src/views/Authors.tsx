import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Users } from "lucide-react";

import { EmptyState } from "../components/common/EmptyState";
import { useScrollToTop, useSubpageScroll } from "../components/layout/ViewStack";
import { ArtworkList } from "../components/wall/ArtworkList";
import { CMD, call, isAppError } from "../lib/ipc";
import { planRepeat } from "../lib/viewNav";
import { useUi } from "../stores/ui";
import type { AuthorRow } from "../types/ipc";

const SEARCH_DEBOUNCE_MS = 300;

/** 有本地头像就用图，没有再用首字母占位（`06-界面规格.md` §4） */
function Avatar({
  name,
  path,
  size = 40,
}: {
  name: string;
  path?: string | null;
  size?: number;
}) {
  // 只处理本地缓存文件；旧库里残留的 pixiv URL 在 WebView 里带不了 Referer，加载会失败
  const local = path && !path.startsWith("http") ? path : null;
  if (local) {
    return (
      <img
        src={convertFileSrc(local)}
        alt=""
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
        loading="lazy"
        decoding="async"
      />
    );
  }
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full bg-surface-2 text-text-2"
      style={{ width: size, height: size, fontSize: size >= 48 ? 18 : 14 }}
    >
      {name.slice(0, 1)}
    </span>
  );
}

/**
 * 作者列表卡片（参考图一）：顶部一条 3 张作品封面，下面头像 + 名字 + 件数。
 * 封面由后端在 `list_authors` 里一并取出，列表不再逐个发请求。
 */
function AuthorCard({ row, onOpen }: { row: AuthorRow; onOpen: () => void }) {
  const covers = row.covers.slice(0, 3);

  return (
    <button type="button" className="author-card" onClick={onOpen} title={row.name}>
      <div className="grid grid-cols-3 gap-px bg-line">
        {Array.from({ length: 3 }).map((_, index) => {
          const cover = covers[index];
          return (
            <div key={index} className="aspect-square overflow-hidden bg-surface-2">
              {cover && (
                <img
                  src={convertFileSrc(cover.path)}
                  data-r18={cover.is_r18 || undefined}
                  alt=""
                  className="h-full w-full object-cover"
                  loading="lazy"
                  decoding="async"
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-3 px-3 py-2.5">
        <Avatar name={row.name} path={row.avatar_path} size={36} />
        <div className="min-w-0 flex-1">
          <p className="truncate-1 text-body text-text">{row.name}</p>
          <p className="truncate-1 text-micro text-text-3">Pixiv {row.pixiv_user_id}</p>
        </div>
        <span className="shrink-0 text-micro text-text-2">{row.artwork_count} 件</span>
      </div>
    </button>
  );
}

export function Authors() {
  const q = useUi((state) => state.pageSearch.authors);
  const setNestedView = useUi((state) => state.setNestedView);
  const active = useUi((state) => state.mode === "local" && state.view === "authors");
  // 重复点「作者列表」：在作者作品里就回父页，否则刷新作者列表
  const refreshSignal = useUi((state) => state.viewActivate.authors);
  const [rows, setRows] = useState<AuthorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<AuthorRow | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const pendingAuthor = useUi((state) => state.pendingAuthor);
  const consumePending = useUi((state) => state.consumePending);
  // 整库被替换（恢复备份等）后已访问作者页必须重取；普通写操作不再影响列表
  const libraryEpoch = useUi((state) => state.libraryEpoch);
  // 页内「更新作者头像」需要立即看到新头像
  const authorsEpoch = useUi((state) => state.authorsEpoch);
  const rememberScroll = useSubpageScroll(current !== null);
  const scrollToTop = useScrollToTop();

  const listKey = `${q.trim()}|${libraryEpoch}|${authorsEpoch}|${reloadKey}`;
  const loadedKey = useRef<string | null>(null);
  const lastRefresh = useRef(refreshSignal);

  // 重复点击当前侧栏项：子列表回父页（父页数据还在，不重拉），根列表刷新首屏
  useEffect(() => {
    if (refreshSignal === lastRefresh.current) return;
    lastRefresh.current = refreshSignal;
    if (planRepeat(current !== null) === "back-to-parent") {
      setCurrent(null);
      return;
    }
    scrollToTop();
    setReloadKey((key) => key + 1);
  }, [current, refreshSignal, scrollToTop]);

  // 只在回到前台且查询变了时排一次防抖加载；离开页面前的请求继续结算，回来不重发
  useEffect(() => {
    if (!active || current !== null || loadedKey.current === listKey) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      loadedKey.current = listKey;
      setRequestKey(listKey);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, current, listKey]);

  // 请求对应的查询仍是当前查询时执行；查询变化会在 cleanup 里作废旧请求
  useEffect(() => {
    if (!requestKey || requestKey !== listKey) return undefined;
    let cancelled = false;
    setLoading(true);
    call<AuthorRow[]>(CMD.listAuthors, { q: q.trim() || undefined })
      .then((data) => {
        if (cancelled) return;
        setRows(data);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(isAppError(reason) ? reason.message : String(reason));
        // 失败后不自动重试：换搜索词或重新点侧栏项才会再取
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey, listKey, q]);

  // 打开某个作者的作品列表时，把顶栏交还给全局筛选（作者搜索框只在列表态显示）
  useLayoutEffect(() => {
    if (!active) return undefined;
    setNestedView(current !== null);
    return () => setNestedView(false);
  }, [active, current, setNestedView]);

  // 从查看器点作者名进来：直接打开该作者的作品列表。这里只用到 id 与 name，
  // 其余 AuthorRow 字段不会出现在作品列表里，给占位值即可。
  useEffect(() => {
    if (!pendingAuthor) return;
    setCurrent({
      id: pendingAuthor.id,
      pixiv_user_id: 0,
      name: pendingAuthor.name,
      artwork_count: 0,
      avatar_path: null,
      covers: [],
    });
    consumePending();
  }, [pendingAuthor, consumePending]);

  // 视图内切到该作者的作品，不再单独做作者信息头部
  if (current) {
    return (
      <ArtworkList
        refreshOnImport
        extraQuery={{ author_id: current.id }}
        heading={current.name}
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
        ) : loading ? (
          <p className="py-8 text-center text-micro text-text-2">加载中…</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={Users} title="没有找到作者" hint="换个关键词，或先扫描/同步作品" />
        ) : (
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]">
            {rows.map((row) => (
              <AuthorCard
                key={row.id}
                row={row}
                onOpen={() => {
                  rememberScroll();
                  setCurrent(row);
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
