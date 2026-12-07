import { useEffect, useState } from "react";

import {
  Bell,
  Bookmark,
  FolderOpen,
  Heart,
  Images,
  RefreshCw,
  ScanLine,
  Tag,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import { Dialog } from "../dialog/Dialog";
import { CMD, call, isAppError } from "../../lib/ipc";
import { taskIpc } from "../../lib/ipcTyped";
import { planLocalSidebar } from "../../lib/viewNav";
import { activeTaskOf, useUi, type ViewKey } from "../../stores/ui";
import type { Stats } from "../../types/ipc";
import { SidebarFrame, SidebarItem } from "./SidebarFrame";

const NAV: ReadonlyArray<{ key: ViewKey; label: string; Icon: LucideIcon }> = [
  { key: "gallery", label: "画廊", Icon: Images },
  { key: "authors", label: "作者列表", Icon: Users },
  { key: "tags", label: "标签列表", Icon: Tag },
  { key: "favorites", label: "本地收藏", Icon: Heart },
  { key: "bookmarkSubs", label: "收藏订阅", Icon: Bookmark },
  { key: "local", label: "本地作品", Icon: FolderOpen },
];

/** 操作项不是导航，不显示激活态（`06-界面规格.md` §1）。 */
const ACTIONS: ReadonlyArray<{
  label: string;
  Icon: LucideIcon;
  action?: "scan" | "sync" | "subs" | "repair";
}> = [
  { label: "同步元数据", Icon: RefreshCw, action: "sync" },
  { label: "扫描图片", Icon: ScanLine, action: "scan" },
  { label: "订阅更新", Icon: Bell, action: "subs" },
  { label: "校验图片", Icon: Wrench, action: "repair" },
];

export function Sidebar() {
  const collapsed = useUi((s) => s.sidebarCollapsed);
  const view = useUi((s) => s.view);
  const setView = useUi((s) => s.setView);
  const activateView = useUi((s) => s.activateView);
  const setScanOpen = useUi((s) => s.setScanOpen);
  const pushToast = useUi((s) => s.pushToast);
  const statsEpoch = useUi((s) => s.statsEpoch);
  const scanResult = useUi((s) => s.scanResult);

  // 统计只算 Pixiv 作品：本地文件（pixiv_id < 0）后端 SQL 里已经排除。
  // 统计只在数据版本/扫描结果变化时重取；切页不需要重新统计。
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    let cancelled = false;
    call<Stats>(CMD.getStats)
      .then((value) => {
        if (!cancelled) setStats(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [statsEpoch, scanResult]);

  const tasks = useUi((s) => s.tasks);
  const bumpData = useUi((s) => s.bumpData);

  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  // 同步元数据：默认只补「没同步过 / 上次失败」的作品；Shift+点击走全量重同步
  const runSync = async (full = false) => {
    if (syncing) return;
    if (activeTaskOf(tasks, "sync")) {
      pushToast({
        tone: "info",
        title: "有同步任务在运行，请稍候",
        detail: "同类任务不能同时跑两次",
      });
      return;
    }
    setSyncing(true);
    setSyncError(null);
    try {
      const report = await taskIpc.syncMetadata(full);
      const stats = `成功 ${report.synced} · 已删除 ${report.deleted} · 失败 ${report.failed}`;
      pushToast({
        tone: report.auth_error ? "error" : "info",
        title: "同步完成",
        // 授权失败时把原因原文附在统计后面，换行显示
        detail: report.auth_error ? `${stats}\n${report.auth_error}` : stats,
      });
      // 同步会补标题/作者/标签，画廊里的卡片要立刻更新
      bumpData();
    } catch (reason: unknown) {
      setSyncError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setSyncing(false);
    }
  };

  const [subRunning, setSubRunning] = useState(false);
  const [subError, setSubError] = useState<string | null>(null);

  // 「订阅更新」：检查所有启用的订阅，发现新作品就下载 → 入库 → 缩略图 → 元数据
  const runSubs = async () => {
    if (subRunning) return;
    // 订阅与补缺页共用后端的下载槽，二者只能有一个在跑；同步可以并行
    if (activeTaskOf(tasks, ["subs", "repair"])) {
      pushToast({
        tone: "info",
        title: "有下载任务在运行，请稍候",
        detail: "订阅更新与校验图片不能同时跑",
      });
      return;
    }
    setSubRunning(true);
    setSubError(null);
    try {
      const results = await taskIpc.checkAllSubs(false);
      const newFound = results.reduce((sum, row) => sum + row.new_found, 0);
      const downloaded = results.reduce((sum, row) => sum + row.downloaded, 0);
      // 逐订阅明细只留在控制台，不再弹模态
      console.info("[订阅更新] 明细", results);
      pushToast({
        tone: "info",
        title: "订阅更新完成",
        detail: `新增 ${newFound} 件 · 下载 ${downloaded} 件`,
      });
      bumpData();
    } catch (reason: unknown) {
      setSubError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setSubRunning(false);
    }
  };

  const [repairRunning, setRepairRunning] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);

  // 「校验图片」：全库找图片数少于 page_count 的作品，逐件和远端核对补页。
  // 并发沿用设置里的图片并发上限，已齐全的作品不会重新下载。
  const runRepair = async () => {
    if (repairRunning) return;
    if (activeTaskOf(tasks, ["subs", "repair"])) {
      pushToast({
        tone: "info",
        title: "有下载任务在运行，请稍候",
        detail: "订阅更新与校验图片不能同时跑",
      });
      return;
    }
    setRepairRunning(true);
    setRepairError(null);
    try {
      const report = await taskIpc.repairImages();
      pushToast({
        tone: "info",
        title: "校验完成",
        detail: `检查 ${report.checked} · 补齐 ${report.repaired} · 失败 ${report.failed}`,
      });
      bumpData();
    } catch (reason: unknown) {
      setRepairError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setRepairRunning(false);
    }
  };

  return (
    <>
      <SidebarFrame status={stats
        ? `${stats.artworks} 作品 · ${stats.images} 图 · ${stats.authors} 作者`
        : "— 作品 · — 图 · — 作者"
      }>
        <nav aria-label="本地导航" className="mt-6 flex flex-col gap-1 px-2">
          {NAV.map(({ key, label, Icon }) => (
            <SidebarItem
              key={key}
              label={label}
              icon={Icon}
              active={view === key}
              aria-current={view === key ? "page" : undefined}
              onClick={() => {
                // 点当前页：交给该页刷新首屏（或在子列表里回到父页）
                if (planLocalSidebar(view, key) === "repeat") activateView(key);
                else setView(key);
              }}
            />
          ))}
        </nav>

        <div className="mt-6 flex flex-col gap-1 px-2">
          {!collapsed && <p className="group-label mb-2">操作</p>}
          {ACTIONS.map(({ label, Icon, action }) => (
            <SidebarItem
              key={label}
              label={label}
              icon={Icon}
              disabled={
                action === undefined ||
                (action === "sync" && syncing) ||
                (action === "subs" && subRunning) ||
                (action === "repair" && repairRunning)
              }
              title={
                action === "scan"
                  ? "扫描本地图片目录并入库"
                  : action === "sync"
                    ? "同步作品元数据（标题 / 作者 / 标签 / R18 / AI）；Shift+点击 = 全量重同步"
                    : action === "subs"
                      ? "检查所有启用的收藏订阅，下载新作品并入库"
                      : action === "repair"
                        ? "全库核对图片页数，和 Pixiv 比对后补齐缺页"
                        : label
              }
              onClick={
                action === "scan"
                  ? () => setScanOpen(true)
                  : action === "sync"
                    ? (event) => runSync(event.shiftKey)
                    : action === "subs"
                      ? runSubs
                      : action === "repair"
                        ? runRepair
                        : undefined
              }
            />
          ))}
        </div>

      </SidebarFrame>

      <Dialog
        open={syncError !== null}
        title="同步失败"
        confirmLabel="知道了"
        onCancel={() => setSyncError(null)}
        onConfirm={() => setSyncError(null)}
      >
        <p className="text-micro text-danger">{syncError}</p>
      </Dialog>

      <Dialog
        open={subError !== null}
        title="订阅更新失败"
        confirmLabel="知道了"
        onCancel={() => setSubError(null)}
        onConfirm={() => setSubError(null)}
      >
        <p className="text-micro text-danger">{subError}</p>
      </Dialog>

      <Dialog
        open={repairError !== null}
        title="校验失败"
        confirmLabel="知道了"
        onCancel={() => setRepairError(null)}
        onConfirm={() => setRepairError(null)}
      >
        <p className="text-micro text-danger">{repairError}</p>
      </Dialog>
    </>
  );
}
