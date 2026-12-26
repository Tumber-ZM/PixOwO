import { useEffect, useRef, useState } from "react";
import { Bookmark, Plus, Search, Ellipsis, RefreshCw, Loader2, Trash2, ListChecks, LockKeyhole, Globe } from "lucide-react";
import { listen } from "@tauri-apps/api/event";

import { Dialog } from "../components/dialog/Dialog";
import { EmptyState } from "../components/common/EmptyState";
import { PixivAvatar } from "../components/common/PixivAvatar";
import { PageTopbar } from "../components/topbar/PageTopbar";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "../components/shadcn/dropdown-menu";
import { Badge } from "../components/shadcn/badge";
import { Button as Tool } from "../components/shadcn/button";
import { AddSubscriptionDialog } from "./AddSubscriptionDialog";
import { SubscriptionDownloads } from "./SubscriptionDownloads";
import { Button, SegmentedControl, Switch } from "../components/settings/Controls";
import { useScrollToTop } from "../components/layout/ViewStack";
import { CMD, call, isAppError } from "../lib/ipc";
import { taskIpc } from "../lib/ipcTyped";
import { useUi } from "../stores/ui";
import type { BookmarkSub, SubResult } from "../types/ipc";

function formatTime(raw: string | null): string {
  if (!raw) return "从未检查";
  return raw.replace("T", " ").slice(0, 16);
}

/** 订阅用户名：库里还没补上昵称时退回「未知用户 + id」，不显示空白。 */
function displayName(name: string | null | undefined, id: number): string {
  const trimmed = name?.trim();
  return trimmed ? trimmed : `未知用户 ${id}`;
}

