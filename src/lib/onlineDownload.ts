import { useUi } from "../stores/ui";
import type { OnlineIllust, OnlineDownloadReport } from "../types/ipc";
import { CMD, call, isAppError } from "./ipc";

export function isOnlineIllustDownloaded(illustId: number) {
  return call<boolean>(CMD.onlineIsDownloaded, { illustId });
}

/**
 * 把在线作品存进本地资料库。
 *
 * 后端复用「收藏订阅」的下载 → 入库 → 缩略图 → 元数据链路，
 * 所以下完之后本地画廊立刻能看到，不需要再扫一次目录。
 * 进度写到 `onlineDownloads`，由「下载队列」视图展示。
 */
export function downloadOnlineIllust(item: Pick<OnlineIllust, "illust_id" | "title" | "url_square" | "is_r18">) {
  const { onlineSession } = useUi.getState();
  void startDownload(item, onlineSession).catch((reason: unknown) => {
    useUi.getState().pushToast({
      tone: "error",
      title: "无法检查本地下载状态",
      detail: isAppError(reason) ? reason.message : String(reason),
    });
  });
}

async function startDownload(
  item: Pick<OnlineIllust, "illust_id" | "title" | "url_square" | "is_r18">,
  session: number,
) {
  const downloaded = await isOnlineIllustDownloaded(item.illust_id);
  const { onlineSession, onlineSessionChanging, onlineDownloads, addOnlineDownload, patchOnlineDownload, markArtworkImported } = useUi.getState();
  const existing = onlineDownloads.find((task) => task.illust_id === item.illust_id);
  if (session !== onlineSession || onlineSessionChanging || existing?.status === "running") return;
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
    status: "running",
  });

  try {
    const report = await call<OnlineDownloadReport>(CMD.onlineDownload, { illustId: item.illust_id });
    patchOnlineDownload(item.illust_id, {
      status: "done",
      message: `${report.pages} 页已入库`,
      directory: report.directory,
    });
    markArtworkImported();
  } catch (reason) {
    patchOnlineDownload(item.illust_id, {
      status: "failed",
      message: isAppError(reason) ? reason.message : String(reason),
    });
  }
}
