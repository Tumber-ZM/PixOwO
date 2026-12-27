import { useEffect, useRef, useState } from "react";
import { Check, ChevronsUpDown, Database, Search, Settings } from "lucide-react";
import { CMD, call, isAppError } from "../../lib/ipc";
import { useUi } from "../../stores/ui";
import { useLibrarySwitch, type Library } from "../common/LibrarySwitch";
import { Button } from "../shadcn/button";
import { Input } from "../shadcn/input";
import { Popover, PopoverContent, PopoverTrigger } from "../shadcn/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../shadcn/tooltip";

function summary(item: Library) {
  if (item.error) return item.error.includes("未连接") ? "离线" : "不可用";
  return item.counts ? item.counts.works.toLocaleString() + " 件作品" : "数量未知";
}

export function LibrarySwitcher({ legacyCount, importEpoch }: { legacyCount?: number; importEpoch: number }) {
  const collapsed = useUi(s => s.sidebarCollapsed);
  const settingsOpen = useUi(s => s.settingsOpen);
  const epoch = useUi(s => s.statsEpoch);
  const libraryEpoch = useUi(s => s.libraryEpoch);
  const [current, setCurrent] = useState<Library | null>();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Library[]>();
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [switching, setSwitching] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const { activate, confirmation } = useLibrarySwitch(settingsOpen || switching, async job => {
    setSwitching(true);
    try {
      await job();
    } catch (e) {
      useUi.getState().pushToast({ tone: "warning", title: "切换图库失败",
        detail: isAppError(e) || e instanceof Error ? e.message : String(e) });
    } finally {
      setSwitching(false);
    }
  });

  // Refresh the active name after settings changes without probing other libraries.
  useEffect(() => {
    if (settingsOpen) return;
    let cancelled = false;
    void call<Library[]>(CMD.libraryList, { activeOnly: true }).then(result => {
      if (!cancelled) setCurrent(result.find(item => item.active) ?? null);
    }).catch(() => { if (!cancelled) setCurrent(undefined); });
    return () => { cancelled = true; };
  }, [settingsOpen, epoch, libraryEpoch, importEpoch]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void call<Library[]>(CMD.libraryList).then(result => {
      if (cancelled) return;
      setRows(result);
      setCurrent(result.find(item => item.active) ?? null);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [open]);

  const searchable = (rows?.length ?? 0) >= 8;
  useEffect(() => {
    if (open && searchable) search.current?.focus();
  }, [open, searchable]);

  function show(value: boolean) {
    if (value) {
      setRows(undefined);
      setFailed(false);
      setQuery("");
    }
    setOpen(value);
  }

  const name = current === null ? "默认图库" : current?.name || current?.root || "当前图库";
  const detail = switching ? "正在切换…" : current ? summary(current)
    : current === null && legacyCount != null ? legacyCount.toLocaleString() + " 件作品" : "暂无统计";
  const keyword = query.trim().toLowerCase();
  const visible = rows?.filter(item => !keyword || (item.name || item.root).toLowerCase().includes(keyword));
  const trigger = <Button variant="ghost" className="rail-link rail-switch" aria-label={"切换图库，" + name}
    disabled={switching} title={collapsed ? undefined : name}>
    <Database/>
    {!collapsed && <>
      <span className="min-w-0 flex-1 text-left">
        <strong className="block truncate">{name}</strong>
        <span className="block truncate">{detail}</span>
      </span>
      <ChevronsUpDown/>
    </>}
  </Button>;

  return <div className="rail-switch-wrap">
    <Popover open={open} onOpenChange={show}>
      {collapsed ? <Tooltip>
        <TooltipTrigger asChild><PopoverTrigger asChild>{trigger}</PopoverTrigger></TooltipTrigger>
        <TooltipContent side="right"><strong>{name}</strong><br/>{detail}<br/>点击切换图库</TooltipContent>
      </Tooltip> : <PopoverTrigger asChild>{trigger}</PopoverTrigger>}
      <PopoverContent side="right" sideOffset={12} align="start" collisionPadding={10}
        aria-label="切换图库" className="library-picker">
        <div className="px-stat">切换图库</div>
        {searchable && <div className="library-search">
          <Search size={15}/>
          <Input ref={search} aria-label="搜索图库" placeholder="搜索图库…" value={query}
            onChange={e => setQuery(e.currentTarget.value)}/>
        </div>}
        <div className="rail-library-choices" role="group" aria-label="图库列表">
          {!visible?.length && <div className="px-stat" role="status">{failed ? "读取失败，请在图库管理中检查"
            : !rows ? "正在读取图库…" : !rows.length ? "尚未登记图库" : "没有匹配的图库"}</div>}
          {visible?.map(item => <Button key={item.id} variant="ghost"
            aria-current={item.active ? "true" : undefined} disabled={item.active || !!item.error || switching}
            title={[item.name, item.root, item.error].filter(Boolean).join("\n")}
            onClick={() => { show(false); activate(item); }}>
            <Database/>
            <span className="min-w-0 flex-1 text-left">
              <strong className="block truncate">{item.name || item.root}</strong>
              <span className="block truncate">{summary(item)}</span>
            </span>
            {item.active && <Check/>}
          </Button>)}
        </div>
        <div className="library-picker-footer">
          <Button variant="ghost" onClick={() => { show(false); useUi.getState().setSettingsOpen(true, "libraries"); }}>
            <Settings/>图库管理
          </Button>
        </div>
      </PopoverContent>
    </Popover>
    {confirmation}
  </div>;
}
