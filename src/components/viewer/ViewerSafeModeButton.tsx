import { Lock } from "lucide-react";

import { useUi } from "../../stores/ui";
import { IconButton } from "../ui";

export function ViewerSafeModeButton({ className }: { className?: string }) {
  const safeMode = useUi((state) => state.safeMode);
  const toggleSafeMode = useUi((state) => state.toggleSafeMode);

  return (
    <IconButton
      className={className}
      active={safeMode}
      label={safeMode ? "关闭安全模式" : "开启安全模式"}
      style={{ color: safeMode ? "var(--color-accent)" : "var(--viewer-text-2)" }}
      onClick={toggleSafeMode}
    >
      <Lock size={14} />
    </IconButton>
  );
}
