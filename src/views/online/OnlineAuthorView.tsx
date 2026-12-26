import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, UserCheck, UserPlus } from "lucide-react";

import { Button as Action } from "../../components/shadcn/button";
import { useScrollToTop, useTabScroll } from "../../components/layout/ViewStack";
import { OnlineFeed } from "../../components/online/OnlineFeed";
import { Button, SegmentedControl } from "../../components/settings/Controls";
import { CMD, call, isAppError } from "../../lib/ipc";
import { useOnlineImage } from "../../lib/onlineImage";
import { openUserPage } from "../../lib/pixivWeb";
import { useUi } from "../../stores/ui";
import type { OnlinePage, OnlineUser } from "../../types/ipc";

function Biography({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [expanded, text]);
  return <div className="profile-bio">
    <p ref={ref} className={expanded ? "" : "line-clamp-2"}>{text}</p>
    {long && <Action type="button" variant="ghost" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? "收起简介" : "展开简介"}</Action>}
  </div>;
}

/** 在线作者页：头像 + 作品数 + 关注 + 作品瀑布流 */
export function OnlineAuthorView({
  userId,
  active = true,
  refreshSignal,
  onBack,
}: {
  userId: number;
  active?: boolean;
  refreshSignal?: number;
  onBack?: () => void;
}) {
  const [type, setType] = useState("illust");
  useTabScroll(type, active);
  const [user, setUser] = useState<OnlineUser | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [userError, setUserError] = useState<string | null>(null);
  const [followed, setFollowed] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [followError, setFollowError] = useState<string | null>(null);
  const { src: avatar, handleImageError: handleAvatarError } = useOnlineImage(user?.avatar);
  const openViewer = useUi((state) => state.openOnlineViewer);

  useEffect(() => {
    let cancelled = false;
    setUser(null);
    setUserError(null);
    setFollowError(null);
    call<OnlineUser>(CMD.onlineUserDetail, { userId })
      .then((value) => {
        if (cancelled) return;
        setUser(value);
        setFollowed(value.is_followed);
        setUserError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setUserError(isAppError(reason) ? reason.message : String(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [userId, attempt]);

  const toggleFollow = async () => {
    if (!user || followBusy) return;
    setFollowBusy(true);
    try {
      await call(CMD.onlineFollowUser, { userId: user.user_id, follow: !followed });
      setFollowed((value) => !value);
      setFollowError(null);
    } catch (reason: unknown) {
      setFollowError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setFollowBusy(false);
    }
  };

  return (
    <div className="flex flex-col">
      <header className="online-profile">
        {onBack && <Button className="profile-back" icon={<ArrowLeft />} onClick={onBack}>返回</Button>}
        <div className="profile-summary">
          <span className="profile-avatar" aria-hidden>
            {avatar ? <img src={avatar} alt="" onError={handleAvatarError} />
              : Array.from(user?.name.trim() || "…")[0].toUpperCase()}
          </span>
          <div className="profile-identity">
            <h2>{user?.name ?? (userError ? "作者信息加载失败" : "正在读取作者信息…")}</h2>
            <p>UID {userId}</p>
          </div>
          <div className="profile-actions">
            {onBack && <Button variant={followed ? "outline" : "primary"} disabled={!user || followBusy}
              onClick={() => void toggleFollow()} aria-pressed={followed}
              title={followed ? "取消关注（公开关注）" : "关注该作者（公开关注）"}
              icon={followed ? <UserCheck /> : <UserPlus />}>
              {followBusy ? "处理中…" : followed ? "已关注" : "关注"}
            </Button>}
            <Button icon={<ExternalLink />} onClick={() => openUserPage(userId)}
              title="在系统浏览器打开作者主页">在浏览器打开</Button>
          </div>
        </div>
        {user && <div className="profile-stats">
          <span><b>{user.total_illusts.toLocaleString()}</b> 插画</span>
          {user.total_manga != null && <span><b>{user.total_manga.toLocaleString()}</b> 漫画</span>}
          <span><b>{user.total_follows.toLocaleString()}</b> 关注</span>
        </div>}
        {user?.comment?.trim() && <Biography key={userId} text={user.comment.trim()} />}
        {userError && <p role="alert" className="text-label text-danger">{userError}
          <Button onClick={() => setAttempt(n => n + 1)}>重试</Button></p>}
        {followError && <p role="alert" className="text-label text-danger">{followError}</p>}
      </header>
      <div className="profile-types">
        <SegmentedControl ariaLabel="作品类型" value={type}
          options={[{ value: "illust", label: "插画" }, { value: "manga", label: "漫画" }]}
          onChange={setType} />
      </div>
      {["illust", "manga"].map((source) => (
        <div key={userId + source} hidden={type !== source}>
          <OnlineFeed
            feedKey={`author:${userId}:${source}`}
            active={active && type === source}
            refreshSignal={refreshSignal}
            load={(cursor) => call<OnlinePage>(CMD.onlineUserIllusts, { userId, cursor, manga: source === "manga" })}
            onOpen={openViewer}
            emptyTitle={source === "manga" ? "这位作者还没有公开漫画" : "这位作者还没有公开插画"}
            emptyHint="切换作品类型，或者去推荐与排行榜看看。"
          />
        </div>
      ))}
    </div>
  );
}

/** 作者详情使用独立的滚动位置，回退时交还来源页。 */
export function VisitedOnlineAuthor() {
  const author = useUi((state) => state.onlineAuthor);
  const active = useUi((state) => state.mode === "online" && state.onlineView === "mine" && Boolean(state.onlineAuthor));
  const onBack = useUi((state) => state.returnFromOnlineAuthor);
  const scrollToTop = useScrollToTop();
  const authorId = author?.id;

  useEffect(() => {
    if (authorId !== undefined) scrollToTop();
  }, [authorId, scrollToTop]);

  return authorId === undefined ? null : (
    <OnlineAuthorView key={authorId} userId={authorId} active={active} onBack={onBack} />
  );
}
