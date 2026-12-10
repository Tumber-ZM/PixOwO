import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Hash, ListFilter, SlidersHorizontal } from "lucide-react";

import { useUi } from "../../stores/ui";
import { Dialog } from "../dialog/Dialog";
import { LayoutToggle } from "../topbar/LayoutToggle";
import { ToolbarSearch, TopbarLayout } from "../topbar/TopbarLayout";
import { Button, Dropdown, IconButton, SegmentedControl, TriButton } from "../ui";
import { IdLookup } from "./IdLookup";
import { ONLINE_LABELS } from "./nav";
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
      <Dropdown label={filterLabel(RANK_MODES.find((item) => item.key === mode)?.label ?? "榜单")}
        items={visible} value={mode} onChange={setMode} ariaLabel="排行榜类型" />
      <IconButton label="自定义榜单" onClick={() => {
        setDraft(modes);
        setCustomOpen(true);
      }}><SlidersHorizontal size={16} /></IconButton>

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

  return <SegmentedControl ariaLabel="推荐来源" value={mode}
    options={[{ value: "home", label: "推荐" }, { value: "r18", label: "R18 发现" }]}
    onChange={(value) => setMode(value === "r18" ? "r18" : "home")} />;
}

function FollowRestrictToggle() {
  const restrict = useUi((state) => state.onlineFollowRestrict);
  const setRestrict = useUi((state) => state.setOnlineFollowRestrict);

  return <SegmentedControl ariaLabel="关注可见范围" value={restrict}
    options={[{ value: "public", label: "公开关注" }, { value: "private", label: "私密关注" }]}
    onChange={(value) => setRestrict(value === "private" ? "private" : "public")} />;
}

function filterLabel(text: string) {
  return <>{text}<ChevronDown size={12} /></>;
}

type SearchDraft = Required<Parameters<ReturnType<typeof useUi.getState>["patchOnlineSearch"]>[0]>;

const SEARCH_DEFAULTS: SearchDraft = { target: "partial", sort: "date_desc", bookmarkMin: "", start: "", end: "" };
const DATE_DAYS = { week: 7, month: 30, year: 365 } as const;

function SearchFilters() {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const target = useUi((state) => state.onlineSearchTarget);
  const sort = useUi((state) => state.onlineSearchSort);
  const bookmarkMin = useUi((state) => state.onlineSearchBookmarkMin);
  const start = useUi((state) => state.onlineSearchStart);
  const end = useUi((state) => state.onlineSearchEnd);
  const patch = useUi((state) => state.patchOnlineSearch);
  const [draft, setDraft] = useState<SearchDraft>(SEARCH_DEFAULTS);
  const [customDate, setCustomDate] = useState(false);
  const preset = datePresetOf(draft.start, draft.end) ?? "custom";
  const dateError = Boolean(draft.start && draft.end && draft.start > draft.end);
  const count = Number(target !== "partial") + Number(sort !== "date_desc") + Number(Boolean(bookmarkMin)) + Number(Boolean(start || end));

  const update = (values: Partial<SearchDraft>) => setDraft((previous) => ({ ...previous, ...values }));

  return (
    <>
      <TriButton className="toolbar-button" active={count > 0} popoverTarget={id} onClick={() => {
        setDraft({ target, sort, bookmarkMin, start, end });
        setCustomDate(false);
      }}>
        <ListFilter size={16} aria-hidden="true" /> 筛选{count > 0 && ` · ${count}`}
      </TriButton>
      <div ref={panel} id={id} popover="auto" className="app-popover artwork-filter" role="dialog" aria-label="在线搜索筛选">
        <form onSubmit={(event) => {
          event.preventDefault();
          if (dateError) return;
          patch(draft);
          panel.current?.hidePopover();
        }}>
          <label className="artwork-filter-row">搜索范围
            <select className="box-input" value={draft.target} onChange={(event) => update({ target: event.currentTarget.value as SearchDraft["target"] })}>
              {TARGETS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="artwork-filter-row">排序
            <select className="box-input" value={draft.sort} onChange={(event) => update({ sort: event.currentTarget.value as SearchDraft["sort"] })}>
              {SORTS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="artwork-filter-row">收藏下限
            <select className="box-input" value={draft.bookmarkMin} onChange={(event) => update({ bookmarkMin: event.currentTarget.value })}>
              {BOOKMARK_STEPS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="artwork-filter-row">日期范围
            <select className="box-input" value={customDate ? "custom" : preset} onChange={(event) => {
              const value = event.currentTarget.value as (typeof DATE_PRESETS)[number]["key"];
              setCustomDate(value === "custom");
              if (value !== "custom") update({ start: value === "all" ? "" : localDate(DATE_DAYS[value]), end: "" });
            }}>
              {DATE_PRESETS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {(preset === "custom" || customDate) && (
            <>
              <label className="artwork-filter-row">开始日期
                <input className="box-input" type="date" value={draft.start} onChange={(event) => update({ start: event.currentTarget.value })} />
              </label>
              <label className="artwork-filter-row">结束日期
                <input className="box-input" type="date" value={draft.end} onChange={(event) => update({ end: event.currentTarget.value })} />
              </label>
            </>
          )}
          {dateError && <p className="mt-2 text-label text-danger-text" role="alert">开始日期需要早于或等于结束日期。</p>}
          <div className="artwork-filter-footer">
            <TriButton active={false} onClick={() => {
              setCustomDate(false);
              setDraft(SEARCH_DEFAULTS);
            }}>重置</TriButton>
            <Button type="submit" variant="primary" disabled={dateError}>应用筛选</Button>
          </div>
        </form>
      </div>
    </>
  );
}

export function OnlineTopbar() {
  const formId = useId();
  const query = useUi((state) => state.onlineQuery);
  const view = useUi((state) => state.onlineView);
  const submitOnlineQuery = useUi((state) => state.submitOnlineQuery);
  const [draft, setDraft] = useState(query);
  const [lookup, setLookup] = useState(false);

  useEffect(() => setDraft(query), [query]);

  return (
    <TopbarLayout title={ONLINE_LABELS[view]} search={view === "search" && (
      <form id={formId} className="toolbar-search-form" onSubmit={(event) => {
        event.preventDefault();
        submitOnlineQuery(draft.trim());
      }}>
        <ToolbarSearch value={draft} onChange={setDraft} placeholder="搜索 Pixiv 作品或标签" onClear={() => {
          setDraft("");
          submitOnlineQuery("");
        }} />
      </form>
    )}>
      {view === "search" && (
        <>
          <TriButton className="toolbar-button" active={false} onClick={() => setLookup(true)}><Hash size={16} /> 按 ID 查找</TriButton>
          <SearchFilters />
          <Button variant="primary" type="submit" form={formId}>搜索</Button>
          <Dialog open={lookup} title="按 ID 查找" confirmLabel="关闭"
            onConfirm={() => setLookup(false)} onCancel={() => setLookup(false)}>
            {lookup && <IdLookup onOpened={() => setLookup(false)} />}
          </Dialog>
        </>
      )}
      {view === "recommended" && <RecommendModeToggle />}
      {view === "ranking" && <RankModeMenu />}
      {(view === "following" || view === "followingUsers") && <FollowRestrictToggle />}
      {view !== "downloads" && view !== "followingUsers" && <LayoutToggle online />}
    </TopbarLayout>
  );
}
