import { X } from "lucide-react";

import { useUi } from "../../stores/ui";
import { IconButton } from "./IconButton";

/** 右下角通知堆叠：挂在 AppShell 根节点内，数据来自 ui store。 */
export function ToastHost() {
  const toasts = useUi((state) => state.toasts);
  const dismissToast = useUi((state) => state.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[70] flex flex-col gap-2" role="status">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="pop-shadow relative w-[320px] max-w-[80vw] rounded-card border border-line bg-surface p-4 pr-10"
        >
          <p
            className="text-body text-text"
            style={toast.tone === "error" ? { color: "var(--color-danger)" } : undefined}
          >
            {toast.title}
          </p>
          {toast.detail && (
            <p className="mt-1 whitespace-pre-line text-micro text-text-2">{toast.detail}</p>
          )}
          <IconButton
            label="关闭通知"
            className="absolute right-1 top-1"
            onClick={() => dismissToast(toast.id)}
          >
            <X size={14} />
          </IconButton>
        </div>
      ))}
    </div>
  );
}