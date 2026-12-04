import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Download,
  ExternalLink,
  Eye,
  Heart,
  MessageSquare,
  X,
} from "lucide-react";

import { CMD, call, isAppError } from "../../lib/ipc";
import { downloadOnlineIllust } from "../../lib/onlineDownload";
import { resolveOnlineImage, useOnlineImage } from "../../lib/onlineImage";
import { openIllustPage } from "../../lib/pixivWeb";
import { useUi } from "../../stores/ui";
import type { OnlineDetail, OnlineIllust, OnlinePage } from "../../types/ipc";
import { isEditingText, useKeyboardLayer } from "../dialog/useKeyboardLayer";
import { AuthorRow, BadgeRow, DescBlock, SectionTitle, TagList } from "../viewer/info";
import { ViewerImage, type ViewerImageHandle } from "../viewer/ViewerImage";
import { IconButton } from "../ui";
import { useOnlineAuth } from "./OnlineAuth";
import { OnlineComments } from "./OnlineComments";
import { OnlineRelated } from "./OnlineRelated";
import {
  currentGroup,
  groupHas,
  popTrail,
  pushTrail,
  relatedGroup,
  type RelatedScroll,
  type TrailEntry,
} from "./relatedTrail";

/** 相关推荐按作品缓存：返回上一层时直接复用同一批数据，不再请求 */
interface RelatedCacheEntry {
  items: OnlineIllust[] | null;
  failed: boolean;
}

interface OpenMeta {
  expanded: boolean;
  scroll: RelatedScroll;
}

/**
 * 在线作品查看器：信息栏 + 大图，翻页、收藏、跳作者。
 *
 * 大图与每页地址走 `online_illust_detail`（列表接口只给首图），
 * 图片经后端缓存后用 asset 协议显示。
 */
