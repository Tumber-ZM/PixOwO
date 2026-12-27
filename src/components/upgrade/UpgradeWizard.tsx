import { Channel } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Database, FolderOpen, ShieldCheck, TriangleAlert } from "lucide-react";
import { call, CMD, isAppError } from "../../lib/ipc";
import { freezeForUpgrade } from "../../lib/onlineDownload";
import type { AccountView } from "../../types/ipc";
import { Dialog } from "../dialog/Dialog";
import { Input } from "../shadcn/input";
import { Button } from "../shadcn/button";
import { Checkbox } from "../ui/Checkbox";
import "./upgrade.css";

const phases = {
  Started: "正在创建恢复备份", BackedUp: "正在转换图片路径和图库资源",
  Converted: "正在迁移设备任务", Imported: "正在核对原图与数据库",
  Verified: "正在发布图库", Published: "正在复核已发布的图库", Active: "正在完成登记",
  Reverting: "正在恢复旧库", Reverted: "已恢复旧库",
};
type Phase = keyof typeof phases;
type Totals = { works: number; images: number; authors: number };
type Task = { kind: "Subscription" | "Download"; id: number };
type Status = Totals & {
  phase: Phase | null; id: string | null; root: string | null; name: string;
  recovery: string | null; pending: Task[]; available: boolean; published: boolean; sharing: boolean;
};
type Review = Totals & {
  token: string; missing: string[]; unassigned: string[]; subscriptions: number; downloads: number;
};
const status = () => call<Status>(CMD.libraryUpgradeStatus);
const message = (e: unknown) => isAppError(e) || e instanceof Error ? e.message : String(e);
const deferKey = "pixowo:deferred-library-upgrade";

function Stats({ totals }: { totals: Totals }) {
  return <div className="upgrade-stats">
    {[[totals.works, "作品"], [totals.images, "图片"], [totals.authors, "作者"]].map(([n,label]) =>
      <div key={label}><strong>{n.toLocaleString()}</strong>{label}</div>)}
  </div>;
}

function Files({title, files}: {title:string; files:string[]}) {
  return files.length ? <details>
    <summary>{title} · {files.length}</summary>
    <ul>{files.map(file => <li key={file}>{file}</li>)}</ul>
  </details> : null;
}

