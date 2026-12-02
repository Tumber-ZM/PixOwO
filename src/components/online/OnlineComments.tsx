import { ArrowLeft, Heart } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { CMD, call, isAppError } from "../../lib/ipc";
import { useOnlineImage } from "../../lib/onlineImage";
import type { OnlineComment, OnlineCommentPage } from "../../types/ipc";
import { Button, IconButton } from "../ui";

interface OnlineCommentsProps {
  illustId: number;
  onBack: () => void;
}

/** 24px 圆头像：图还没到或没有头像时用名字首字占位，整行不至于空一块 */
function CommentAvatar({ avatar, name }: { avatar: string | null; name: string }) {
  const image = useOnlineImage(avatar);
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-2">
      {image.src ? (
        <img src={image.src} alt="" className="h-full w-full object-cover" />
      ) : (
        <span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>
          {name.trim().slice(0, 1) || "?"}
        </span>
      )}
    </span>
  );
}

/** 评论表情：24px，走现有在线图片缓存；加载失败回退为文字 */
function CommentStamp({ url }: { url: string }) {
  const image = useOnlineImage(url);
  if (image.error) {
    return (
      <span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>
        [表情]
      </span>
    );
  }
  return image.src ? (
    <img src={image.src} alt="表情" className="inline-block h-6 w-6 align-middle" />
  ) : (
    <span className="inline-block h-6 w-6 align-middle rounded bg-surface-2" />
  );
}

/**
 * 评论面板：列表 + 加载更多 + 发布 + 点赞。
 *
 * 点赞先本地乐观切换（`liked` 覆盖服务端的 `is_liked`），失败回滚；
 * 发布成功后重拉第一页，新评论就在顶部。
 */
export function OnlineComments({ illustId, onBack }: OnlineCommentsProps) {
  const [items, setItems] = useState<OnlineComment[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryTarget, setRetryTarget] = useState<"first" | "more">("first");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [liked, setLiked] = useState<Map<number, boolean>>(() => new Map());

  const report = useCallback((reason: unknown) => {
    setError(isAppError(reason) ? reason.message : String(reason));
  }, []);

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await call<OnlineCommentPage>(CMD.onlineIllustComments, { illustId, offset: 0 });
      setItems(page.items);
      setNext(page.next);
    } catch (reason: unknown) {
      report(reason);
      setItems([]);
      setNext(null);
      setRetryTarget("first");
    } finally {
      setLoading(false);
    }
  }, [illustId, report]);

  // 换作品就是换一套评论：草稿、点赞覆盖、列表全部重置，重新拉第一页
  useEffect(() => {
    setDraft("");
    setLiked(new Map());
    setError(null);
    setItems([]);
    setNext(null);
    setLoading(true);
    void loadFirstPage();
  }, [illustId, loadFirstPage]);

  const loadMore = async () => {
    if (loading || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await call<OnlineCommentPage>(CMD.onlineIllustComments, {
        illustId,
        offset: items.length,
      });
      setItems((prev) => [...prev, ...page.items]);
      setNext(page.next);
    } catch (reason: unknown) {
      report(reason);
      setRetryTarget("more");
    } finally {
      setLoadingMore(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      await call(CMD.onlineAddComment, { illustId, comment: text });
      setDraft("");
      await loadFirstPage();
    } catch (reason: unknown) {
      // 失败保留草稿：别让人重打一遍
      report(reason);
    } finally {
      setSending(false);
    }
  };

  const toggleLike = async (comment: OnlineComment) => {
    const target = !(liked.get(comment.id) ?? comment.is_liked);
    setLiked((prev) => new Map(prev).set(comment.id, target));
    setError(null);
    try {
      await call(CMD.onlineCommentLike, { commentId: comment.id, liked: target });
    } catch (reason: unknown) {
      // 失败回滚到服务端状态
      setLiked((prev) => new Map(prev).set(comment.id, !target));
      report(reason);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-6 pt-4">
        <IconButton label="返回详情" onClick={onBack}>
          <ArrowLeft size={16} />
        </IconButton>
        <p className="text-body" style={{ color: "var(--viewer-text)" }}>
          评论
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3">
        {loading && items.length === 0 && (
          <p className="text-micro" style={{ color: "var(--viewer-text-2)" }}>
            加载中…
          </p>
        )}

        {!loading && items.length === 0 && !error && (
          <p className="text-micro text-text-3">还没有评论</p>
        )}

        {items.length > 0 && (
          <ul className="flex flex-col gap-3">
            {items.map((comment) => {
              const isLiked = liked.get(comment.id) ?? comment.is_liked;
              return (
                <li
                  key={comment.id}
                  className="border-b pb-3 last:border-b-0"
                  style={{ borderColor: "var(--viewer-line)" }}
                >
                  <div className="flex items-center gap-2">
                    <CommentAvatar avatar={comment.user_avatar} name={comment.user_name} />
                    <p
                      className="min-w-0 flex-1 truncate text-body"
                      style={{ color: "var(--viewer-text)" }}
                    >
                      {comment.user_name}
                    </p>
                    {comment.date && (
                      <span className="shrink-0 text-micro text-text-3">
                        {comment.date.slice(0, 10)}
                      </span>
                    )}
                  </div>
                  {comment.comment && (
                    <p
                      className="mt-1 whitespace-pre-wrap break-words text-body"
                      style={{ color: "var(--viewer-text-2)" }}
                    >
                      {comment.comment}
                    </p>
                  )}
                  {comment.stamp_url && (
                    <div className="mt-1">
                      <CommentStamp url={comment.stamp_url} />
                    </div>
                  )}
                  <button
                    type="button"
                    className="mt-1 flex items-center gap-1 text-micro"
                    style={{ color: isLiked ? "var(--color-accent-text)" : "var(--viewer-text-2)" }}
                    aria-pressed={isLiked}
                    onClick={() => void toggleLike(comment)}
                  >
                    <Heart size={12} fill={isLiked ? "currentColor" : "none"} />
                    {comment.like_count != null && <span>{comment.like_count}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {next && !loading && (
          <Button className="mt-3 w-full" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? "加载中…" : "加载更多"}
          </Button>
        )}

        {error && (
          <div className="mt-3 flex items-center gap-2">
            <p className="min-w-0 flex-1 text-micro text-danger">{error}</p>
            <Button onClick={() => void (retryTarget === "more" ? loadMore() : loadFirstPage())}>
              重试
            </Button>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t p-4" style={{ borderColor: "var(--viewer-line)" }}>
        <textarea
          className="box-input resize-none"
          rows={2}
          maxLength={500}
          placeholder="写下你的评论…"
          value={draft}
          disabled={sending}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-micro text-text-3">{draft.length}/500</span>
          <Button variant="primary" disabled={sending || !draft.trim()} onClick={() => void send()}>
            {sending ? "发送中…" : "发送"}
          </Button>
        </div>
      </div>
    </div>
  );
}