import { useCallback, useState } from "react";
import { CircleCheck, CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import { useUi, type ToastItem } from "../../stores/ui";
import { IconButton } from "../settings/Controls";
import { NotificationCard } from "./NotificationStack";

const icons = { info: Info, error: CircleAlert, warning: TriangleAlert, success: CircleCheck };

function Toast({ item }: { item: ToastItem }) {
  const dismiss = useUi(state => state.dismissToast);
  const remove = useCallback(() => dismiss(item.id), [dismiss, item.id]);
  const [closing, setClosing] = useState(false);
  const Icon = icons[item.tone];
  return (
    <NotificationCard duration={8000} closing={closing} onDismiss={remove}>
      <div className="notice" data-tone={item.tone} role={item.tone === "error" ? "alert" : "status"}>
        <Icon className="notice-icon" aria-hidden />
        <div>
          <strong>{item.title}</strong>
          {item.detail && <p>{item.detail}</p>}
        </div>
        <IconButton label="关闭通知" onClick={() => setClosing(true)}><X /></IconButton>
      </div>
    </NotificationCard>
  );
}

export function ToastHost() {
  const toasts = useUi(state => state.toasts);
  return <>{toasts.map(item => <Toast key={item.id} item={item} />)}</>;
}
