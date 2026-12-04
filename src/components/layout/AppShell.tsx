import type { ComponentType } from "react";

import { useUi, type ViewKey } from "../../stores/ui";
import { Authors } from "../../views/Authors";
import { BookmarkSubs } from "../../views/BookmarkSubs";
import { Favorites } from "../../views/Favorites";
import { Gallery } from "../../views/Gallery";
import { Local } from "../../views/Local";
import { Tags } from "../../views/Tags";
import { ViewStack } from "./ViewStack";
import { Sidebar } from "../sidebar/Sidebar";
import { PageTopbar, isPageSearchView } from "../topbar/PageTopbar";
import { Topbar } from "../topbar/Topbar";
import { ToastHost } from "../ui/Toast";

const VIEWS: Record<ViewKey, ComponentType> = {
  gallery: Gallery,
  authors: Authors,
  tags: Tags,
  favorites: Favorites,
  bookmarkSubs: BookmarkSubs,
  local: Local,
};

const VIEW_ORDER = Object.keys(VIEWS) as ViewKey[];

export function AppShell() {
  const view = useUi((state) => state.view);
  const mode = useUi((state) => state.mode);
  const nestedView = useUi((state) => state.nestedView);

  return (
    <div className="flex h-full overflow-hidden bg-paper text-text">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 列表页用页面自己的搜索框顶替全局筛选条；进入子列表后交还 */}
        {isPageSearchView(view) && !nestedView ? <PageTopbar view={view} /> : <Topbar />}
        {/* 访问过的页面只切显示不卸载：切回来保留列表、分页与滚动位置 */}
        <ViewStack
          active={view}
          order={VIEW_ORDER}
          visible={mode === "local"}
          render={(key) => {
            const View = VIEWS[key];
            return <View />;
          }}
        />
      </div>
      <ToastHost />
    </div>
  );
}
