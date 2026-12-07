import { ArrowDown, ArrowUp, Search } from "lucide-react";

import { SORT_LABELS, TRI_LABELS, useUi, type SortKey } from "../../stores/ui";
import { Dropdown, TriButton } from "../ui";
import { LayoutToggle } from "./LayoutToggle";
import { TopbarLayout } from "./TopbarLayout";

const SORT_KEYS = Object.keys(SORT_LABELS) as SortKey[];

export function Topbar() {
  const q = useUi((s) => s.q);
  const sort = useUi((s) => s.sort);
  const order = useUi((s) => s.order);
  const r18 = useUi((s) => s.r18);
  const ai = useUi((s) => s.ai);
  const gif = useUi((s) => s.gif);
  const deletedOnly = useUi((s) => s.deletedOnly);

  const setQ = useUi((s) => s.setQ);
  const setSort = useUi((s) => s.setSort);
  const cycleTri = useUi((s) => s.cycleTri);
  const toggleDeletedOnly = useUi((s) => s.toggleDeletedOnly);

  const sortItems = SORT_KEYS.map((key) => ({
    key,
    label: SORT_LABELS[key],
    hint:
      sort === key && key !== "random" ? (order === "desc" ? "降序" : "升序") : undefined,
  }));

  return (
    <TopbarLayout search={(
      <div className="flex min-w-0 items-center gap-2">
        <Search size={16} className="shrink-0 text-text-3" />
        <input
          className="box-input"
          placeholder="搜索标题 / 作者 / 标签 / Pixiv ID…"
          aria-label="搜索标题、作者、标签或 Pixiv ID"
          value={q}
          onChange={(event) => setQ(event.currentTarget.value)}
        />
      </div>
    )}>
      <div className="shrink-0">
        <Dropdown
          label={
            <>
              排序：{SORT_LABELS[sort]}
              {sort !== "random" &&
                (order === "desc" ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
            </>
          }
          items={sortItems}
          value={sort}
          onChange={(key) => setSort(key as SortKey)}
        />
      </div>

      <TriButton className="shrink-0" active={r18 !== "all"} onClick={() => cycleTri("r18")}>
        R18：{TRI_LABELS[r18]}
      </TriButton>
      <TriButton className="shrink-0" active={ai !== "all"} onClick={() => cycleTri("ai")}>
        AI：{TRI_LABELS[ai]}
      </TriButton>
      <TriButton className="shrink-0" active={gif !== "all"} onClick={() => cycleTri("gif")}>
        GIF：{TRI_LABELS[gif]}
      </TriButton>
      <TriButton className="shrink-0" active={deletedOnly} onClick={toggleDeletedOnly}>
        已删除
      </TriButton>

      <LayoutToggle />
    </TopbarLayout>
  );
}
