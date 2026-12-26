import { Hint } from "../shadcn/tooltip";
import { Columns3, LayoutGrid } from "lucide-react";

import { useUi } from "../../stores/ui";
import { ToggleGroup,ToggleGroupItem } from "../shadcn/toggle-group";

export function LayoutToggle({ online = false }: { online?: boolean }) {
  const layout = useUi((state) => online ? (state.onlineLayout ?? state.layout) : state.layout);
  const toggleLayout = useUi((state) => online ? state.toggleOnlineLayout : state.toggleLayout);

  return (
    <ToggleGroup type="single" className="px-segments px-layout" aria-label="作品布局"
      value={layout} onValueChange={v=>{if(v && layout!==v)toggleLayout()}}>
      <Hint text="网格布局" side="bottom"><ToggleGroupItem aria-label="网格布局" value="grid"><LayoutGrid/></ToggleGroupItem></Hint>
      <Hint text="瀑布流布局" side="bottom"><ToggleGroupItem aria-label="瀑布流布局" value="masonry"><Columns3/></ToggleGroupItem></Hint>
    </ToggleGroup>
  )
}
