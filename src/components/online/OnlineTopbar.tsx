import { useId, useState } from "react";
import { Hash, ListFilter, RefreshCw, SlidersHorizontal } from "lucide-react";

import { ONLINE_CONTENT_FILTER_DEFAULTS } from "../../lib/onlineFilters";
import { TRI_LABELS, useUi } from "../../stores/ui";
import type { OnlineContentFilters } from "../../types/ipc";
import { Dialog } from "../dialog/Dialog";
import { LayoutToggle } from "../topbar/LayoutToggle";
import { OnlineSearchBox } from "./OnlineSearchBox";
import { TopbarLayout } from "../topbar/TopbarLayout";
import { Button, IconButton, SegmentedControl, Select } from "../settings/Controls";
import { Button as Tool } from "../shadcn/button";
import { Input } from "../shadcn/input";
import { Badge } from "../shadcn/badge";
import { Popover, PopoverTrigger, PopoverContent } from "../shadcn/popover";
import { IdLookup } from "./IdLookup";
import { ONLINE_LABELS } from "./nav";
import { useOnlineContentFilters } from "./OnlineAuth";
import { RANK_MODES } from "./rankModes";

function optionsFor(items: readonly {key: string; label: string}[]) {
  return items.map(({key, label}) => ({value: key, label}));
}

const TARGETS = [
  { key: "all", label: "综合" },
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
      <Select options={visible.map(({key,label}) => ({value:key,label}))}
        value={mode} onChange={setMode} ariaLabel="排行榜类型" />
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
              <Tool type="button" variant="outline" className="px-tool"
                key={key}
                aria-pressed={draft.includes(key)} data-active={draft.includes(key)} disabled={draft.length === 1 && draft.includes(key)}
                onClick={() =>
                  setDraft((previous) =>
                    previous.includes(key)
                      ? previous.filter((item) => item !== key)
                      : [...previous, key],
                  )
                }
              >
                {label}
              </Tool>
            ))}
          </div>
        </div>
      </Dialog>
    </>
  );
}

/** 推荐页的来源切换 */
function RecommendModeToggle() {
  const mode = useUi((state) => state.onlineRecommendedMode);
  const setMode = useUi((state) => state.setOnlineRecommendedMode);

  return <SegmentedControl ariaLabel="推荐来源" value={mode}
    options={[{ value: "home", label: "插画推荐" }, { value: "r18", label: "R18 发现" }]}
    onChange={(value) => setMode(value === "r18" ? "r18" : "home")} />;
}

function FollowRestrictToggle() {
  const restrict = useUi((state) => state.onlineFollowRestrict);
  const setRestrict = useUi((state) => state.setOnlineFollowRestrict);

  return <SegmentedControl ariaLabel="关注可见范围" value={restrict}
    options={[{ value: "public", label: "公开关注" }, { value: "private", label: "私密关注" }]}
    onChange={(value) => setRestrict(value === "private" ? "private" : "public")} />;
}

type SearchDraft = Required<Parameters<ReturnType<typeof useUi.getState>["patchOnlineSearch"]>[0]>;

const SEARCH_DEFAULTS: SearchDraft = { target: "all", authorMatch: "smart", sort: "date_desc", bookmarkMin: "", start: "", end: "" };
const DATE_DAYS = { week: 7, month: 30, year: 365 } as const;
const CONTENT_FILTER_FIELDS = [
  { key: "r18", label: "R18（含 R18G）" },
  { key: "ai", label: "AI 生成" },
] as const;