export function UpgradeWizard({noticeOpen}: {noticeOpen:boolean}) {
  const [open,setOpen] = useState(false);
  const [data,setData] = useState<Status>();
  const [name,setName] = useState("");
  const [review,setReview] = useState<Review>();
  const [approved,setApproved] = useState(false);
  const [undo,setUndo] = useState(false);
  const [busy,setBusy] = useState("");
  const [error,setError] = useState("");
  const [changed,setChanged] = useState(false);
  const [accounts,setAccounts] = useState<AccountView[]>([]);
  const [account,setAccount] = useState("");
  const running = useRef(false);
  const serial = useRef(0);
  const active = data?.phase === "Active";
  const recovering = !!data?.phase && !active;
  const reversing = undo || data?.phase === "Reverting";
  const hasIssues = !!(review?.missing.length || review?.unassigned.length);
  const user = accounts.find(a => a.id === account);

  useEffect(() => {
    const show = async (manual:boolean) => {
      if (running.current) return;
      const ticket = ++serial.current;
      try {
        const s = await status();
        if (ticket !== serial.current) return;
        if (!manual && (s.phase === "Active" || !s.available ||
          (!s.phase && (!s.root || localStorage.getItem(deferKey) === s.root)))) return;
        setData(s); setName(s.name); setOpen(true); setError(""); setUndo(false);
        setReview(undefined); setApproved(false); setAccount("");
      } catch (e) {
        if (ticket === serial.current && manual) { setData(undefined); setOpen(true); setError(message(e)); }
      }
    };
    const manual = () => void show(true);
    window.addEventListener("pixowo:library-upgrade",manual);
    void show(false);
    return () => { serial.current++; window.removeEventListener("pixowo:library-upgrade",manual); };
  }, []);

  useEffect(() => {
    if (!open || !active || !data?.pending.length) return;
    void call<AccountView[]>(CMD.listAccounts)
      .then(rows => setAccounts(rows.filter(a => a.has_token && a.pixiv_user_id)))
      .catch(e => setError(message(e)));
  },[active,open,data?.pending.length]);

  const close = () => {
    if (running.current) return;
    if (undo) {setUndo(false); setError(""); return;}
    if (changed) {window.location.reload(); return;}
    if (!data?.phase && data?.root) localStorage.setItem(deferKey,data.root);
    setOpen(false);
  };

  async function run(label:string, job:()=>Promise<void>, freeze=true) {
    if (running.current) return;
    running.current=true;
    setBusy(label); setError("");
    let release: (()=>void) | undefined;
    try {
      if (freeze) release=freezeForUpgrade();
      await job();
    } catch(e) {
      setError(message(e));
      setReview(undefined); setApproved(false);
      try {
        const s=await status();
        setData(s);
        if (s.phase) setName(s.name);
        if (s.phase === "Active" && !active) setChanged(true);
      } catch { /* retain the original error and the recovery controls */ }
    } finally {
      release?.(); setBusy(""); running.current=false;
    }
  }

  function confirm() {
    if (!data) {setOpen(false); window.dispatchEvent(new Event("pixowo:library-upgrade")); return;}
    if (reversing) {
      void run("正在恢复旧库",async () => {
        await call(CMD.libraryUpgradeRollback,{id:data.id});
        if (data.root) localStorage.setItem(deferKey,data.root);
        window.location.reload();
      });
    } else if (active || !data.available) close();
    else if (!review && !data.published) {
      void run("正在校验图片、数据库与资源",async () => {
        const result=await call<Review>(CMD.libraryUpgradeReview);
        setReview(result); setApproved(false);
      });
    } else {
      void run(phases.Started, async () => {
        const onProgress = new Channel<Phase>();
        onProgress.onmessage = phase => {if (running.current) setBusy(phases[phase]);};
        const s=await call<Status>(CMD.libraryUpgradeApply,{name:name.trim(),token:review?.token ?? null,onProgress});
        setData(s); setReview(undefined); setChanged(true); localStorage.removeItem(deferKey);
      });
    }
  }

  const title = reversing ? "放弃本次升级" : active ? changed ? "图库升级完成" : "独立图库" :
    recovering ? "继续上次升级" : review ? "核对升级内容" : "升级你的图库";
  const action = reversing ? "确认放弃升级" : !data ? "重试" : active ? changed ? "进入图库" : "完成" :
    !data.available ? "知道了" : data.published ? "继续登记" : review ? "开始升级" : "检查图库";
  const needsStop = !!data?.available && data.sharing && (reversing || !active);
  const blocked = needsStop || (!!data && !reversing && !active && data.available &&
    (!data.root || !name.trim() || (hasIssues && !approved)));

  return <Dialog open={open && !noticeOpen} title={title} busy={!!busy} danger={reversing}
    confirmLabel={action} confirmDisabled={blocked} onConfirm={confirm}
    cancelLabel={undo ? "返回" : data?.phase || !data?.available ? "关闭" : "稍后升级"}
    onCancel={close}
    secondaryLabel={recovering && !reversing ? "放弃本次升级" : review ? "上一步" : undefined}
    onSecondary={() => {setError(""); if (data?.phase) setUndo(true); else setReview(undefined);}}>
    <div className="upgrade-body">
      {busy ? <div className="upgrade-busy" role="status">
        <Database size={26}/><strong>{busy}</strong>
        <progress aria-label={busy}/><span>请保持硬盘连接，等待此步骤完成。</span>
      </div> : <>
        {data && (reversing ? <>
          <p>将停止本次升级并恢复使用原数据库。已发布的图库副本和恢复备份会保留，原图不会移动。</p>
          <p>如果文件校验失败，程序会停止操作并保留现场。</p>
        </> : !data.available ? <p>还没有可升级的本地作品。请先设置图片目录并扫描作品。</p> : <>
          {active ? <p className="upgrade-line"><CheckCircle2/>{data.name} · 独立存储已启用</p> :
            recovering ? <p>上次升级尚未完成。可以继续升级，也可以放弃本次升级并使用旧库。{data.published && "已找到发布的副本，将重新核对后登记。"}</p> :
            <p>将作品资料和图片放在同一目录，今后可以一起搬迁。账号和订阅记录继续保存在本机。</p>}
          {(!recovering || review) && <Stats totals={review ?? data}/>}
          {!data.phase && !review && <label className="grid gap-1">图库名称
            <Input maxLength={64} value={name} onChange={e=>setName(e.target.value)} placeholder="我的图库"/>
          </label>}
          <p className="upgrade-line"><FolderOpen/>{data.root || "请先在设置中选择图片目录"}</p>
          {!active && <p className="upgrade-line"><ShieldCheck/>原图保留在原位，升级前会备份数据库。升级成功后无法自动回退。</p>}
          {review && <>
            <p>收藏订阅 {review.subscriptions} 条 · 下载记录 {review.downloads} 条。旧任务会暂停，升级后可指定执行账号。</p>
            <Files title="缺失的原图" files={review.missing}/>
            <Files title="未归属资源" files={review.unassigned}/>
            {hasIssues && <div className="upgrade-approval">
              <Checkbox checked={approved} onChange={setApproved} label={<>
                <strong>{approved ? "已确认处理方式" : "请勾选确认后再开始升级"}</strong>
                {review.missing.length > 0 && <span>缺失原图的作品仍会保留记录。</span>}
                {review.unassigned.length > 0 && <span>未归属资源会留在原处，不会复制到新图库。</span>}
              </>}/>
            </div>}
          </>}
          {active && data.recovery && <p className="text-xs break-all">升级前的数据库备份<br/>{data.recovery}</p>}
          {active && data.pending.length>0 && <>
            <strong>待确认的本机任务 · {data.pending.length}</strong>
            <p>选择执行账号后，逐项点击分配。未分配的任务保持暂停，可稍后从「图库工具 → 图库升级与备份」回来处理。</p>
            <select aria-label="执行账号" value={account} onChange={e=>setAccount(e.target.value)}>
              <option value="">暂不分配</option>
              {accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.pixiv_user_id}</option>)}
            </select>
            <ul>{data.pending.map(task=><li key={task.kind+task.id}>
              <span>{task.kind==="Subscription"?"收藏订阅":"下载记录"} · {task.id}</span>
              <Button variant="outline" size="xs" disabled={!user} onClick={()=>user && void run("正在保存任务归属",async()=>{
                const next=await call<Status>(CMD.libraryUpgradeAssign,{id:data.id,task,account,userId:user.pixiv_user_id});
                setData({...next,sharing:data.sharing});setChanged(true);
              },false)}>分配</Button>
            </li>)}</ul>
          </>}
        </>)}
        {needsStop && <div className="upgrade-line">
          <span>请先停止局域网共享。</span>
          <Button size="sm" variant="outline" onClick={()=>void run("正在停止共享",async()=>{
            await call(CMD.stopRemote);setData(await status());
          },false)}>停止共享</Button>
        </div>}
        {error && <div role="alert" className="upgrade-line text-danger"><TriangleAlert/>{error}</div>}
      </>}
    </div>
  </Dialog>;
}