export function OnlineViewer() {
  const item = useUi((state) => state.onlineViewer);
  const close = useUi((state) => state.closeOnlineViewer);
  const openAuthor = useUi((state) => state.openOnlineAuthor);
  const openOnlineViewer = useUi((state) => state.openOnlineViewer);
  const submitOnlineQuery = useUi((state) => state.submitOnlineQuery);
  // 打开查看器的那个分区里的列表：用来切「上一个 / 下一个作品」
  const list = useUi((state) =>
    state.onlineSourceKey ? (state.onlineLists[state.onlineSourceKey] ?? null) : null,
  );
  const onlineBookmarks = useUi((state) => state.onlineBookmarks);
  const setOnlineBookmark = useUi((state) => state.setOnlineBookmark);
  const session = useUi((state) => state.onlineSession);

  const illustId = item?.illust_id ?? null;

  const [detailState, setDetailState] = useState<OnlineDetail | null>(null);
  const [page, setPage] = useState(0);
  const [bookmarked, setBookmarked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<"detail" | "comments">("detail");
  /** 相关推荐展开时占满侧栏内容区；换作品保持展开，关闭查看器后回到紧凑条 */
  const [relatedExpanded, setRelatedExpanded] = useState(false);
  /** 推荐组的历史：每层记住入组前的作品、组、展开状态和滚动位置 */
  const [trail, setTrail] = useState<TrailEntry[]>([]);
  /** 返回上一层时的一次性滚动位置 */
  const [restore, setRestore] = useState<RelatedScroll | null>(null);
  /** 相关推荐按作品缓存：返回上一层复用同一批数据，不重复请求 */
  const [relatedMap, setRelatedMap] = useState<Record<number, RelatedCacheEntry>>({});
  const relatedRef = useRef<Record<number, RelatedCacheEntry>>({});
  const inflightRef = useRef(new Set<number>());

  // 详情按作品 id 对齐：切作品后旧详情立即失效，迟到响应也进不了新作品的界面
  const detail = detailState?.illust_id === item?.illust_id ? detailState : null;

  const isBookmarked = item ? (onlineBookmarks[item.illust_id] ?? bookmarked) : false;

  // 上一 / 下一作品只在「当前所在的那组」里走：根层是源列表，
  // 点推荐进来后是入组时抓到的那批推荐，组内两端就停住，不跨回来源列表。
  const group = currentGroup(trail);
  const groupList = group.kind === "related" ? group.items : list;
  const index =
    item && groupList ? groupList.findIndex((row) => row.illust_id === item.illust_id) : -1;
  const canPrev = index > 0;
  const canNext = index >= 0 && groupList !== null && index < groupList.length - 1;

  /** 打开作品；scroll 非空表示这是「返回上一层」，到父作品后要落回原滚动位置 */
  const openItem = useCallback(
    (next: OnlineIllust, scroll: RelatedScroll | null = null) => {
      setRestore(scroll);
      openOnlineViewer(next);
    },
    [openOnlineViewer],
  );

  const goPrev = useCallback(() => {
    if (index > 0 && groupList) openItem(groupList[index - 1]);
  }, [index, groupList, openItem]);

  const goNext = useCallback(() => {
    if (groupList && index >= 0 && index < groupList.length - 1) openItem(groupList[index + 1]);
  }, [index, groupList, openItem]);

  const imageRef = useRef<ViewerImageHandle>(null);

  // ── 相关推荐数据：按作品缓存，迟到响应只写自己那一轮 ────────────
  const applyRelated = useCallback((id: number, next: RelatedCacheEntry) => {
    relatedRef.current = { ...relatedRef.current, [id]: next };
    setRelatedMap(relatedRef.current);
  }, []);

  // 关闭查看器 / 换账号：历史、缓存与飞行中的请求一起作废。
  // in-flight 换成全新集合，旧请求只能动到自己捕获的那一份。
  const resetRelated = useCallback(() => {
    relatedRef.current = {};
    inflightRef.current = new Set<number>();
    setRelatedMap({});
    setTrail([]);
    setRestore(null);
  }, []);

  // 先清后发：初始化与换账号的重置必须排在当前作品的请求之前
  useEffect(() => {
    if (!item) resetRelated();
  }, [item, resetRelated]);

  useEffect(() => {
    resetRelated();
  }, [session, resetRelated]);

  const requestRelated = useCallback(
    (id: number, force = false) => {
      // 捕获本轮集合：reset 之后，旧请求既写不进缓存，也删不掉新请求的 id
      const inflight = inflightRef.current;
      if (inflight.has(id)) return;
      if (!force && relatedRef.current[id]) return;
      inflight.add(id);
      const at = useUi.getState().onlineSession;
      const isCurrentRound = () =>
        inflightRef.current === inflight && useUi.getState().onlineSession === at;
      applyRelated(id, { items: null, failed: false });
      call<OnlinePage>(CMD.onlineIllustRelated, { illustId: id, cursor: null })
        .then((value) => {
          if (!isCurrentRound()) return;
          applyRelated(id, { items: value.items, failed: false });
        })
        .catch(() => {
          if (!isCurrentRound()) return;
          applyRelated(id, { items: null, failed: true });
        })
        .finally(() => {
          // 只清自己这一轮；集合已被替换时，这次删除与新一轮无关
          inflight.delete(id);
        });
    },
    [applyRelated],
  );

  // 换作品只补这一件的数据；命中缓存（比如返回上一层）直接复用
  useEffect(() => {
    if (illustId === null) return;
    requestRelated(illustId);
  }, [illustId, requestRelated]);

  // 从别处直接换到另一件作品时，旧历史不属于当前组，丢掉以免返回错位
  useEffect(() => {
    if (illustId === null) return;
    setTrail((prev) => {
      const top = prev[prev.length - 1];
      if (top && !groupHas(top.childGroup, illustId)) return [];
      return prev;
    });
  }, [illustId]);

  // 点推荐：把「当时实际能看见的那组」压栈；层内上一 / 下一只在这组里走
  const openFromRelated = useCallback(
    (next: OnlineIllust, members: OnlineIllust[], meta: OpenMeta) => {
      if (!item || next.illust_id === item.illust_id) return;
      setTrail((prev) =>
        pushTrail(prev, {
          parent: item,
          childGroup: relatedGroup(members),
          expanded: meta.expanded,
          scroll: meta.scroll,
        }),
      );
      // 展开态连续浏览：进去后保持展开
      setRelatedExpanded(meta.expanded);
      openItem(next);
    },
    [item, openItem],
  );

  // 返回上一层：作品、父组、展开状态与推荐滚动位置一起恢复
  const goBack = useCallback(() => {
    const top = trail[trail.length - 1];
    if (!top) return;
    setTrail((prev) => popTrail(prev));
    setRelatedExpanded(top.expanded);
    openItem(top.parent, top.scroll);
  }, [trail, openItem]);

  // 提前定义：键盘 `f` 要用，不能等渲染到按钮那里才有
  const toggleBookmark = useCallback(async () => {
    if (!item || busy || session !== useUi.getState().onlineSession) return;
    const nextBookmarked = !isBookmarked;
    setBusy(true);
    try {
      await call(CMD.onlineSetBookmark, {
        illustId: item.illust_id,
        bookmarked: nextBookmarked,
      });
      if (session !== useUi.getState().onlineSession) return;
      setBookmarked(nextBookmarked);
      setOnlineBookmark(item.illust_id, nextBookmarked);
      // 收藏成功且开关打开时，顺带入库一份（下载内部自己去重）
      if (nextBookmarked && useUi.getState().autoDownloadOnBookmark) {
        downloadOnlineIllust({ ...item, is_bookmarked: true });
      }
      setError(null);
    } catch (reason: unknown) {
      setError(isAppError(reason) ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }, [item, busy, isBookmarked, session, setOnlineBookmark]);

  useEffect(() => {
    if (!item) return undefined;
    setPage(0);
    setBookmarked(item.is_bookmarked);
    setDetailState(null);
    setError(null);
    let cancelled = false;
    call<OnlineDetail>(CMD.onlineIllustDetail, { illustId: item.illust_id })
      .then((value) => {
        if (!cancelled) setDetailState(value);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(isAppError(reason) ? reason.message : String(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  // 换作品就回详情：评论面板属于「上一件作品」，不跟着带过去
  useEffect(() => {
    setPanel("detail");
  }, [item?.illust_id]);

  // 关闭查看器后再打开默认回到详情 + 紧凑相关条
  useEffect(() => {
    if (!item) setRelatedExpanded(false);
  }, [item]);

  const { detailQuality } = useOnlineAuth();
  // 列表接口偶尔缺 user 字段（尤其是网页 discovery），详情里作者信息更完整
  const authorId = detail?.author_id || item?.user_id || 0;
  const authorName = detail?.author_name || item?.user_name || "";
  const authorAvatar = detail?.author_avatar ?? item?.user_avatar ?? null;
  const pageCount = detail?.page_count ?? item?.page_count ?? 1;
  // 原图数组可能缺页：长度对不上就退回 1200px 那组，避免页码错位
  const urls = detail
    ? detailQuality === "original" && detail.original_urls.length === detail.image_urls.length
      ? detail.original_urls
      : detail.image_urls
    : item
      ? [item.url_large]
      : [];
  const currentUrl = urls[Math.min(page, Math.max(urls.length - 1, 0))] ?? null;
  const currentImage = useOnlineImage(currentUrl);
  // 头像同样要走后端缓存：WebView 直接请求 i.pximg.net 会被 Referer 校验拒绝
  const authorAvatarImage = useOnlineImage(authorAvatar);

  // 预取下一页：翻页时不必再等一轮网络
  useEffect(() => {
    if (!detail) return;
    const upcoming = detail.image_urls[page + 1];
    if (upcoming) void resolveOnlineImage(upcoming).catch(() => undefined);
  }, [detail, page]);

  const downloadTask = useUi((state) =>
    state.onlineDownloads.find((task) => task.illust_id === illustId),
  );

  // 键位与本地查看器一致：Esc 关闭、←/→ 先翻页再换作品、
  // ↑/↓ 与 ,/. 翻页、+/- 缩放、f 收藏
  const panelRef = useRef<HTMLDivElement>(null);
  useKeyboardLayer(panelRef, {
    open: item !== null,
    onEscape: (event) => {
      if (!isEditingText(event.target)) close();
    },
    onKeyDown: (event) => {
      if (isEditingText(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "+" || event.key === "=" || event.code === "NumpadAdd") {
        event.preventDefault();
        imageRef.current?.zoomIn();
        return;
      }
      if (event.key === "-" || event.key === "_" || event.code === "NumpadSubtract") {
        event.preventDefault();
        imageRef.current?.zoomOut();
        return;
      }
      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          if (page > 0) setPage(page - 1);
          else goPrev();
          break;
        case "ArrowRight":
          event.preventDefault();
          if (page < pageCount - 1) setPage(page + 1);
          else goNext();
          break;
        case "ArrowUp":
        case ",":
          event.preventDefault();
          setPage((current) => Math.max(0, current - 1));
          break;
        case "ArrowDown":
        case ".":
          event.preventDefault();
          setPage((current) => Math.min(pageCount - 1, current + 1));
          break;
        case "f":
        case "F":
          event.preventDefault();
          void toggleBookmark();
          break;
        default:
          break;
      }
    },
  });

  if (!item) return null;

  const title = detail?.title ?? item.title;
  const tags =
    detail?.tags ?? item.tags.map((name) => ({ name, translated_name: null as string | null }));
  // 当前作品的那份相关推荐；尚未拿到响应时为 null，面板据此显示骨架
  const related = illustId === null ? null : (relatedMap[illustId] ?? null);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex"
      data-viewer
      style={{ background: "var(--viewer-bg)" }}
    >
      <aside
        className="flex w-[360px] shrink-0 flex-col border-r"
        style={{ background: "var(--viewer-panel)", borderColor: "var(--viewer-line)" }}
      >
        {/* 评论面板：占用侧栏内容区，自带输入区；底部条仍留在下面 */}
        {panel === "comments" && (
          <OnlineComments
            key={`comments-${item.illust_id}`}
            illustId={item.illust_id}
            onBack={() => setPanel("detail")}
          />
        )}
        <div
          className={
            panel === "comments" || relatedExpanded
              ? "hidden"
              : "min-h-0 flex-1 overflow-y-auto p-6"
          }
        >
          {/* 标题 + 返回上一层（根层隐藏）+ 关闭 */}
          <div className="flex items-start justify-between gap-3">
            <p
              className="line-clamp-3 text-subheading"
              title={title}
              style={{ color: "var(--viewer-text)" }}
            >
              {title}
            </p>
            <div className="flex shrink-0 items-center gap-1">
              {trail.length > 0 && (
                <IconButton label="返回上一层" onClick={goBack}>
                  <ArrowLeft size={16} />
                </IconButton>
              )}
              <IconButton label="关闭（Esc）" onClick={close}>
                <X size={16} />
              </IconButton>
            </div>
          </div>

          {/* 作者行（有头像） */}
          <AuthorRow
            name={authorName}
            avatar={authorAvatarImage.src}
            onClick={() => openAuthor(authorId, authorName)}
          />

          {/* 徽章 */}
          <div className="mt-2">
            <BadgeRow
              r18={item.is_r18}
              ai={item.ai_type === 2}
              gif={item.is_ugoira}
              pages={pageCount}
            />
          </div>

          {/* 数据条：图标 + 千分位数字，一行放下，不再占一整块 */}
          <div
            className="mt-2 flex items-center gap-4 text-label"
            style={{ color: "var(--viewer-text-2)" }}
          >
            <span className="inline-flex items-center gap-1">
              <Heart size={14} />
              {item.total_bookmarks.toLocaleString("en-US")}
            </span>
            <span className="inline-flex items-center gap-1">
              <Eye size={14} />
              {item.total_view.toLocaleString("en-US")}
            </span>
          </div>

          {/* 标签：可点搜索 */}
          {tags.length > 0 && (
            <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
              <SectionTitle
                extra={
                  <span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>
                    共 {tags.length} 个
                  </span>
                }
              >
                标签
              </SectionTitle>
              <TagList
                tags={tags.map((tag) => ({
                  key: tag.name,
                  label: tag.translated_name ?? tag.name,
                  title: `搜索 #${tag.name}`,
                }))}
                onTag={(label) => {
                  // 列表显示翻译名，搜索仍用原始标签名（Pixiv 按原名匹配）
                  const name =
                    tags.find((tag) => (tag.translated_name ?? tag.name) === label)?.name ?? label;
                  close();
                  submitOnlineQuery(name);
                }}
              />
            </section>
          )}

          {/* 描述 */}
          {detail?.description && (
            <section className="mt-4 border-t pt-4" style={{ borderColor: "var(--viewer-line)" }}>
              <SectionTitle>描述</SectionTitle>
              <DescBlock html={detail.description} color="var(--viewer-text-2)" />
            </section>
          )}

          {error && <p className="mt-2 text-micro text-danger">{error}</p>}
        </div>

        {/* 相关推荐：收起时贴在内容区下方，展开时占满内容区；评论面板打开时隐藏但保留数据 */}
        <OnlineRelated
          key={item.illust_id}
          illustId={item.illust_id}
          title={title}
          expanded={relatedExpanded}
          visible={panel === "detail"}
          items={related?.items ?? null}
          failed={related?.failed ?? false}
          restore={restore}
          canGoBack={trail.length > 0}
          onToggle={() => setRelatedExpanded((value) => !value)}
          onClose={close}
          onBack={goBack}
          onRetry={() => requestRelated(item.illust_id, true)}
          onRestored={() => setRestore(null)}
          onOpen={openFromRelated}
        />

        {/* 底部固定条：左侧固定评论，右侧收藏 / 下载 / 浏览器；下载状态贴收藏左侧 */}
        <div
          className="flex shrink-0 items-center gap-2 border-t px-6 py-4"
          style={{ borderColor: "var(--viewer-line)" }}
        >
          {/* 左侧组：评论入口，固定在左，与右侧三个操作分开 */}
          <IconButton className="shrink-0" label="评论" onClick={() => setPanel("comments")}>
            <MessageSquare size={16} />
          </IconButton>
          {/* 下载状态：可收缩地靠右贴收藏；长失败文案单行截断，title 里看全文 */}
          <div className="ml-auto min-w-0">
            {downloadTask?.status === "running" && (
              <span className="block truncate text-micro" style={{ color: "var(--viewer-text-2)" }}>
                下载中…
              </span>
            )}
            {downloadTask?.status === "done" && (
              <span className="block truncate text-micro" style={{ color: "var(--viewer-text-2)" }}>
                已入库
              </span>
            )}
            {downloadTask?.status === "failed" && (
              <span
                className="block truncate text-micro text-danger"
                title={downloadTask.message}
              >
                {downloadTask.message}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <IconButton
              label={isBookmarked ? "已收藏（F）" : "收藏（F）"}
              active={isBookmarked}
              disabled={busy}
              style={{
                color: isBookmarked ? "var(--color-accent)" : "var(--viewer-text-2)",
              }}
              onClick={() => void toggleBookmark()}
            >
              <Bookmark size={16} fill={isBookmarked ? "currentColor" : "none"} />
            </IconButton>
            <IconButton
              label={
                downloadTask?.status === "done"
                  ? "已入库"
                  : downloadTask?.status === "running"
                    ? "下载中…"
                    : "下载到本地"
              }
              disabled={downloadTask?.status === "running" || downloadTask?.status === "done"}
              onClick={() => downloadOnlineIllust(item)}
            >
              <Download size={16} />
            </IconButton>
            <IconButton label="在浏览器打开" onClick={() => openIllustPage(item.illust_id)}>
              <ExternalLink size={16} />
            </IconButton>
          </div>
        </div>
      </aside>

      {/* 图片区与本地查看器共用同一套缩放 / 拖拽 / 换作品交互 */}
      <ViewerImage
        ref={imageRef}
        src={currentImage.src}
        loading={!currentImage.src && !currentImage.error && !error}
        onError={currentImage.handleImageError}
        error={currentImage.error}
        onRetry={currentImage.retry}
        pageIndex={page}
        pageCount={pageCount}
        onPageChange={(next) => setPage(Math.min(Math.max(next, 0), pageCount - 1))}
        onPrevArtwork={goPrev}
        onNextArtwork={goNext}
        canPrevArtwork={canPrev}
        canNextArtwork={canNext}
      />
    </div>
  );
}