export function BookmarkSubs() {
  const q = useUi((state) => state.pageSearch.bookmarkSubs);
  const setPageSearch = useUi((state) => state.setPageSearch);
  const [section, setSection] = useState("subscriptions");
  const downloads = section === "downloads";
  const [rows, setRows] = useState<BookmarkSub[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const active = useUi((state) => state.mode === "local" && state.view === "bookmarkSubs");
  const refreshSignal = useUi((state) => state.viewActivate.bookmarkSubs);
  const loadedKey = useRef<string | null>(null);
  const lastRefresh = useRef(refreshSignal);
  const scrollToTop = useScrollToTop();
  const markArtworkImported = useUi((state) => state.markArtworkImported);
  // 整库被替换（恢复备份等）后已访问订阅列表必须重取；普通写操作不再影响列表
  const libraryEpoch = useUi((state) => state.libraryEpoch);

  const [addOpen, setAddOpen] = useState(false);
  const [locateId, setLocateId] = useState<number | null>(null);
  const locatedRow = useRef<HTMLTableRowElement>(null);
  const session = useUi((state) => state.onlineSession);
  const [removeTarget, setRemoveTarget] = useState<BookmarkSub | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState<number | null>(null);
  const [checkResult, setCheckResult] = useState<SubResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  /** 右键「检查」时的目标：用户确认后才走全量检查 */
  const [fullTarget, setFullTarget] = useState<BookmarkSub | null>(null);

  useEffect(() => {
    let disposed = false;
    const listener = listen("bookmark-subs-changed", () => {
      if (!disposed) setRefreshKey((key) => key + 1);
    });
    void listener.catch(() => undefined);
    return () => {
      disposed = true;
      void listener.then((stop) => stop(), () => undefined);
    };
  }, []);

  // 重复点击当前侧栏项：刷新订阅列表（筛选/搜索词不动）
  useEffect(() => {
    if (refreshSignal === lastRefresh.current) return;
    lastRefresh.current = refreshSignal;
    if (!active) return;
    scrollToTop();
    setRefreshKey((key) => key + 1);
  }, [active, refreshSignal, scrollToTop]);

  const listKey = `${refreshKey}|${libraryEpoch}`;

  // 回到前台且查询变了才加载；离开页面前的请求继续结算，回来不重发
  useEffect(() => {
    if (!active || loadedKey.current === listKey) return;
    loadedKey.current = listKey;
    setRequestKey(listKey);
  }, [active, listKey]);

  useEffect(() => {
    if (!requestKey || requestKey !== listKey) return undefined;
    let cancelled = false;
    setLoading(true);
    call<BookmarkSub[]>(CMD.listBookmarkSubs)
      .then((data) => {
        if (cancelled) return;
        setRows(data);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(isAppError(reason) ? reason.message : String(reason));
        // 失败后不自动重试：重新点侧栏项或做一次订阅操作才会再取
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey, listKey]);

  useEffect(() => {
    if (locateId === null || loading || !active) return;
    const target = locatedRow.current;
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
    }
    setLocateId(null);
  }, [locateId, loading, active]);

  const [toggling, setToggling] = useState<Set<number>>(new Set());
  const toast = useUi(state => state.pushToast);
  const toggleAuto = async (row: BookmarkSub) => {
    const id = row.pixiv_user_id;
    if (toggling.has(id)) return;
    setToggling(prev => new Set(prev).add(id));
    try {
      const updated = await call<BookmarkSub>(CMD.toggleBookmarkSubAuto, { pixivUserId: id });
      setRows(prev => prev.map(item => item.pixiv_user_id === id ? updated : item));
    } catch (reason: unknown) {
      toast({ tone: "error", title: "自动下载设置失败", detail: isAppError(reason) ? reason.message : String(reason) });
    } finally {
      setToggling(prev => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const unsubscribe = async () => {
    if (!removeTarget) return;
    setBusy(true);
    try {
      await call<boolean>(CMD.removeBookmarkSub, { pixivUserId: removeTarget.pixiv_user_id });
      setRemoveTarget(null);
      setRefreshKey((key) => key + 1);
    } catch (reason: unknown) {
      setError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  // 检查单个订阅：拉公开收藏 → 下载新作品 → 入库/缩略图/元数据（后端一条龙）。
  // full=true 是右键触发的全量检查：从第一页翻到最后一页，不因库里已齐全而提前停止。
  const checkOne = async (row: BookmarkSub, full: boolean) => {
    setChecking(row.pixiv_user_id);
    setCheckError(null);
    setFullTarget(null);
    // 进度浮窗由后端在任务开始时推送，这里不再预置共用进度
    try {
      const result = await taskIpc.checkSub(row.pixiv_user_id, full);
      setCheckResult(result);
      if (result.downloaded > 0) markArtworkImported();
      setRefreshKey((key) => key + 1);
    } catch (reason: unknown) {
      setCheckError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setChecking(null);
    }
  };

  // 订阅列表按昵称或 Pixiv 用户 ID 过滤
  const keyword = q.trim().toLowerCase();
  const visibleRows = keyword
    ? rows.filter((row) => {
        const name = displayName(row.name, row.pixiv_user_id).toLowerCase();
        return name.includes(keyword) || String(row.pixiv_user_id).includes(keyword);
      })
    : rows;

  return (
    <div className="subscriptions flex min-h-full flex-col">
      <PageTopbar view="bookmarkSubs" total={!downloads && !loading && !error ? visibleRows.length : undefined}
        searchPlaceholder={downloads ? "搜索作品或订阅来源" : undefined}>
        {!downloads && <Button variant="primary" onClick={() => setAddOpen(true)} icon={<Plus size={16} />}>添加订阅</Button>}
      </PageTopbar>
      <div className="sub-content page-content flex flex-1 flex-col">
        <div className="sub-tabs">
          <SegmentedControl value={section} ariaLabel="收藏订阅分区"
            options={[{ value: "subscriptions", label: "订阅管理" }, { value: "downloads", label: "下载记录" }]}
            onChange={(value) => { setSection(value); scrollToTop(); }} />
          {!downloads && !!rows.length && <span>已开启自动下载 {rows.filter(row => row.auto_download).length} / {rows.length}</span>}
        </div>
        {downloads ? (
          <SubscriptionDownloads key={libraryEpoch + ":" + q} query={q} active={active} />
        ) : error ? (
          <EmptyState title="加载失败" hint={error}>
            <Button onClick={() => setRefreshKey((key) => key + 1)}>重试</Button>
          </EmptyState>
        ) : loading && !rows.length ? (
          <p className="py-8 text-center text-label text-text-2" role="status">加载中…</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={Bookmark} title="还没有订阅" hint="订阅公开收藏后，可以检查并自动下载新作品。">
            <Button variant="primary" onClick={() => setAddOpen(true)}>添加订阅</Button>
          </EmptyState>
        ) : visibleRows.length === 0 ? (
          <EmptyState icon={Search} title="没有匹配的订阅" hint="换个关键词试试。">
            <Button onClick={() => setPageSearch("bookmarkSubs", "")}>清除搜索</Button>
          </EmptyState>
        ) : (
          <div className="sub-list"><table aria-label="收藏订阅" aria-busy={loading}>
            <thead><tr><th scope="col">收藏来源</th><th scope="col">上次检查</th><th scope="col">自动下载</th><th scope="col">操作</th></tr></thead>
            <tbody>
              {visibleRows.map((row) => {
                const name = displayName(row.name, row.pixiv_user_id);
                return (
                  <tr key={row.pixiv_user_id} tabIndex={-1}
                    ref={locateId === row.pixiv_user_id ? locatedRow : undefined}
                    className="focus:outline-2 focus:-outline-offset-2 focus:outline-text">
                    <td>
                      <div className="flex min-w-0 items-center gap-3">
                        <PixivAvatar path={row.avatar_path} userId={row.pixiv_user_id} active={active} />
                        <div className="min-w-0">
                          <p className="sub-name truncate-1" title={name}>{name}</p>
                          <div className="sub-source">
                            <span>UID {row.pixiv_user_id}</span>
                            <Badge variant="secondary" title={row.restrict === "private" ? "仅登录对应账号时检查私密收藏" : "仅检查公开收藏"}>
                              {row.restrict === "private" ? <><LockKeyhole />公开与私密</> : <><Globe />公开</>}
                            </Badge>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="sub-last">
                      {checking === row.pixiv_user_id ? <span role="status">正在检查收藏…</span> : <>
                        <time>{formatTime(row.last_checked)}</time>
                        {row.last_result && <p>{row.last_result}</p>}
                      </>}
                    </td>
                    <td className="sub-auto">
                      <Switch label={`自动下载「${name}」的收藏`} checked={row.auto_download}
                        disabled={toggling.has(row.pixiv_user_id)} onChange={() => void toggleAuto(row)} />
                    </td>
                    <td>
                      <div className="sub-actions">
                        <Button disabled={checking !== null} onClick={() => void checkOne(row, false)}
                          icon={checking === row.pixiv_user_id ? <Loader2 className="animate-spin" /> : <RefreshCw />}>
                          {checking === row.pixiv_user_id ? "检查中…" : "检查"}
                        </Button>
                        <DropdownMenu modal={false}>
                          <DropdownMenuTrigger asChild>
                            <Tool type="button" variant="ghost" size="icon" aria-label={`管理「${name}」的订阅`}><Ellipsis /></Tool>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent className="pref-options sub-options" align="end" sideOffset={5}>
                            <DropdownMenuItem disabled={checking !== null} onSelect={() => setFullTarget(row)}>
                              <ListChecks />全量检查
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="sub-remove" onSelect={() => setRemoveTarget(row)}>
                              <Trash2 />退订
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </div>

      {addOpen && (
        <AddSubscriptionDialog key={libraryEpoch + ":" + session} rows={rows}
          onClose={() => setAddOpen(false)}
          onAdded={() => {
            setAddOpen(false);
            setRefreshKey((key) => key + 1);
          }}
          onLocate={(id) => {
            setAddOpen(false);
            if (!visibleRows.some((row) => row.pixiv_user_id === id)) setPageSearch("bookmarkSubs", "");
            setLocateId(id);
          }}
        />
      )}

      <Dialog
        open={removeTarget !== null}
        title="退订"
        danger
        busy={busy}
        confirmLabel="退订"
        onCancel={() => setRemoveTarget(null)}
        onConfirm={unsubscribe}
      >
        <p>
          将取消对「
          {removeTarget ? displayName(removeTarget.name, removeTarget.pixiv_user_id) : ""}
          」的订阅。已下载的作品会保留。
        </p>
      </Dialog>

      <Dialog
        open={fullTarget !== null}
        title="全量检查"
        confirmLabel="全量检查"
        onCancel={() => setFullTarget(null)}
        onConfirm={() => {
          if (fullTarget) void checkOne(fullTarget, true);
        }}
      >
        <p className="text-body text-text">
          {fullTarget ? displayName(fullTarget.name, fullTarget.pixiv_user_id) : ""}
        </p>
        <p className="mt-2 text-micro text-text-2">
          会从第一页开始逐页检查收藏，最多检查 100 页。已齐全的作品会跳过下载。收藏量大时耗时较长，过程中可以取消。
        </p>
      </Dialog>

      <Dialog
        open={checkResult !== null}
        title={checkResult?.cancelled ? "检查已取消" : checkResult?.error ? "检查未完整" : "检查完成"}
        confirmLabel="知道了"
        onCancel={() => setCheckResult(null)}
        onConfirm={() => setCheckResult(null)}
      >
        <p className="text-body text-text">
          {checkResult && `${displayName(checkResult.name, checkResult.pixiv_user_id)} · UID ${checkResult.pixiv_user_id}`}
        </p>
        {checkResult && (
          <p className="mt-2 text-micro text-text-2">
            {checkResult.scope.length > 0 && `${checkResult.scope.join("、")}收藏 · `}
            读到 {checkResult.works_read} 件 · 本地已齐全 {checkResult.already_complete} 件
          </p>
        )}
        {checkResult && <dl className="sub-results">
          <div><dt>新增</dt><dd>{checkResult.new_found}</dd></div>
          <div><dt>补页</dt><dd>{checkResult.repaired}</dd></div>
          <div><dt>已下载</dt><dd>{checkResult.downloaded}</dd></div>
          <div><dt>下载失败</dt><dd className={checkResult.failed ? "text-danger-text" : ""}>{checkResult.failed}</dd></div>
        </dl>}
        <p className="text-label text-text-2">
          已扫描 {checkResult?.pages_scanned ?? 0} 页
          {checkResult?.caught_up && " · 已追平"}
          {checkResult?.cancelled && " · 已取消（剩余作品未处理）"}
        </p>
        {checkResult?.stop_reasons.map((reason) => (
          <p key={reason} className="mt-1 text-micro text-text-2">{reason}</p>
        ))}
        {checkResult?.error && (
          <p className="mt-2 text-micro text-danger">{checkResult.error}</p>
        )}
      </Dialog>

      <Dialog
        open={checkError !== null}
        title="检查失败"
        confirmLabel="知道了"
        onCancel={() => setCheckError(null)}
        onConfirm={() => setCheckError(null)}
      >
        <p className="text-micro text-danger">{checkError}</p>
      </Dialog>
    </div>
  );
}
