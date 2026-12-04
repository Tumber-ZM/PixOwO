import { Sparkles } from "lucide-react";

import { OnlineFeed } from "../../components/online/OnlineFeed";
import { useOnlineAuth } from "../../components/online/OnlineAuth";
import { ONLINE_LABELS } from "../../components/online/nav";
import { CMD, call } from "../../lib/ipc";
import { useUi } from "../../stores/ui";
import type { OnlinePage } from "../../types/ipc";
import { OnlineEmpty } from "./OnlineEmpty";

/**
 * 推荐：两种来源，顶栏切换。
 *
 * - 推荐：`/v1/illust/recommended`，App 接口，按账号口味给一页；
 * - R18 发现：网页版 `/discovery?mode=r18` 的 ajax 数据，需要网页会话 cookie。
 */
export function Recommended() {
  const { hasToken } = useOnlineAuth();
  const openViewer = useUi((state) => state.openOnlineViewer);
  const mode = useUi((state) => state.onlineRecommendedMode);
  const active = useUi((state) => state.mode === "online" && state.onlineView === "recommended");
  const refreshSignal = useUi((state) => state.onlineViewActivate.recommended);

  if (!hasToken) return <OnlineEmpty label={ONLINE_LABELS.recommended} icon={Sparkles} />;

  if (mode === "r18") {
    return (
      <OnlineFeed
        feedKey="recommended:r18"
        discovery
        active={active}
        refreshSignal={refreshSignal}
        load={(cursor) => call<OnlinePage>(CMD.onlineDiscovery, { mode: "r18", cursor })}
        onOpen={openViewer}
        emptyTitle="R18 发现没有内容"
        emptyHint="请确认 Pixiv 账号已开启 R18 显示。需要更新网页会话时，在「设置 → 网络与账号」点击「网页登录添加账号」。"
      />
    );
  }

  return (
    <OnlineFeed
      feedKey="recommended"
      active={active}
      refreshSignal={refreshSignal}
      load={(cursor) => call<OnlinePage>(CMD.onlineRecommended, { cursor })}
      onOpen={openViewer}
      emptyTitle="今天没有推荐"
      emptyHint="换个时间再来，或者去排行榜看看。"
    />
  );
}
