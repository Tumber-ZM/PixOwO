import { Globe, HardDrive, Lock, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Settings, Sun, type LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

import { useUi } from "../../stores/ui";
import { Button } from "../shadcn/button";
import { ToggleGroup, ToggleGroupItem } from "../shadcn/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "../shadcn/tooltip";
import { Separator } from "../shadcn/separator";
import logo from "../../../src-tauri/icons/PixOwO.svg";

function RailTool({label, ...props}: ButtonHTMLAttributes<HTMLButtonElement> & {label:string}) {
  return <Button {...props} type="button" variant="ghost" size="icon" aria-label={label} />;
}

const THEME_META = {
  light: { label: "浅色", Icon: Sun },
  dark: { label: "深色", Icon: Moon },
  system: { label: "跟随系统", Icon: Monitor },
};


interface SidebarItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  icon: LucideIcon;
  active?: boolean;
}

export function SidebarItem({ label, icon: Icon, active, title = label, className, ...props }: SidebarItemProps) {
  const collapsed = useUi((state) => state.sidebarCollapsed);
  const body = <Button {...props} variant="ghost" type="button"
    className={["rail-link",className].filter(Boolean).join(" ")}
    data-active={active} aria-label={label}>
    <Icon size={17} aria-hidden="true" />
    {!collapsed && <span>{label}</span>}
    {!collapsed && label==="安全模式" && <small>{active?"已开":"已关"}</small>}
  </Button>;
  return collapsed || title !== label ? <Tooltip><TooltipTrigger asChild>{body}</TooltipTrigger>
    <TooltipContent side="right">{title}</TooltipContent></Tooltip> : body;
}

export function SidebarFrame({ online = false, status, switcher, children }: {
  online?: boolean;
  status?: ReactNode;
  switcher?: ReactNode;
  children: ReactNode;
}) {
  const collapsed = useUi((state) => state.sidebarCollapsed);
  const toggleSidebar = useUi((state) => state.toggleSidebar);
  const theme = useUi((state) => state.theme);
  const safeMode = useUi((state) => state.safeMode);
  const setMode = useUi((state) => state.setMode);
  const toggleSafeMode = useUi((state) => state.toggleSafeMode);
  const cycleTheme = useUi((state) => state.cycleTheme);
  const setSettingsOpen = useUi((state) => state.setSettingsOpen);
  const { label: themeLabel, Icon: ThemeIcon } = THEME_META[theme];

  return (

    <aside className="app-rail" data-collapsed={collapsed}>
      <div className="rail-brand">
        <img src={logo} alt="" />
        {!collapsed && <strong>PixOwO</strong>}
        <RailTool label={collapsed ? "展开侧栏" : "折叠侧栏"} aria-expanded={!collapsed} onClick={toggleSidebar}>
          {collapsed ? <PanelLeftOpen/> : <PanelLeftClose/>}
        </RailTool>
      </div>
      <div className="rail-mode">
        {collapsed ? (
          <SidebarItem label={online ? "返回本地" : "切换到在线模式"} icon={online ? HardDrive : Globe}
            onClick={() => setMode(online ? "local" : "online")} />
        ) : (
          <ToggleGroup type="single" className="px-segments" aria-label="浏览模式" value={online ? "online" : "local"}
            onValueChange={v => {if(v==="local"||v==="online") setMode(v)}}>
            <ToggleGroupItem value="local"><HardDrive/>本地</ToggleGroupItem>
            <ToggleGroupItem value="online"><Globe/>在线</ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>
      {!online && switcher}
      <div className="rail-navigation">{!collapsed && <h2>{online?"在线浏览":"资料库"}</h2>}{children}</div>
      <div className="rail-footer"><Separator/>
        {!collapsed && status && <p className="rail-status">{status}</p>}
        <SidebarItem
          label="安全模式"
          icon={Lock}
          active={safeMode}
          aria-pressed={safeMode}
          title={safeMode ? "关闭安全模式" : "开启安全模式"}
          onClick={toggleSafeMode}
        />
        <div className="rail-settings">
          <SidebarItem label="设置" icon={Settings} onClick={() => setSettingsOpen(true)} />
          <RailTool label={`主题：${themeLabel}，点击切换`} onClick={cycleTheme}>
            <ThemeIcon size={15} aria-hidden="true" />
          </RailTool>
        </div>
      </div>
    </aside>
  );
}
