import { useEffect, useState } from "react";
import { ChevronDown, Search, SlidersHorizontal } from "lucide-react";

import { useUi } from "../../stores/ui";
import { Dialog } from "../dialog/Dialog";
import { LayoutToggle } from "../topbar/LayoutToggle";
import { TopbarLayout } from "../topbar/TopbarLayout";
import { Dropdown, IconButton, TriButton } from "../ui";
import { RANK_MODES } from "./rankModes";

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
  { key: "", label: "不限" },
  { key: "100", label: "100+" },
  { key: "1000", label: "1000+" },
  { key: "5000", label: "5000+" },
] as const;

const DATE_PRESETS = [
  { key: "all", label: "不限" },
  { key: "week", label: "最近一周" },
  { key: "month", label: "最近一月" },
  { key: "year", label: "最近一年" },
  { key: "custom", label: "自定义日期…" },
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
      <div className="flex items-center gap-1">
        {visible.map(({ key, label }) => (
          <TriButton
            key={key}
            className="shrink-0"
            active={mode === key}
            onClick={() => setMode(key)}
          >
            {label}
          </TriButton>
        ))}
        <IconButton
          className="shrink-0"
          label="自定义榜单"
          onClick={() => {
            setDraft(modes);
            setCustomOpen(true);
          }}
        >
          <SlidersHorizontal size={14} />
        </IconButton>
      </div>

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
            勾选要出现在排行榜顶栏的榜单，至少保留一个。设置会记住。
          </p>
          <div className="flex flex-wrap gap-2">
            {RANK_MODES.map(({ key, label }) => (
              <TriButton
                key={key}
                active={draft.includes(key)}
                onClick={() =>
                  setDraft((previous) =>
                    previous.includes(key)
                      ? previous.filter((item) => item !== key)
                      : [...previous, key],
                  )
                }
              >
                {label}
              </TriButton>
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
      <TriButton
        active={mode === "home"}
        onClick={() => setMode("home")}
      >
        推荐
      </TriButton>
      <TriButton
        active={mode === "r18"}
        onClick={() => setMode("r18")}
        title="R18 发现使用「设置 → 网络与账号」中网页登录保存的会话"
      >
        R18 发现
      </TriButton>
    </div>
  );
}

/** 动态 / 关注列表的公开-私密切换 */
function FollowRestrictToggle() {
  const restrict = useUi((state) => state.onlineFollowRestrict);
  const setRestrict = useUi((state) => state.setOnlineFollowRestrict);

  return (
    <div className="flex items-center gap-1">
      <TriButton
        active={restrict === "public"}
        onClick={() => setRestrict("public")}
      >
        公开关注
      </TriButton>
      <TriButton
        active={restrict === "private"}
        onClick={() => setRestrict("private")}
      >
        私密关注
      </TriButton>
    </div>
  );
}

function filterLabel(text: string) {
  return <>{text}<ChevronDown size={12} /></>;
}

/** 搜索筛选与本地排序共用下拉组件。 */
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
  const bookmarkLabel = BOOKMARK_STEPS.find((item) => item.key === bookmarkMin)?.label ?? `${bookmarkMin}+`;
  const preset = datePresetOf(start, end) ?? "custom";
  const dateLabel = preset === "custom" ? "自定义" : DATE_PRESETS.find((item) => item.key === preset)?.label;

  return (
    <>
      <Dropdown label={filterLabel(`范围：${targetLabel}`)} items={TARGETS} value={target}
        onChange={(key) => patch({ target: key })} />
      <Dropdown label={filterLabel(`排序：${sortLabel}`)} items={SORTS} value={sort}
        onChange={(key) => patch({ sort: key })} />
      <Dropdown label={filterLabel(`收藏：${bookmarkLabel}`)} items={BOOKMARK_STEPS} value={bookmarkMin}
        onChange={(key) => patch({ bookmarkMin: key })} />
      <Dropdown label={filterLabel(`日期：${dateLabel}`)} items={DATE_PRESETS} value={preset}
        active={preset !== "all"}
        onChange={(key) => {
          if (key === "custom") {
            setDraftStart(start);
            setDraftEnd(end);
            setDateOpen(true);
          } else {
            const days = { week: 7, month: 30, year: 365 } as const;
            patch({ start: key === "all" ? "" : localDate(days[key]), end: "" });
          }
        }}
      />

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
    <TopbarLayout search={view === "search" && (
      <form
        className="flex min-w-0 items-center gap-2"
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
    )}>
      {view === "search" && <SearchFilters />}
      {view === "recommended" && <RecommendModeToggle />}
      {view === "ranking" && <RankModeMenu />}
      {(view === "following" || view === "followingUsers") && <FollowRestrictToggle />}
      {view !== "downloads" && view !== "followingUsers" && <LayoutToggle online />}
    </TopbarLayout>
  );
}
