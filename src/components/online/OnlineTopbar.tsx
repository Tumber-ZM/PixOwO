import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Search } from "lucide-react";

import { useUi } from "../../stores/ui";
import { Dialog } from "../dialog/Dialog";
import { RANK_MODES, RANK_MODE_LABELS } from "./rankModes";

/** 顶栏里的小下拉：和本地排序菜单同一套 tri-btn + 浮层样式 */
function Menu({
  label,
  active,
  width = "w-44",
  children,
}: {
  label: ReactNode;
  active?: boolean;
  width?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        className="tri-btn inline-flex items-center gap-1"
        data-active={active}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {label}
        <ChevronDown size={12} />
      </button>
      {open && (
        <div
          className={`absolute left-0 top-full z-20 mt-2 ${width} rounded-btn border border-line bg-surface p-1`}
          onClick={() => setOpen(false)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function MenuItem({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-center justify-between rounded-btn px-3 py-2 text-label text-text-2 hover:bg-surface-2"
      onClick={onClick}
    >
      <span>{children}</span>
      {active && <span className="text-micro text-text-3">当前</span>}
    </button>
  );
}

const TARGETS = [
  { key: "partial", label: "标签·部分" },
  { key: "exact", label: "标签·精确" },
  { key: "title", label: "标题/简介" },
] as const;

const SORTS = [
  { key: "date_desc", label: "最新" },
  { key: "popular_desc", label: "热门" },
  { key: "date_asc", label: "最早" },
] as const;

const BOOKMARK_STEPS = [
  { value: "", label: "不限" },
  { value: "100", label: "100+" },
  { value: "1000", label: "1000+" },
  { value: "5000", label: "5000+" },
] as const;

const DATE_PRESETS = [
  { key: "all", label: "不限" },
  { key: "week", label: "最近一周" },
  { key: "month", label: "最近一月" },
  { key: "year", label: "最近一年" },
] as const;

/** 本地时区的 YYYY-MM-DD（不能用 toISOString，会差一天） */
function localDate(daysAgo: number): string {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 当前日期区间对应的预设；自定义区间返回 null */
function datePresetOf(start: string, end: string): string | null {
  if (!start && !end) return "all";
  const today = localDate(0);
  if (end && end !== today) return null;
  if (!start) return null;
  if (start === localDate(7)) return "week";
  if (start === localDate(30)) return "month";
  if (start === localDate(365)) return "year";
  return null;
}

function RankModeMenu() {
  const mode = useUi((state) => state.onlineRankMode);
  const modes = useUi((state) => state.onlineRankModes);
  const setMode = useUi((state) => state.setOnlineRankMode);
  const setModes = useUi((state) => state.setOnlineRankModes);

  const [customOpen, setCustomOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(modes);
  // 只显示用户勾选过的榜单，顺序按官方顺序
  const visible = RANK_MODES.filter(({ key }) => modes.includes(key));

  return (
    <>
      <Menu
        label={`榜单：${RANK_MODE_LABELS[mode] ?? "日榜"}`}
        width="w-48"
      >
        {visible.map(({ key, label }) => (
          <MenuItem key={key} active={mode === key} onClick={() => setMode(key)}>
            {label}
          </MenuItem>
        ))}
        <div className="my-1 h-px bg-line" />
        <button
          type="button"
          className="flex w-full items-center rounded-btn px-3 py-2 text-label text-text-2 hover:bg-surface-2"
          onClick={() => {
            setDraft(modes);
            setCustomOpen(true);
          }}
        >
          自定义榜单…
        </button>
      </Menu>

      <Dialog
        open={customOpen}
        title="自定义榜单"
        confirmLabel="保存"
        onConfirm={() => {
          setModes(draft);
          setCustomOpen(false);
        }}
        onCancel={() => setCustomOpen(false)}
      >
        <div className="flex flex-col gap-3">
          <p className="text-micro text-text-2">
            勾选要出现在榜单菜单里的模式，至少保留一个。设置会记住。
          </p>
          <div className="flex flex-wrap gap-2">
            {RANK_MODES.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                className="tri-btn"
                data-active={draft.includes(key)}
                onClick={() =>
                  setDraft((previous) =>
                    previous.includes(key)
                      ? previous.filter((item) => item !== key)
                      : [...previous, key],
                  )
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </Dialog>
    </>
  );
}

/** 推荐页的两种来源切换 */
function RecommendModeToggle() {
  const mode = useUi((state) => state.onlineRecommendedMode);
  const setMode = useUi((state) => state.setOnlineRecommendedMode);

  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className="tri-btn"
        data-active={mode === "home"}
        onClick={() => setMode("home")}
      >
        推荐
      </button>
      <button
        type="button"
        className="tri-btn"
        data-active={mode === "r18"}
        onClick={() => setMode("r18")}
        title="网页版 discovery 的 R18 发现，需要在设置 → 在线填网页会话"
      >
        R18 发现
      </button>
    </div>
  );
}

/** 动态 / 关注列表的公开-私密切换 */
function FollowRestrictToggle() {
  const restrict = useUi((state) => state.onlineFollowRestrict);
  const setRestrict = useUi((state) => state.setOnlineFollowRestrict);

  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className="tri-btn"
        data-active={restrict === "public"}
        onClick={() => setRestrict("public")}
      >
        公开关注
      </button>
      <button
        type="button"
        className="tri-btn"
        data-active={restrict === "private"}
        onClick={() => setRestrict("private")}
      >
        私密关注
      </button>
    </div>
  );
}

/** 搜索筛选：四个紧凑下拉，样式与本地画廊顶栏一致 */
function SearchFilters() {
  const target = useUi((state) => state.onlineSearchTarget);
  const sort = useUi((state) => state.onlineSearchSort);
  const bookmarkMin = useUi((state) => state.onlineSearchBookmarkMin);
  const start = useUi((state) => state.onlineSearchStart);
  const end = useUi((state) => state.onlineSearchEnd);
  const patch = useUi((state) => state.patchOnlineSearch);

  const [dateOpen, setDateOpen] = useState(false);
  const [draftStart, setDraftStart] = useState(start);
  const [draftEnd, setDraftEnd] = useState(end);

  const targetLabel = TARGETS.find((item) => item.key === target)?.label ?? "标签·部分";
  const sortLabel = SORTS.find((item) => item.key === sort)?.label ?? "最新";
  const bookmarkLabel =
    BOOKMARK_STEPS.find((item) => item.value === bookmarkMin)?.label ??
    (bookmarkMin ? `${bookmarkMin}+` : "不限");
  const preset = datePresetOf(start, end);
  const dateLabel =
    preset === "custom" || preset === null
      ? "自定义"
      : (DATE_PRESETS.find((item) => item.key === preset)?.label ?? "不限");

  return (
    <>
      <Menu label={`范围：${targetLabel}`}>
        {TARGETS.map((item) => (
          <MenuItem
            key={item.key}
            active={target === item.key}
            onClick={() => patch({ target: item.key })}
          >
            {item.label}
          </MenuItem>
        ))}
      </Menu>

      <Menu label={`排序：${sortLabel}`}>
        {SORTS.map((item) => (
          <MenuItem
            key={item.key}
            active={sort === item.key}
            onClick={() => patch({ sort: item.key })}
          >
            {item.label}
          </MenuItem>
        ))}
      </Menu>

      <Menu label={`收藏：${bookmarkLabel}`}>
        {BOOKMARK_STEPS.map((item) => (
          <MenuItem
            key={item.label}
            active={bookmarkMin === item.value}
            onClick={() => patch({ bookmarkMin: item.value })}
          >
            {item.label}
          </MenuItem>
        ))}
      </Menu>

      <Menu label={`日期：${dateLabel}`} active={preset !== null && preset !== "all"}>
        {DATE_PRESETS.map((item) => (
          <MenuItem
            key={item.key}
            active={preset === item.key}
            onClick={() => {
              if (item.key === "all") patch({ start: "", end: "" });
              else if (item.key === "week") patch({ start: localDate(7), end: "" });
              else if (item.key === "month") patch({ start: localDate(30), end: "" });
              else patch({ start: localDate(365), end: "" });
            }}
          >
            {item.label}
          </MenuItem>
        ))}
        <div className="my-1 h-px bg-line" />
        <button
          type="button"
          className="flex w-full items-center rounded-btn px-3 py-2 text-label text-text-2 hover:bg-surface-2"
          onClick={() => {
            setDraftStart(start);
            setDraftEnd(end);
            setDateOpen(true);
          }}
        >
          自定义日期…
        </button>
      </Menu>

      <Dialog
        open={dateOpen}
        title="日期范围"
        confirmLabel="应用"
        onConfirm={() => {
          patch({ start: draftStart, end: draftEnd });
          setDateOpen(false);
        }}
        onCancel={() => setDateOpen(false)}
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-2">
            <span className="text-micro text-text-2">开始日期</span>
            <input
              className="box-input"
              type="date"
              value={draftStart}
              onChange={(event) => setDraftStart(event.currentTarget.value)}
            />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-micro text-text-2">结束日期（留空 = 到今天）</span>
            <input
              className="box-input"
              type="date"
              value={draftEnd}
              onChange={(event) => setDraftEnd(event.currentTarget.value)}
            />
          </label>
        </div>
      </Dialog>
    </>
  );
}

/**
 * 在线模式顶栏：全局搜索 + 各分区自己的快捷控件。
 *
 * 排行榜模式和搜索筛选都是紧凑下拉，不再用表单输入框撑高顶栏。
 */
export function OnlineTopbar() {
  const query = useUi((state) => state.onlineQuery);
  const view = useUi((state) => state.onlineView);
  const submitOnlineQuery = useUi((state) => state.submitOnlineQuery);
  const [draft, setDraft] = useState(query);

  // 从搜索历史点回来时 query 会变，输入框跟着走
  useEffect(() => {
    setDraft(query);
  }, [query]);

  return (
    <header className="flex h-topbar shrink-0 items-center gap-3 border-b border-line bg-paper px-6">
      {view === "search" && (
        <>
          <form
            className="flex min-w-0 max-w-[320px] flex-1 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submitOnlineQuery(draft.trim());
            }}
          >
            <Search size={16} className="shrink-0 text-text-3" />
            <input
              className="box-input"
              placeholder="搜索 Pixiv 作品 / 标签…"
              value={draft}
              onChange={(event) => setDraft(event.currentTarget.value)}
              aria-label="搜索 Pixiv 作品或标签"
            />
          </form>
          <SearchFilters />
        </>
      )}

      {view === "recommended" && <RecommendModeToggle />}
      {view === "ranking" && <RankModeMenu />}
      {(view === "following" || view === "followingUsers") && <FollowRestrictToggle />}
    </header>
  );
}