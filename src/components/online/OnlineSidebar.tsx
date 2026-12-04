import {
  HardDrive,
  Lock,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sun,
  type LucideIcon,
} from "lucide-react";

import { useUi, type Theme } from "../../stores/ui";
import { planOnlineSidebar } from "../../lib/viewNav";
import { IconButton } from "../ui";
import { useOnlineAuth } from "./OnlineAuth";
import { ONLINE_NAV } from "./nav";

const THEME_META: Record<Theme, { label: string; Icon: LucideIcon }> = {
  light: { label: "浅色", Icon: Sun },
  dark: { label: "深色", Icon: Moon },
  system: { label: "跟随系统", Icon: Monitor },
};

/**
 * 在线模式侧栏（`06-界面规格.md` §1 的在线变体）。
 *
 * 宽度与折叠状态和本地侧栏共用一套变量，翻转后两侧栏位置不跳。
 */
export function OnlineSidebar() {
  const collapsed = useUi((state) => state.sidebarCollapsed);
  const view = useUi((state) => state.onlineView);
  const setOnlineView = useUi((state) => state.setOnlineView);
  const activateOnlineView = useUi((state) => state.activateOnlineView);
  const clearOnlineAuthor = useUi((state) => state.clearOnlineAuthor);
  const onlineAuthor = useUi((state) => state.onlineAuthor);
  const setMode = useUi((state) => state.setMode);
  const toggleSidebar = useUi((state) => state.toggleSidebar);
  const setSettingsOpen = useUi((state) => state.setSettingsOpen);
  const theme = useUi((state) => state.theme);
  const cycleTheme = useUi((state) => state.cycleTheme);
  const safeMode = useUi((state) => state.safeMode);
  const toggleSafeMode = useUi((state) => state.toggleSafeMode);
  const { hasToken } = useOnlineAuth();

  // 折叠态要居中，但 .nav-item 自带 `padding: 0 14px`，utility 优先级盖不住，只能内联覆盖
  const itemStyle = collapsed ? { justifyContent: "center", padding: 0 } : undefined;
  const { label: themeLabel, Icon: ThemeIcon } = THEME_META[theme];

  return (
    <aside
      className="flex shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-overlay ease-pa"
      style={{ width: collapsed ? "var(--sidebar-w-collapsed)" : "var(--sidebar-w)" }}
    >
      <div
        className={`flex h-12 shrink-0 items-center px-4 ${collapsed ? "justify-center" : "justify-between"}`}
      >
        {!collapsed && (
          <span className="flex items-baseline gap-2 text-body text-text">
            PixOwO
            <span className="text-micro text-text-3">在线</span>
          </span>
        )}
        <IconButton
          label={collapsed ? "展开侧栏" : "折叠侧栏"}
          onClick={toggleSidebar}
        >
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </IconButton>
      </div>

      <nav className="mt-6 flex flex-col gap-1 px-2">
        {ONLINE_NAV.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            className="nav-item"
            data-active={view === key}
            style={itemStyle}
            onClick={() => {
              // 正在看别的作者时点「我的主页」= 普通地回自己，不是刷新别人的列表
              const intent = planOnlineSidebar(view, key, onlineAuthor !== null);
              if (intent === "back-to-self") {
                clearOnlineAuthor();
                return;
              }
              if (intent === "navigate") {
                if (key === "mine") clearOnlineAuthor();
                setOnlineView(key);
                return;
              }
              // 重复点击当前项：刷新当前查询（保留筛选与搜索词）
              activateOnlineView(key);
            }}
            title={label}
          >
            <Icon size={16} />
            {!collapsed && <span>{label}</span>}
          </button>
        ))}
      </nav>

      <div className="mt-auto flex flex-col gap-1 px-2 pb-3">
        {!collapsed && (
          <p className="px-2 pb-2 text-micro text-text-3">
            {hasToken === null
              ? "正在读取账号…"
              : hasToken
                ? "已连接 Pixiv 账号"
                : "未配置 Pixiv Token"}
          </p>
        )}

        <button
          type="button"
          className="nav-item"
          style={itemStyle}
          onClick={() => setMode("local")}
          title="返回本地模式"
        >
          <HardDrive size={16} />
          {!collapsed && <span>返回本地</span>}
        </button>

        <button
          type="button"
          className="nav-item"
          style={itemStyle}
          onClick={toggleSafeMode}
          data-active={safeMode}
          title={safeMode ? "关闭安全模式" : "开启安全模式（模糊所有图片）"}
        >
          <Lock size={16} />
          {!collapsed && <span>安全模式</span>}
        </button>

        <button
          type="button"
          className="nav-item"
          style={itemStyle}
          onClick={cycleTheme}
          title={`主题：${themeLabel}`}
        >
          <ThemeIcon size={16} />
          {!collapsed && <span>主题：{themeLabel}</span>}
        </button>

        <button
          type="button"
          className="nav-item"
          style={itemStyle}
          onClick={() => setSettingsOpen(true)}
          title="设置"
        >
          <Settings size={16} />
          {!collapsed && <span>设置</span>}
        </button>
      </div>
    </aside>
  );
}