import { useState } from "react";
import { Check, CircleAlert, CircleX, Clock, Download, FolderOpen, Loader2, Pause, Play, RotateCw, Trash2, X } from "lucide-react";

import { CoverImage } from "../../components/common/CoverImage";
import { EmptyState } from "../../components/common/EmptyState";
import { Button, IconButton, SegmentedControl } from "../../components/settings/Controls";
import { Badge } from "../../components/shadcn/badge";
import { Dialog } from "../../components/dialog/Dialog";
import { CMD, call, isAppError } from "../../lib/ipc";
import { downloadOnlineIllust, pauseAll, startAll, stopDownload, useLiveDownload } from "../../lib/onlineDownload";
import { useOnlineImage } from "../../lib/onlineImage";
import { isOnlineDownloadActive, useUi, type OnlineDownloadTask } from "../../stores/ui";

const STATUS = {
  paused: { label: "已暂停", Icon: Pause, color: "text-text-2" },
  waiting: { label: "等待中", Icon: Clock, color: "text-text-2" },
  encoding: { label: "转换中", Icon: Loader2, color: "text-text-2 animate-spin" },
  importing: { label: "入库中", Icon: Loader2, color: "text-text-2 animate-spin" },
  running: { label: "下载中", Icon: Loader2, color: "text-text-2 animate-spin" },
  done: { label: "已入库", Icon: Check, color: "text-accent-text" },
  failed: { label: "失败", Icon: CircleAlert, color: "text-danger-text" },
  interrupted: { label: "已中断", Icon: CircleAlert, color: "text-text-2" },
  cancelled: { label: "已取消", Icon: CircleX, color: "text-text-2" },
};

function formatSpeed(bytes: number) {
  const unit = bytes >= 1e9 ? 3 : bytes >= 1e6 ? 2 : 1;
  return (bytes / 1000 ** unit).toFixed(1) + " " + ["", "KB", "MB", "GB"][unit] + "/s";
}

function DownloadStatus({ task }: { task: OnlineDownloadTask }) {
  const live = useLiveDownload((state) => state.current?.id === task.illust_id ? state.current : null);
  const { label, Icon, color } = STATUS[task.status];
  const paused = task.status === "paused";
  const running = task.status === "running";
  const progress = paused ? task.snapshot : running ? live ?? task.snapshot : undefined;
  const state = task.control === "cancel" ? "正在取消" : task.control === "pause" ? "正在暂停"
    : running && !live ? "准备中" : label;
  const percent = progress?.percent;
  return (
    <div className="queue-status">
      <div className="queue-summary">
        <Badge variant="secondary" className="queue-state">
          <Icon size={14} aria-hidden className={color} />{state}
        </Badge>
        {progress && progress.pages > 1 && <span>{progress.completed} / {progress.pages} 页</span>}
        {running && live && <span>{formatSpeed(live.bytes_per_second)}</span>}
        {percent != null && <strong>{percent}%</strong>}
      </div>
      {progress && (percent == null && paused ? <div className="queue-track" /> :
        <progress className="queue-track" max={100} value={percent ?? undefined}
          aria-label={paused ? "暂停时进度" : "下载进度"} />)}
      {(task.status === "failed" || task.status === "interrupted") && task.message &&
        <p className="queue-error">{task.message}</p>}
    </div>
  );
}

function groupOf(task: OnlineDownloadTask) {
  if (isOnlineDownloadActive(task.status)) return "active";
  if (task.status === "paused" || task.status === "done") return task.status;
  return "retry";
}

