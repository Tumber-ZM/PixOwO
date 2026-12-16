import { Sparkles } from "lucide-react";

import { EmptyState } from "../../components/common/EmptyState";
import { useTabScroll } from "../../components/layout/ViewStack";
import { OnlineFeed } from "../../components/online/OnlineFeed";
import { useOnlineAuth, useOnlineContentFilters } from "../../components/online/OnlineAuth";
import { ONLINE_LABELS } from "../../components/online/nav";
import { Button } from "../../components/ui";
import { CMD, call } from "../../lib/ipc";
import { useUi } from "../../stores/ui";
import type { OnlinePage } from "../../types/ipc";
import { OnlineEmpty } from "./OnlineEmpty";

/**
 * 推荐：三种来源，顶栏切换。
 *
 * - 插画推荐、漫画推荐：`/v1/illust/recommended`，App 接口，按账号口味给一页；
 * - R18 发现：网页版 `/discovery?mode=r18` 的 ajax 数据，需要网页会话 cookie。
 */
export function Recommended() {
  const { hasToken } = useOnlineAuth();
  const { contentFilters, savingContentFilters, applyContentFilters } = useOnlineContentFilters();
  const openViewer = useUi((state) => state.openOnlineViewer);
  const mode = useUi((state) => state.onlineRecommendedMode);
  const setMode = useUi((state) => state.setOnlineRecommendedMode);
  const active = useUi((state) => state.mode === "online" && state.onlineView === "recommended");
  const refreshSignal = useUi((state) => state.onlineViewActivate.recommended);

  useTabScroll(mode, active && hasToken === true);
  if (!hasToken) return <OnlineEmpty label={ONLINE_LABELS.recommended} icon={Sparkles} />;

  return (
    <>
      {(["home", "manga"] as const).map((source) => (
        <div key={source} hidden={mode !== source}>
          <OnlineFeed
            feedKey={source === "home" ? "recommended" : "recommended:manga"}
            active={active && mode === source}
            refreshSignal={refreshSignal}
            load={(cursor) => call<OnlinePage>(CMD.onlineRecommended, { cursor, manga: source === "manga" })}
            onOpen={openViewer}
            emptyTitle={source === "home" ? "今天没有推荐" : "今天没有漫画推荐"}
            emptyHint="换个时间再来，或者去排行榜看看。"
          />
        </div>
      ))}
      <div hidden={mode !== "r18"}>
        <OnlineFeed
          feedKey="recommended:r18"
          discovery
          active={active && mode === "r18"}
          blockedView={contentFilters.r18 === "hide" && (
            <EmptyState title="当前筛选排除了 R18 作品" hint="可以返回推荐，或调整 R18 筛选后查看发现页。">
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => setMode("home")}>返回推荐</Button>
                <Button variant="primary" disabled={savingContentFilters}
                  onClick={() => void applyContentFilters({ ...contentFilters, r18: "all" })}>将 R18 改为全部</Button>
              </div>
            </EmptyState>
          )}
          refreshSignal={refreshSignal}
          load={(cursor) => call<OnlinePage>(CMD.onlineDiscovery, { mode: "r18", cursor })}
          onOpen={openViewer}
          emptyTitle="R18 发现没有内容"
          emptyHint="请确认 Pixiv 账号已开启 R18 显示。需要更新网页会话时，在「设置 → 网络与账号」点击「网页登录添加账号」。"
        />
      </div>
    </>
  );
}
