import { useEffect, useRef, useState } from "react";
import { Database, FolderOpen, Plus, RefreshCw, TriangleAlert } from "lucide-react";
import { call, CMD, isAppError, type Selection } from "../../../lib/ipc";
import { switchLibrary } from "../../../lib/onlineDownload";
import { ActionMenu } from "../../ui/ActionMenu";
import { Dialog } from "../../dialog/Dialog";
import { Input } from "../../shadcn/input";
import { Button, SectionCard, Switch } from "../Controls";

type Library = {
  id: string;
  name: string | null;
  root: string;
  active: boolean;
  selection: Selection;
  counts: { works: number; images: number; authors: number } | null;
  error: string | null;
};

type Maintenance =
  | { type: "rename"; item: Library; name: string }
  | { type: "detach"; item: Library }
  | { type: "relocate"; item: Library; root: string };

type Mode = "create" | "add";
const message = (e: unknown) => isAppError(e) || e instanceof Error ? e.message : String(e);

export function LibrarySection({ dirty = false, saving = false }: { dirty?: boolean; saving?: boolean }) {
  const [confirmStop, setConfirmStop] = useState<{ item: Library; relocation?: string }>();
  const [action, setAction] = useState<Maintenance>();
  const [rows, setRows] = useState<Library[]>();
  const [mode, setMode] = useState<Mode>();
  const [name, setName] = useState("");
  const [root, setRoot] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const serial = useRef(0);
  const creating = mode === "create";

  async function run(label: string, job: () => Promise<void>) {
    const ticket = ++serial.current;
    setBusy(label);
    setError("");
    setNotice("");
    try {
      await job();
    } catch (e) {
      if (ticket === serial.current) setError(message(e));
    } finally {
      if (ticket === serial.current) setBusy("");
    }
  }

  function refresh() {
    return run("正在读取图库…", async () => {
      const ticket = serial.current;
      const libraries = await call<Library[]>(CMD.libraryList);
      if (ticket === serial.current) setRows(libraries);
    });
  }

  useEffect(() => {
    void refresh();
    return () => { serial.current++; };
  }, []);

  function activate(item: Library, stopSharing = false, relocation?: string) {
    if (busy || saving || dirty || mode || (!relocation && (item.active || item.error))) return;
    void run("正在切换图库…", async () => {
      const ticket = serial.current;
      try {
        await switchLibrary(item.selection, item.id, stopSharing, relocation);
      } catch (e) {
        if (!stopSharing && isAppError(e) && e.code === "SHARING_ACTIVE") {
          if (ticket === serial.current) setConfirmStop({ item, relocation });
          return;
        }
        throw e;
      }
    });
  }

  function chooseLocation(item: Library) {
    void run("正在选择目录…", async () => {
      const root = await call<string | null>(CMD.pickDirectory);
      if (root) setAction({ type: "relocate", item, root });
    });
  }

  function maintain() {
    if (!action || busy) return;
    setAction(undefined);
    const { item } = action;
    if (action.type === "relocate" && item.active) {
      activate(item, false, action.root);
      return;
    }
    void run("正在更新图库登记…", async () => {
      const id = item.id;
      if (action.type === "rename") {
        await call(CMD.libraryRename, { id, name: action.name.trim() });
        setNotice("已更新本机显示名称。");
      } else if (action.type === "detach") {
        await call(CMD.libraryDetach, { id });
        setNotice("已移除本机登记，图库文件仍保留在原目录。");
      } else {
        await call(CMD.libraryRelocate, { id, root: action.root });
        setNotice("已更新图库位置。");
      }
      setRows(await call<Library[]>(CMD.libraryList));
    });
  }

  function edit(next?: Mode) {
    setMode(next);
    setName("");
    setRoot("");
    setError("");
    setNotice("");
  }

  function pick() {
    void run("正在选择目录…", async () => {
      const selected = await call<string | null>(CMD.pickDirectory);
      if (selected) setRoot(selected);
    });
  }

  function submit() {
    if (!mode || !root || busy || (creating && !name.trim())) return;
    void run(creating ? "正在创建图库…" : "正在校验图库…", async () => {
      const id = creating
        ? await call<string>(CMD.libraryCreate, { root, name: name.trim() })
        : await call<string>(CMD.libraryAdd, { root });
      edit();
      setNotice("图库已登记，当前图库保持不变。");
      const libraries = await call<Library[]>(CMD.libraryList);
      setRows(libraries);
      const added = libraries.find(item => item.id === id);
      if (added?.name) setNotice("已登记「" + added.name + "」，当前图库保持不变。");
    });
  }

  const locked = !!busy || !!mode || !!confirmStop || !!action;
  return <div className="flex flex-col gap-4">
    <SectionCard title="本地图库" description="登记信息保存在此设备。创建和添加会立即生效，当前图库保持不变。">
      <div className="flex flex-wrap items-center gap-2 py-3">
        <Button icon={<Plus size={16}/>} disabled={!!busy || !!mode} onClick={() => edit("create")}>创建新图库</Button>
        <Button icon={<FolderOpen size={16}/>} disabled={!!busy || !!mode} onClick={() => edit("add")}>添加已有图库</Button>
        <Button className="ml-auto" icon={<RefreshCw size={15}/>} disabled={!!busy} onClick={() => void refresh()}>刷新</Button>
      </div>
      {mode && <div className="flex flex-col gap-3 border-t border-line py-3">
        <p className="text-label text-text-2">{creating
          ? "选择一个空目录。图库数据库和缓存将存放在目录内的 .pixowo 文件夹中。"
          : "选择包含 .pixowo 的图片目录。请先在其他设备上关闭该图库。"}</p>
        {creating && <label className="flex flex-col gap-1 text-label">图库名称
          <Input className="box-input" maxLength={64} value={name} placeholder="例如 插画收藏" disabled={!!busy}
            onChange={e => setName(e.currentTarget.value)}/>
        </label>}
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 break-all text-label text-text-2">{root || "尚未选择目录"}</span>
          <Button onClick={pick} disabled={!!busy}>选择目录</Button>
        </div>
        <div className="flex justify-end gap-2">
          <Button disabled={!!busy} onClick={() => edit()}>取消</Button>
          <Button variant="primary" onClick={submit} disabled={!!busy || !root || (creating && !name.trim())}>
            {creating ? "确认创建" : "确认添加"}
          </Button>
        </div>
      </div>}
      {(busy || notice) && <p className="break-all text-label text-text-2" role="status">{busy || notice}</p>}
      {error && <p className="break-all text-label text-danger-text" role="alert">{error}</p>}
    </SectionCard>

    {rows && <SectionCard title={"已登记图库 · " + rows.length}>
      {dirty
        ? <p className="py-3 text-label text-danger-text" role="status">请先保存或放弃设置修改，再切换图库。</p>
        : <p className="py-3 text-label text-text-2">一次只能启用一个图库。切换成功后将重新加载窗口。</p>}
      {!rows.some(item => item.active) && <p className="py-3 text-label text-text-2">当前未启用独立图库。新登记的图库默认未启用。</p>}
      {rows.map(item => <div key={item.id} className="field flex items-start gap-3">
        {item.error ? <TriangleAlert className="shrink-0 text-danger-text" size={18}/> : <Database className="shrink-0 text-text-2" size={18}/>}
        <div className="min-w-0 flex-1">
          <div className="break-all font-medium">{item.name || "无法读取图库"}</div>
          <div className="mt-1 break-all text-label text-text-2">{item.root}</div>
          {item.counts && <div className="mt-1 text-label text-text-2">
            {item.counts.works.toLocaleString()} 件作品 · {item.counts.images.toLocaleString()} 张图片 · {item.counts.authors.toLocaleString()} 位作者
          </div>}
          {item.error && <div className="mt-1 break-all text-label text-danger-text">{item.error}</div>}
        </div>
        <span className={"shrink-0 rounded-md px-2 py-1 text-label " + (item.active ? "bg-accent-soft text-accent-text" : "text-text-2")}>
          {item.active ? "已启用" : "未启用"}
        </span>
        <Switch label={"启用图库 " + (item.name || item.root)} checked={item.active}
          disabled={item.active || !!item.error || !!busy || !!mode || saving || dirty || !!confirmStop}
          onChange={checked => { if (checked) activate(item); }}/>
        <ActionMenu label={"管理图库 " + (item.name || item.root)} items={[
          { label: "打开图库目录", disabled: locked || !!item.error, onSelect: () =>
            void run("正在打开目录…", () => call<void>(CMD.openInFolder, { path: item.root })) },
          { label: "重命名", disabled: locked, onSelect: () =>
            setAction({ type: "rename", item, name: item.name ?? "" }) },
          { label: "重新定位", disabled: locked || (item.active && (saving || dirty)),
            onSelect: () => chooseLocation(item) },
          { label: "移除图库", danger: true, disabled: locked || item.active,
            title: item.active ? "请先切换到其他图库" : undefined,
            onSelect: () => setAction({ type: "detach", item }) },
        ]}/>
      </div>)}
    </SectionCard>}
    <Dialog open={!!action} title={action?.type === "rename" ? "重命名图库" : action?.type === "detach" ? "移除图库？" : "重新定位图库"}
      confirmLabel={action?.type === "rename" ? "保存名称" : action?.type === "detach" ? "确认移除" : "确认定位"}
      confirmDisabled={action?.type === "rename" && (!action.name.trim() || action.name.trim() === action.item.name)}
      danger={action?.type === "detach"} busy={!!busy} onCancel={() => setAction(undefined)} onConfirm={maintain}>
      {action && <div className="flex flex-col gap-3 break-all">
        <p>{action.item.name || "无法读取图库"}</p>
        <p className="text-label text-text-2">{action.item.root}</p>
        {action.type === "rename" && <>
          <Input aria-label="图库显示名称" value={action.name} maxLength={64} className="box-input"
            onChange={e => setAction({ ...action, name: e.currentTarget.value })}/>
          <p>仅更改本机显示名称。移除后重新添加会恢复图库的默认名称。</p>
        </>}
        {action.type === "detach" && <p>仅移除此设备上的登记。原图、图库数据库和缓存均会保留，以后可以重新添加。</p>}
        {action.type === "relocate" && <>
          <p>新位置</p>
          <p className="text-label text-text-2">{action.root}</p>
          <p>请选择已搬迁的原图库目录。验证图库编号后只更新路径，不移动文件。{action.item.active && "成功后将重新加载窗口。"}</p>
        </>}
      </div>}
    </Dialog>
    <Dialog open={!!confirmStop} title="停止共享并切换图库？" confirmLabel="停止共享并切换"
      busy={!!busy || saving || dirty} onCancel={() => setConfirmStop(undefined)}
      onConfirm={() => {
        if (!confirmStop) return;
        setConfirmStop(undefined);
        activate(confirmStop.item, true, confirmStop.relocation);
      }}>
      <p className="break-all">{confirmStop?.relocation ? "重新定位当前图库" : "切换到「" + confirmStop?.item.name + "」"}前会停止局域网共享，已连接的设备将断开。切换后需手动重新开启共享。</p>
    </Dialog>
  </div>;
}
