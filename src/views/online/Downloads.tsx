import { Download, Loader2 } from "lucide-react";

import { EmptyState } from "../../components/common/EmptyState";
import { useOnlineImage } from "../../lib/onlineImage";
import { useUi, type OnlineDownloadTask } from "../../stores/ui";

function DownloadRow({ task }: { task: OnlineDownloadTask }) {
  const { src, handleImageError } = useOnlineImage(task.url_square);

  return (
    <div className="flex items-center gap-3 rounded-card border border-line px-3 py-2.5">
      <span className="h-12 w-12 shrink-0 overflow-hidden rounded-thumb bg-surface-2">
        {src && (
          <img
            src={src}
            data-r18={task.is_r18 || undefined}
            alt=""
            className="h-full w-full object-cover"
            onError={handleImageError}
          />
        )}
      </span>

      <div className="min-w-0 flex-1">
        <p className="truncate-1 text-body text-text">{task.title || `Pixiv ${task.illust_id}`}</p>
        <p className="text-micro text-text-3">
          Pixiv {task.illust_id}
          {task.message ? ` · ${task.message}` : ""}
        </p>
      </div>

      <span className="shrink-0">
        {task.status === "running" && (
          <Loader2 size={14} className="animate-spin text-text-3" aria-label="下载中" />
        )}
        {task.status === "done" && <span className="text-micro text-text-2">已入库</span>}
        {task.status === "failed" && <span className="text-micro text-danger">失败</span>}
      </span>
    </div>
  );
}

/** 下载队列：本次运行内下过的在线作品及其结果 */
export function Downloads() {
  const tasks = useUi((state) => state.onlineDownloads);

  if (tasks.length === 0) {
    return (
      <EmptyState
        title="还没有下载任务"
        hint="在作品卡片或查看器里点下载，作品会存进本地资料库，之后在画廊里就能看到。"
        icon={Download}
      />
    );
  }

  return (
    <div className="flex flex-col gap-2 px-6 py-4">
      {tasks.map((task) => (
        <DownloadRow key={task.illust_id} task={task} />
      ))}
    </div>
  );
}