function OnlineFilters({ includeSearch = false }: { includeSearch?: boolean }) {
  const [open, setOpen] = useState(false);
  const byAuthor = useUi((s) => s.onlineQuery.conditions.some((c) => c.kind === "author"));
  const authorMatch = useUi((state) => state.onlineAuthorMatch);
  const target = useUi((state) => state.onlineSearchTarget);
  const sort = useUi((state) => state.onlineSearchSort);
  const bookmarkMin = useUi((state) => state.onlineSearchBookmarkMin);
  const start = useUi((state) => state.onlineSearchStart);
  const end = useUi((state) => state.onlineSearchEnd);
  const patch = useUi((state) => state.patchOnlineSearch);
  const { contentFilters, canFilterContent, savingContentFilters, applyContentFilters } = useOnlineContentFilters();
  const [draft, setDraft] = useState<SearchDraft>(SEARCH_DEFAULTS);
  const [contentDraft, setContentDraft] = useState(contentFilters);
  const [customDate, setCustomDate] = useState(false);
  const preset = datePresetOf(draft.start, draft.end) ?? "custom";
  const dateError = includeSearch && Boolean(draft.start && draft.end && draft.start > draft.end);
  const searchCount = Number(target !== "all") + Number(authorMatch !== "smart") + Number(!byAuthor && sort !== "date_desc") + Number(Boolean(bookmarkMin)) + Number(Boolean(start || end));
  const contentCount = Number(contentFilters.r18 !== "all") + Number(contentFilters.ai !== "all");
  const count = (includeSearch ? searchCount : 0) + (canFilterContent ? contentCount : 0);

  const update = (values: Partial<SearchDraft>) => setDraft((previous) => ({ ...previous, ...values }));

  if (!includeSearch && !canFilterContent) return null;

  return (
    <Popover open={open} onOpenChange={next => {
      if (next) {
        setDraft({ target, authorMatch, sort, bookmarkMin, start, end });
        setContentDraft(contentFilters);
        setCustomDate(false);
      }
      setOpen(next);
    }}>
      <PopoverTrigger asChild>
        <Tool type="button" variant="outline" className="px-tool" data-active={count > 0}>
          <ListFilter size={16} aria-hidden /> 筛选
          {count > 0 && <Badge variant="secondary">{count}</Badge>}
        </Tool>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} collisionPadding={12} className="online-filters"
        aria-label={includeSearch ? "在线搜索筛选" : "在线作品筛选"}>
        <form onSubmit={async (event) => {
          event.preventDefault();
          if (dateError || savingContentFilters) return;
          if (canFilterContent && !await applyContentFilters(contentDraft)) return;
          if (includeSearch) patch(draft);
          setOpen(false);
        }}>
          <fieldset disabled={savingContentFilters}>
            {canFilterContent && <h3>内容偏好</h3>}
            {canFilterContent && CONTENT_FILTER_FIELDS.map(({ key, label }) => (
              <div className="artwork-filter-row" key={key}>
                <span>{label}</span>
                <Select ariaLabel={label} value={contentDraft[key]}
                  options={Object.entries(TRI_LABELS).map(([value, label]) => ({ value, label }))}
                  onChange={value => setContentDraft(previous => ({
                    ...previous, [key]: value as OnlineContentFilters[typeof key],
                  }))} />
              </div>
            ))}
            {includeSearch && canFilterContent && (
              <p className="mb-3 mt-1 text-micro text-text-2">R18 和 AI 选项适用于当前账号的在线作品列表。</p>
            )}
            {includeSearch && (
              <>
                <h3>搜索条件</h3>
                <div className="artwork-filter-row">普通关键词范围
                  <Select ariaLabel="普通关键词范围" value={draft.target} options={optionsFor(TARGETS)}
                    onChange={target => update({ target: target as SearchDraft["target"] })} />
                </div>
                <div className="artwork-filter-row">作者匹配
                  <Select ariaLabel="作者匹配" value={draft.authorMatch} options={[
                    {value:"smart",label:"智能匹配"}, {value:"exact",label:"精确匹配"}, {value:"fuzzy",label:"模糊匹配"},
                  ]} onChange={authorMatch => update({ authorMatch: authorMatch as SearchDraft["authorMatch"] })} />
                </div>
                <div className="artwork-filter-row">排序
                  <Select ariaLabel="排序" disabled={byAuthor} value={byAuthor ? "date_desc" : draft.sort}
                    options={optionsFor(SORTS)} onChange={sort => update({ sort: sort as SearchDraft["sort"] })} />
                </div>
                <div className="artwork-filter-row">收藏下限
                  <Select ariaLabel="收藏下限" value={draft.bookmarkMin} options={optionsFor(BOOKMARK_STEPS)}
                    onChange={bookmarkMin => update({ bookmarkMin })} />
                </div>
                <div className="artwork-filter-row">日期范围
                  <Select ariaLabel="日期范围" value={customDate ? "custom" : preset} options={optionsFor(DATE_PRESETS)}
                    onChange={raw => {
                      const value = raw as (typeof DATE_PRESETS)[number]["key"];
                      setCustomDate(value === "custom");
                      if (value !== "custom") update({ start: value === "all" ? "" : localDate(DATE_DAYS[value]), end: "" });
                    }} />
                </div>
                {(preset === "custom" || customDate) && (
                  <>
                    <label className="artwork-filter-row">开始日期
                      <Input className="box-input" type="date" value={draft.start} onChange={(event) => update({ start: event.currentTarget.value })} />
                    </label>
                    <label className="artwork-filter-row">结束日期
                      <Input className="box-input" type="date" value={draft.end} onChange={(event) => update({ end: event.currentTarget.value })} />
                    </label>
                  </>
                )}
                {dateError && <p className="mt-2 text-label text-danger-text" role="alert">开始日期需要早于或等于结束日期。</p>}
              </>
            )}
          </fieldset>
          <div className="artwork-filter-footer">
            <Button disabled={savingContentFilters} onClick={() => {
              setCustomDate(false);
              setDraft(SEARCH_DEFAULTS);
              setContentDraft(ONLINE_CONTENT_FILTER_DEFAULTS);
            }}>重置</Button>
            <Button type="submit" variant="primary" disabled={dateError || savingContentFilters}>
              {savingContentFilters ? "应用中…" : "应用筛选"}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function OnlineTopbar() {
  const formId = useId();
  const view = useUi((state) => state.onlineView);
  const refresh = useUi(state => state.activateOnlineView);
  const visiting = useUi(state => state.onlineView === "mine" && !!state.onlineAuthor);
  const [lookup, setLookup] = useState(false);


  return (
    <TopbarLayout title={visiting ? "作者主页" : ONLINE_LABELS[view]} search={view === "search" && (
      <OnlineSearchBox formId={formId} />
    )}>
      {view === "search" && (
        <>
          <Tool type="button" variant="outline" className="px-tool" onClick={() => setLookup(true)}><Hash size={16} /> 按 ID 查找</Tool>
          <OnlineFilters includeSearch />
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
      {["recommended", "ranking", "following", "followingUsers", "bookmarks"].includes(view) && (
        <IconButton label="刷新列表" onClick={() => refresh(view)}><RefreshCw size={15} /></IconButton>
      )}
      {view !== "search" && view !== "downloads" && <OnlineFilters key={view} />}
      {view !== "downloads" && view !== "followingUsers" && <LayoutToggle online />}
    </TopbarLayout>
  );
}
