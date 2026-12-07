import { Globe, HardDrive, Lock, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Settings, Sun, type LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

import { useUi } from "../../stores/ui";
import { IconButton } from "../ui";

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

export function SidebarItem({ label, icon: Icon, active, title = label, ...props }: SidebarItemProps) {
  const collapsed = useUi((state) => state.sidebarCollapsed);
  return (
    <button
      {...props}
      type="button"
      className="nav-item"
      data-active={active}
      style={collapsed ? { justifyContent: "center", padding: 0 } : undefined}
      aria-label={label}
      title={title}
    >
      <Icon size={16} />
      {!collapsed && <span>{label}</span>}
    </button>
  );
}

export function SidebarFrame({ online = false, status, children }: {
  online?: boolean;
  status?: ReactNode;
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
    <aside
      className="flex shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-overlay ease-pa"
      style={{ width: collapsed ? "var(--sidebar-w-collapsed)" : "var(--sidebar-w)" }}
    >
      <div className={`flex h-12 shrink-0 items-center px-4 ${collapsed ? "justify-center" : "justify-between"}`}>
        {!collapsed && (
          <span className="flex items-baseline gap-2 text-body text-text">
            PixOwO
            {online && <span className="text-micro text-text-2">在线</span>}
          </span>
        )}
        <IconButton
          label={collapsed ? "展开侧栏" : "折叠侧栏"}
          aria-expanded={!collapsed}
          onClick={toggleSidebar}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      <div className="flex shrink-0 flex-col gap-1 px-2 pb-3">
        {!collapsed && status && <p className="px-2 pb-2 text-micro text-text-2">{status}</p>}
        <SidebarItem
          label={online ? "返回本地" : "在线模式"}
          icon={online ? HardDrive : Globe}
          title={online ? "返回本地模式" : "切换到在线模式：浏览 Pixiv"}
          onClick={() => setMode(online ? "local" : "online")}
        />
        <SidebarItem
          label="安全模式"
          icon={Lock}
          active={safeMode}
          aria-pressed={safeMode}
          title={safeMode ? "关闭安全模式" : "开启安全模式"}
          onClick={toggleSafeMode}
        />
        <SidebarItem label={themeLabel} icon={ThemeIcon} title={`主题：${themeLabel}`} onClick={cycleTheme} />
        <SidebarItem label="设置" icon={Settings} onClick={() => setSettingsOpen(true)} />
      </div>
    </aside>
  );
}
