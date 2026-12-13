import { Channel } from "@tauri-apps/api/core";

import { isOnlineDownloadActive, useUi } from "../stores/ui";
import type { OnlineIllust, OnlineDownloadProgress, OnlineDownloadReport } from "../types/ipc";
import { CMD, call, isAppError } from "./ipc";

export function isOnlineIllustDownloaded(illustId: number) {
  return call<boolean>(CMD.onlineIsDownloaded, { illustId });
}

export function cancelWaitingOnlineDownload(queueId: number) {
  void call<boolean>(CMD.onlineCancelWaitingDownload, { queueId }).catch((reason: unknown) => {
    useUi.getState().pushToast({
      tone: "error",
      title: "无法取消等待中的下载",
      detail: isAppError(reason) ? reason.message : String(reason),
    });
  });
}

type DownloadItem = Pick<OnlineIllust, "illust_id" | "title" | "url_square" | "is_r18">;

const checking = new Set<number>();
let previousAdmission = Promise.resolve();

export function downloadOnlineIllust(item: DownloadItem) {
  const { onlineSession, onlineSessionChanging, onlineDownloads } = useUi.getState();
  const id = item.illust_id;
  const existing = onlineDownloads.find((task) => task.illust_id === id);
  if (onlineSessionChanging || checking.has(id) || isOnlineDownloadActive(existing?.status)) return;

  // 点击时占位，收到后端排队确认就放行下一件，传输期间仍可取消后续任务。
  checking.add(id);
  previousAdmission = previousAdmission.then(async () => {
    try {
      await startDownload(item, onlineSession);
    } catch (reason) {
      useUi.getState().pushToast({
        tone: "error",
        title: "无法检查本地下载状态",
        detail: isAppError(reason) ? reason.message : String(reason),
      });
    } finally {
      checking.delete(id);
    }
  });
}

async function startDownload(
  item: DownloadItem,
  session: number,
) {
  if (session !== useUi.getState().onlineSession) return;
  const downloaded = await isOnlineIllustDownloaded(item.illust_id);
  const { onlineSession, onlineSessionChanging, onlineDownloads, addOnlineDownload, patchOnlineDownload } = useUi.getState();
  const existing = onlineDownloads.find((task) => task.illust_id === item.illust_id);
  if (session !== onlineSession || onlineSessionChanging || isOnlineDownloadActive(existing?.status)) return;
  if (downloaded) {
    if (existing && existing.status !== "done") {
      patchOnlineDownload(item.illust_id, { status: "done", message: "已在本地库" });
    }
    return;
  }

  addOnlineDownload({
    illust_id: item.illust_id,
    title: item.title,
    url_square: item.url_square,
    is_r18: item.is_r18,
    status: "waiting",
  });
  await new Promise<void>((admitted) => {
    void runDownload(item.illust_id, admitted).finally(admitted);
  });
}

async function runDownload(illustId: number, admitted: () => void) {
  const { patchOnlineDownload, markArtworkImported } = useUi.getState();
  let settled = false;
  try {
    const onProgress = new Channel<OnlineDownloadProgress>((progress) => {
      if (settled) return;
      const queueId = progress.phase === "waiting" ? progress.queue_id : undefined;
      patchOnlineDownload(illustId, { status: progress.phase, queueId });
      admitted();
    });
    const report = await call<OnlineDownloadReport>(CMD.onlineDownload, {
      illustId,
      onProgress,
    });
    patchOnlineDownload(illustId, {
      status: "done",
      queueId: undefined,
      message: `${report.pages} 页已入库`,
      directory: report.directory,
    });
    markArtworkImported();
  } catch (reason) {
    patchOnlineDownload(illustId, {
      status: isAppError(reason) && reason.code === "CANCELLED" ? "cancelled" : "failed",
      queueId: undefined,
      message: isAppError(reason) ? reason.message : String(reason),
    });
  } finally {
    settled = true;
  }
}
