import { useState } from "react";
import { isAppError, type Selection } from "../../lib/ipc";
import { switchLibrary } from "../../lib/onlineDownload";
import { Dialog } from "../dialog/Dialog";

export type Library = {
  id: string;
  name: string | null;
  root: string;
  active: boolean;
  selection: Selection;
  counts: { works: number; images: number; authors: number } | null;
  error: string | null;
};

type Target = { item: Library; relocation?: string };

export function useLibrarySwitch(blocked: boolean, run: (job: () => Promise<void>) => void) {
  const [pending, setPending] = useState<Target>();

  function activate(item: Library, stopSharing = false, relocation?: string) {
    if (blocked || (!relocation && (item.active || item.error))) return;
    run(async () => {
      try {
        await switchLibrary(item.selection, item.id, stopSharing, relocation);
      } catch (e) {
        if (!stopSharing && isAppError(e) && e.code === "SHARING_ACTIVE") {
          setPending({ item, relocation });
          return;
        }
        throw e;
      }
    });
  }

  const confirmation = (
    <Dialog open={!!pending} title="停止共享并切换图库？" confirmLabel="停止共享并切换"
      busy={blocked} onCancel={() => setPending(undefined)}
      onConfirm={() => {
        if (!pending || blocked) return;
        setPending(undefined);
        activate(pending.item, true, pending.relocation);
      }}>
      <p className="break-all">{pending?.relocation ? "重新定位当前图库" : "切换到「" + pending?.item.name + "」"}前会停止局域网共享，已连接的设备将断开。切换后需手动重新开启共享。</p>
    </Dialog>
  );
  return { activate, confirming: !!pending, confirmation };
}
