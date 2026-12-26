import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, ListFilter, X } from "lucide-react";

import { ARTWORK_FILTER_DEFAULTS, SORT_LABELS, TRI_LABELS, useUi, type ArtworkFilters, type SortKey, type TriState } from "../../stores/ui";
import {Button} from "../shadcn/button";
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem} from "../shadcn/dropdown-menu";
import {Popover,PopoverTrigger,PopoverContent} from "../shadcn/popover";
import {ToggleGroup,ToggleGroupItem} from "../shadcn/toggle-group";
import {Separator} from "../shadcn/separator";
import { LayoutToggle } from "./LayoutToggle";
import { ToolbarSearch, TopbarLayout } from "./TopbarLayout";

const SORT_KEYS = Object.keys(SORT_LABELS) as SortKey[];
const TRI_FILTERS = [
  { key: "r18", label: "R18" },
  { key: "ai", label: "AI 生成" },
  { key: "gif", label: "动图" },
] as const;

function ArtworkFilter() {
  const [open,setOpen] = useState(false);
  const r18 = useUi((state) => state.r18);
  const ai = useUi((state) => state.ai);
  const gif = useUi((state) => state.gif);
  const deletedOnly = useUi((state) => state.deletedOnly);
  const setArtworkFilters = useUi((state) => state.setArtworkFilters);
  const [draft, setDraft] = useState<ArtworkFilters>(ARTWORK_FILTER_DEFAULTS);
  const count = Number(r18 !== "all") + Number(ai !== "all") + Number(gif !== "all") + Number(deletedOnly);

  return (
    <Popover open={open} onOpenChange={next=>{
      if(next)setDraft({r18,ai,gif,deletedOnly});
      setOpen(next)
    }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="px-tool" data-active={count>0}>
          <ListFilter/>筛选{count>0&&<b>{count}</b>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="px-filter" aria-label="筛选作品">
        <form onSubmit={event=>{event.preventDefault();setArtworkFilters(draft);setOpen(false)}}>
          <div><strong>筛选作品</strong>
            <Button type="button" variant="ghost" size="icon" aria-label="关闭筛选" onClick={()=>setOpen(false)}><X/></Button>
          </div>
          {TRI_FILTERS.map(({key,label})=><div key={key}>
            <span>{label}</span>
            <ToggleGroup className="px-segments" type="single" aria-label={label} value={draft[key]}
              onValueChange={v=>{if(v)setDraft(prev=>({...prev,[key]:v as TriState}))}}>
              {Object.entries(TRI_LABELS).map(([value,text])=><ToggleGroupItem key={value} value={value}>{text}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>)}
          <div><span>已删除作品</span>
            <ToggleGroup type="single" aria-label="已删除作品" className="px-segments" value={draft.deletedOnly?"only":"all"}
              onValueChange={v=>{if(v)setDraft(prev=>({...prev,deletedOnly:v==="only"}))}}>
              <ToggleGroupItem value="all">全部作品</ToggleGroupItem>
              <ToggleGroupItem value="only">仅已删除</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <Separator/>
          <div><Button type="button" variant="ghost" onClick={()=>setDraft(ARTWORK_FILTER_DEFAULTS)}>重置</Button>
          <Button type="submit">应用筛选</Button></div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function Topbar({ title, count, back, batch, localFiles = false }: {
  title: string;
  count?: string;
  back?: ReactNode;
  batch?: ReactNode;
  localFiles?: boolean;
}) {
  const q = useUi((state) => state.q);
  const sort = useUi((state) => state.sort);
  const order = useUi((state) => state.order);
  const setQ = useUi((state) => state.setQ);
  const setSort = useUi((state) => state.setSort);
  const sortItems = SORT_KEYS.map((key) => ({
    key,
    label: SORT_LABELS[key],
    hint: sort === key && key !== "random" ? (order === "desc" ? "降序" : "升序") : undefined,
  }));

  if (batch) return <TopbarLayout title={title} count={count} back={back}>{batch}</TopbarLayout>;

  return (
    <TopbarLayout title={title} count={count} back={back} search={(
      <ToolbarSearch
        value={q}
        onChange={setQ}
        onClear={() => setQ("")}
        placeholder={localFiles ? "搜索文件" : "搜索标题、作者、标签或 ID"}
      />
    )}>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="px-tool" aria-label={`排序：${SORT_LABELS[sort]}`}>
            {sort !== "random" && (order === "desc" ? <ArrowDown/> : <ArrowUp/>)}
            {SORT_LABELS[sort]} <ChevronDown/>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="px-sort">
          {sortItems.map(({key,label,hint})=><DropdownMenuItem key={key} onSelect={()=>setSort(key)}>
            {key===sort?<Check/>:<span className="w-4"/>}{label}
            {hint&&<small className="ml-auto">{hint}</small>}
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <ArtworkFilter />
      <LayoutToggle />
    </TopbarLayout>
  );
}
