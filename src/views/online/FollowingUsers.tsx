import { useCallback, useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";

import { EmptyState } from "../../components/common/EmptyState";
import { useOnlineAuth } from "../../components/online/OnlineAuth";
import { ONLINE_LABELS } from "../../components/online/nav";
import { CMD, call, isAppError } from "../../lib/ipc";
import { useOnlineImage } from "../../lib/onlineImage";
import { useUi } from "../../stores/ui";
import type { OnlineUserBrief, OnlineUserPage } from "../../types/ipc";
import { OnlineEmpty } from "./OnlineEmpty";

function UserRow({ user, onOpen }: { user: OnlineUserBrief; onOpen: () => void }) {
  const { src } = useOnlineImage(user.avatar);
  return (
    <button
      type="button"
      className="flex items-center gap-3 rounded-card border border-line px-3 py-2.5 text-left transition-colors hover:bg-surface-2"
      onClick={onOpen}
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-2 text-micro text-text-2">
        {src ? (
          <img src={src} alt="" className="h-full w-full object-cover" />
        ) : (
          (user.name.trim().charAt(0) || "?").toUpperCase()
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="truncate-1 block text-body text-text">{user.name}</span>
        {user.comment && (
          <span className="truncate-1 block text-micro text-text-3">{user.comment}</span>
        )}
      </span>
      <span className="shrink-0 text-micro text-text-3">Pixiv {user.user_id}</span>
    </button>
  );
}

/**
 * 关注列表：当前账号关注的作者。公开 / 私密在顶栏切换。
 * 点一位作者进作者页（复用「我的主页」那套视图）。
 */
export function FollowingUsers() {
  const { hasToken } = useOnlineAuth();
  const restrict = useUi((state) => state.onlineFollowRestrict);
  const openAuthor = useUi((state) => state.openOnlineAuthor);

  const [items, setItems] = useState<OnlineUserBrief[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);

  const inflight = useRef(false);
  const generation = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (cursor?: string) => {
      if (inflight.current) return;
      inflight.current = true;
      setLoading(true);
      const started = generation.current;
      try {
        const page = await call<OnlineUserPage>(CMD.onlineFollowingUsers, { restrict, cursor });
        if (started !== generation.current) return;
        setItems((previous) => {
          const seen = new Set(previous.map((row) => row.user_id));
          return [...previous, ...page.items.filter((row) => !seen.has(row.user_id))];
        });
        setNext(page.next);
        setError(null);
      } catch (reason: unknown) {
        if (started !== generation.current) return;
        setError(isAppError(reason) ? reason.message : String(reason));
        setNext(null);
      } finally {
        if (started === generation.current) {
          inflight.current = false;
          setLoading(false);
          setLoadedOnce(true);
        }
      }
    },
    [restrict],
  );

  // 切换公开/私密：清空重来，在途请求作废
  useEffect(() => {
    generation.current += 1;
    inflight.current = false;
    setItems([]);
    setNext(null);
    setError(null);
    setLoadedOnce(false);
    void load(undefined);
  }, [load]);

  useEffect(() => {
    const element = sentinel.current;
    if (!element) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (inflight.current || !next || loading) return;
        void load(next);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [load, next, loading]);

  if (!hasToken) return <OnlineEmpty label={ONLINE_LABELS.followingUsers} icon={Users} />;

  return (
    <div className="flex flex-col gap-4 px-6 py-4">
      {error && <p className="text-micro text-danger">{error}</p>}

      {items.length > 0 && (
        <div className="flex flex-col gap-2">
          {items.map((user) => (
            <UserRow
              key={user.user_id}
              user={user}
              onOpen={() => openAuthor(user.user_id, user.name)}
            />
          ))}
        </div>
      )}

      {items.length === 0 && loadedOnce && !error && (
        <EmptyState
          title={restrict === "public" ? "还没有关注任何人" : "没有私密关注"}
          hint={
            restrict === "public"
              ? "去作者页点「关注」，这里就会出现。"
              : "私密关注只有自己能看见，在作者页关注时用的是公开关注。"
          }
          icon={Users}
        />
      )}

      <div
        ref={sentinel}
        className="flex h-10 items-center justify-center text-micro text-text-3"
      >
        {loading && "加载中…"}
        {!loading && items.length > 0 && !next && "没有更多了"}
      </div>
    </div>
  );
}