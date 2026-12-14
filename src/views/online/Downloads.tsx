import { Check, CircleAlert, CircleX, Clock, Download, FolderOpen, Loader2, Pause, Play, RotateCw, Trash2, X } from "lucide-react";

import { CoverImage } from "../../components/common/CoverImage";
import { EmptyState } from "../../components/common/EmptyState";
import { Button, IconButton } from "../../components/ui";
import { CMD, call, isAppError } from "../../lib/ipc";
import { downloadOnlineIllust, pauseAll, startAll, stopDownload } from "../../lib/onlineDownload";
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

function DownloadRow({ task }: { task: OnlineDownloadTask }) {
  const image = useOnlineImage(task.url_square);
  const pushToast = useUi((state) => state.pushToast);
  const { label, Icon, color } = STATUS[task.status];
  const canPause = task.status === "waiting" || task.status === "running";
  const canCancel = canPause || task.status === "paused" || task.status === "encoding";
  const retry = task.status === "failed" || task.status === "interrupted" || task.status === "cancelled";
  const remove = () => useUi.setState(({ onlineDownloads }) => ({
    onlineDownloads: onlineDownloads.filter((row) => row !== task),
  }));

  const openFolder = (path: string) => {
    void call(CMD.openInFolder, { path }).catch((reason: unknown) => {
      pushToast({ tone: "error", title: "打开下载文件夹失败", detail: isAppError(reason) ? reason.message : String(reason) });
    });
  };

  return (
    <tr>
      <td>
        <div className="flex items-center gap-3">
          <span className="relative h-12 w-12 shrink-0 overflow-hidden rounded-thumb bg-surface-2">
            <CoverImage src={image.src} isR18={task.is_r18} onError={image.handleImageError} />
          </span>
          <div className="min-w-0">
            <p className="truncate-1 text-body" title={task.title}>{task.title || `Pixiv ${task.illust_id}`}</p>
            <p className="text-label text-text-2 tabular-nums">{task.status === "done" ? task.message : `Pixiv ${task.illust_id}`}</p>
          </div>
        </div>
      </td>
      <td>
        <span className={`inline-flex items-center gap-2 ${task.status === "failed" ? "text-danger-text" : "text-text-2"}`}>
          <Icon size={16} aria-hidden="true" className={color} /> {label}
        </span>
        {task.status === "failed" && task.message && <p className="break-words text-label text-text-2">{task.message}</p>}
      </td>
      <td className="text-right">
        <div className="flex justify-end gap-2">
          {canPause && <IconButton label="暂停" disabled={!!task.control} onClick={() => stopDownload(task.illust_id, "pause")}><Pause size={16} /></IconButton>}
          {task.status === "paused" && <IconButton label="开始" disabled={!!task.control} onClick={() => downloadOnlineIllust(task)}><Play size={16} /></IconButton>}
          {canCancel && <IconButton label="取消下载" disabled={!!task.control} onClick={() => stopDownload(task.illust_id, "cancel")}><X size={16} /></IconButton>}
          {retry && <>
            <IconButton label={task.status === "cancelled" ? "重新下载" : "重试"} onClick={() => downloadOnlineIllust(task)}><RotateCw size={16} /></IconButton>
            <IconButton label="移除记录" onClick={remove}><Trash2 size={16} /></IconButton>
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
  const clearHistory = useUi((state) => state.clearOnlineDownloadHistory);

  if (tasks.length === 0) {
    return <EmptyState title="还没有下载任务" hint="从作品卡片或查看器下载作品，成功后可在本地画廊查看。" icon={Download} />;
  }

  return (
    <div className="page-content">
      <div className="mb-3 flex justify-end gap-2">
        <Button onClick={pauseAll} disabled={!tasks.some((t) => !t.control && (t.status === "waiting" || t.status === "running"))}>全部暂停</Button>
        <Button onClick={startAll} disabled={!tasks.some((t) => !t.control && t.status === "paused")}>全部开始</Button>
        <Button onClick={clearHistory} disabled={tasks.every((task) => task.status === "paused" || isOnlineDownloadActive(task.status))}>
          清空记录
        </Button>
      </div>
      <table className="library-table download-table">
        <thead><tr><th scope="col">作品</th><th scope="col">状态</th><th scope="col"><span className="sr-only">操作</span></th></tr></thead>
        <tbody>{tasks.map((task) => <DownloadRow key={task.illust_id} task={task} />)}</tbody>
      </table>
    </div>
  );
}
