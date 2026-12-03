import { useUi } from "../../stores/ui";
import { ONLINE_VIEWS } from "../../views/online";
import { OnlineAuthProvider } from "./OnlineAuth";
import { OnlineSidebar } from "./OnlineSidebar";
import { OnlineTopbar } from "./OnlineTopbar";
import { OnlineViewer } from "./OnlineViewer";

/**
 * 在线模式外壳：与本地 `AppShell` 同一套三段式布局，
 * 侧栏、顶栏宽度与折叠状态共用同一批令牌，翻转过来不跳位置。
 */
export function OnlineShell() {
  const view = useUi((state) => state.onlineView);
  const session = useUi((state) => state.onlineSession);
  const changing = useUi((state) => state.onlineSessionChanging);
  const View = ONLINE_VIEWS[view];

  if (changing) {
    return <div className="grid h-full place-items-center bg-paper text-text-2" role="status">正在更新在线账号…</div>;
  }

  return (
    <OnlineAuthProvider key={session}>
      <div className="flex h-full overflow-hidden bg-paper text-text">
        <OnlineSidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <OnlineTopbar />
          <main className="min-h-0 flex-1 overflow-y-auto">
            <View />
          </main>
        </div>
        {/* 查看器挂在两栏之外：整窗浮层，Esc / 点关闭回到列表 */}
        <OnlineViewer />
      </div>
    </OnlineAuthProvider>
  );
}