function DownloadRow({ task }: { task: OnlineDownloadTask }) {
  const image = useOnlineImage(task.url_square);
  const pushToast = useUi((state) => state.pushToast);
  const canPause = task.status === "waiting" || task.status === "running";
  const canCancel = canPause || task.status === "paused" || task.status === "encoding";
  const retry = groupOf(task) === "retry";
  const remove = () => useUi.setState(({ onlineDownloads }) => ({
    onlineDownloads: onlineDownloads.filter((row) => row !== task),
  }));

  const openFolder = (path: string) => {
    void call(CMD.openInFolder, { path }).catch((reason: unknown) => {
      pushToast({ tone: "error", title: "打开下载文件夹失败", detail: isAppError(reason) ? reason.message : String(reason) });
    });
  };

  return (
    <tr data-status={task.status}>
      <td>
        <div className="flex items-center gap-3">
          <span className="queue-cover relative h-12 w-12 shrink-0 overflow-hidden rounded-thumb bg-surface-2">
            <CoverImage src={image.src} isR18={task.is_r18} onError={image.handleImageError} />
          </span>
          <div className="min-w-0">
            <p className="queue-title truncate-1 text-body" title={task.title}>{task.title || `Pixiv ${task.illust_id}`}</p>
            <p className="text-label text-text-2 tabular-nums">{task.status === "done" && task.message ? task.message : `Pixiv ${task.illust_id}`}</p>
          </div>
        </div>
      </td>
      <td>
        <DownloadStatus task={task} />
      </td>
      <td className="queue-actions text-right">
        <div className="flex justify-end gap-1">
          {canPause && <IconButton label="暂停" disabled={!!task.control} onClick={() => stopDownload(task.illust_id, "pause")}><Pause size={16} /></IconButton>}
          {task.status === "paused" && <IconButton label="继续下载" disabled={!!task.control} onClick={() => downloadOnlineIllust(task)}><Play size={16} /></IconButton>}
          {canCancel && <IconButton danger label="取消下载" disabled={!!task.control} onClick={() => stopDownload(task.illust_id, "cancel")}><X size={16} /></IconButton>}
          {retry && <>
            <IconButton label={task.status === "cancelled" ? "重新下载" : "重试"} onClick={() => downloadOnlineIllust(task)}><RotateCw size={16} /></IconButton>
            <IconButton danger label="移除记录" onClick={remove}><Trash2 size={16} /></IconButton>
          </>}
        </div>
        {task.status === "done" && task.directory && (
          <Button icon={<FolderOpen size={16} />} onClick={() => task.directory && openFolder(task.directory)}>打开文件夹</Button>
        )}
      </td>
    </tr>
  );
}

export function Downloads() {
  const tasks = useUi((state) => state.onlineDownloads);
  if (!tasks.length) {
    return <EmptyState title="还没有下载任务" hint="从作品卡片或查看器下载作品，成功后可在本地画廊查看。" icon={Download} />;
  }

  return <Queue tasks={tasks} />;
}

function Queue({ tasks }: { tasks: OnlineDownloadTask[] }) {
  const clearHistory = useUi((state) => state.clearOnlineDownloadHistory);

  const [filter, setFilter] = useState("all");
  const [confirmClear, setConfirmClear] = useState(false);
  const counts = { active: 0, paused: 0, retry: 0, done: 0 };
  for (const task of tasks) counts[groupOf(task)]++;
  const visible = filter === "all" ? tasks : tasks.filter(task => groupOf(task) === filter);
  const canPause = tasks.some(t => !t.control && (t.status === "waiting" || t.status === "running"));
  const canResume = tasks.some(t => !t.control && t.status === "paused");

  return (
    <div className="page-content queue-page">
      <div className="queue-tools">
        <SegmentedControl ariaLabel="下载状态" value={filter} onChange={setFilter} options={[
          { value: "all", label: "全部 " + tasks.length },
          { value: "active", label: "进行中 " + counts.active },
          { value: "paused", label: "已暂停 " + counts.paused },
          { value: "retry", label: "可重试 " + counts.retry },
          { value: "done", label: "已入库 " + counts.done },
        ]} />
        <div className="queue-bulk">
          <Button icon={<Pause />} onClick={pauseAll} disabled={!canPause}>全部暂停</Button>
          <Button icon={<Play />} onClick={startAll} disabled={!canResume}>全部开始</Button>
          <Button icon={<Trash2 />} onClick={() => setConfirmClear(true)} disabled={!counts.retry && !counts.done}>
            清空记录
          </Button>
        </div>
      </div>
      {visible.length ? (
        <div className="queue-list">
          <table aria-label="下载队列">
            <thead><tr><th scope="col">作品</th><th scope="col">状态与进度</th><th scope="col">操作</th></tr></thead>
            <tbody>{visible.map(task => <DownloadRow key={task.illust_id} task={task} />)}</tbody>
          </table>
        </div>
      ) : (
        <EmptyState title="当前分类没有任务" icon={Download}>
          <Button onClick={() => setFilter("all")}>查看全部任务</Button>
        </EmptyState>
      )}
      <Dialog open={confirmClear} title="清空下载记录" confirmLabel="清空记录" danger
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => { setConfirmClear(false); setFilter("all"); clearHistory(); }}>
        <p>将清空所有分类中已入库、失败、已中断和已取消的记录。已下载的文件、进行中和暂停的任务都会保留。</p>
      </Dialog>
    </div>
  );
}
