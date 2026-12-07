import { Columns3, LayoutGrid } from "lucide-react";

import { useUi } from "../../stores/ui";
import { IconButton } from "../ui";

export function LayoutToggle({ online = false }: { online?: boolean }) {
  const layout = useUi((state) => online ? (state.onlineLayout ?? state.layout) : state.layout);
  const toggleLayout = useUi((state) => online ? state.toggleOnlineLayout : state.toggleLayout);

  return (
    <IconButton
      className="ml-1"
      label={layout === "grid" ? "切换为瀑布流布局" : "切换为网格布局"}
      onClick={toggleLayout}
    >
      {layout === "grid" ? <Columns3 size={16} /> : <LayoutGrid size={16} />}
    </IconButton>
  );
}
