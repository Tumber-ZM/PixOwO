import { useUi } from "../stores/ui";
import type { OnlineIllust, OnlineDownloadReport } from "../types/ipc";
import { CMD, call, isAppError } from "./ipc";

/**
 * 把在线作品存进本地资料库。
 *
 * 后端复用「收藏订阅」的下载 → 入库 → 缩略图 → 元数据链路，
 * 所以下完之后本地画廊立刻能看到，不需要再扫一次目录。
 * 进度写到 `onlineDownloads`，由「下载队列」视图展示。
 */
export function downloadOnlineIllust(item: Pick<OnlineIllust, "illust_id" | "title" | "url_square" | "is_r18">) {
  const { onlineSession, onlineDownloads, addOnlineDownload, patchOnlineDownload, markArtworkImported } = useUi.getState();
  const existing = onlineDownloads.find((task) => task.illust_id === item.illust_id);
  if (existing?.status === "running" || existing?.status === "done") return;

  addOnlineDownload({
    illust_id: item.illust_id,
    title: item.title,
    url_square: item.url_square,
    is_r18: item.is_r18,
    status: "running",
  });

  void call<OnlineDownloadReport>(CMD.onlineDownload, { illustId: item.illust_id })
    .then((report) => {
      if (onlineSession === useUi.getState().onlineSession) {
        patchOnlineDownload(item.illust_id, {
          status: "done",
          message: `${report.pages} 页已入库`,
          directory: report.directory,
        });
      }
      // 入库结果属于本地资料库，即使在线账号已切换也要刷新。
      markArtworkImported();
    })
    .catch((reason: unknown) => {
      if (onlineSession !== useUi.getState().onlineSession) return;
      patchOnlineDownload(item.illust_id, {
        status: "failed",
        message: isAppError(reason) ? reason.message : String(reason),
      });
    });
}
