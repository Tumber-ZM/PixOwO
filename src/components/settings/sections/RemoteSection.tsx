import { Input } from "../../shadcn/input";
import { memo, useEffect, useState } from "react";
import { Copy, ExternalLink } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { call, CMD, isAppError } from "../../../lib/ipc";
import { lanQr } from "../../../lib/lanQr";
import { Button, Field, SectionCard, Select, Switch } from "../Controls";

type Options = {
  root: string; adapter: string; port: number; startup: boolean; password: boolean; confirmed: boolean;
};
type Status = {
  starting: boolean; running: boolean; error: string | null;
  adapters: {id: string; name: string; ip: string; auto: boolean}[];
  share: {url: string; ticket: string | null; root: string; count: number; devices: number} | null;
};

const AddressCode = memo(function AddressCode({ url }: {url: string}) {
  const path = lanQr(url).map((row, y) => row.map((dark, x) =>
    dark ? `M${x} ${y}h1v1h-1z` : "").join("")).join("");
  return <svg role="img" aria-label="局域网访问二维码" width="205" height="205" viewBox="-4 -4 41 41" shapeRendering="crispEdges">
    <rect x="-4" y="-4" width="41" height="41" fill="white" />
    <path d={path} fill="black" />
  </svg>;
});

export default function RemoteSection() {
  const [options, setOptions] = useState<Options | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [port, setPort] = useState("");
  const [password, setPassword] = useState("");
  const [savedPassword, setSavedPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  function load(o: Options) {
    setOptions(o);
    setPort(String(o.port));
    setSavedPassword(o.password);
    setPassword("");
  }
  useEffect(() => {
    let active = true;
    call<Options>(CMD.remoteOptions).then(o => { if (active) load(o); })
      .catch(e => { if (active) setError(isAppError(e) ? e.message : "无法读取共享设置"); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (busy) return;
    let active = true;
    const poll = async () => {
      try {
        const value = await call<Status>(CMD.remoteStatus);
        if (active) setStatus(value);
      } catch { if (active) setError("无法刷新共享状态"); }
    };
    void poll();
    const timer = setInterval(poll, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [busy]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!options || !status) return <p role="status">{error || "正在读取共享状态…"}</p>;
  const o = options, {starting, share, adapters} = status;
  const running = starting || status.running;
  const update = (values: Partial<Options>) => { setWarning(false); setOptions({...o, ...values}); };
  const choices = [{value: "", label: "自动选择"}, ...adapters.map(a => ({value:a.id,label:a.name + " · " + a.ip}))];
  if (o.adapter && !adapters.some(a => a.id === o.adapter)) choices.push({value:o.adapter,label:"已选网卡离线"});

  async function apply(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
      setStatus(await call<Status>(CMD.remoteStatus));
    } catch (e) { setError(isAppError(e) ? e.message : "操作失败，请重试"); }
    finally { setBusy(false); }
  }

  function toggle(confirmed = false) {
    if (running) return apply(() => call<void>(CMD.stopRemote));
    if (!Number.isInteger(+port) || +port < 1024 || +port > 65535) return setError("端口范围为 1024–65535");
    if (o.password && !savedPassword && !password.trim()) return setError("请先设置访问密码");
    if (!o.password && !o.confirmed && !confirmed) { setWarning(true); return; }
    setWarning(false);
    return apply(async () => {
      await call(CMD.startRemote, {
        adapter: o.adapter, port: +port, expectedRoot: o.root, confirmed, startup: o.startup,
        password: o.password ? (password || null) : "",
      });
      load(await call<Options>(CMD.remoteOptions));
    });
  }

  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); setCopied(url); }
    catch { setError("复制失败，请手动复制访问地址"); }
  }

  return <>
    <SectionCard title="局域网共享">
      <p className="pref-important">通过 HTTP 只读浏览当前图库。连接和密码未经传输加密，请仅在可信网络使用。</p>
      <p className="pref-important">同一网络的设备可访问此目录下全部已入库作品，包括桌面端隐藏内容。</p>
      <Field label="启用局域网共享" description="关闭共享会断开所有设备。">
        <Switch label="启用局域网共享" checked={running} disabled={busy || (!running && !o.root)} onChange={() => toggle()} />
      </Field>
      <Field label="共享目录" description="使用通用设置中已保存的图片目录。新增或移动作品后重新开启共享以刷新列表。">
        <span className="max-w-[320px] break-all text-label text-text-2">{share?.root || o.root || "请先设置图片目录"}</span>
      </Field>
      {warning && <div role="alert" className="flex flex-wrap items-center gap-2 py-2">
        <span className="text-label">无密码共享将允许同一网络的设备查看全部已入库作品，包括隐藏内容。确认当前网络可信？</span>
        <Button onClick={() => setWarning(false)}>取消</Button>
        <Button variant="primary" onClick={() => toggle(true)}>确认开启</Button>
      </div>}
      {share && <>
        <Field label="访问地址" description="点击地址在默认浏览器打开。网络变化时地址和二维码会自动更新。">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" className="inline-flex select-text items-center gap-1 text-label hover:underline"
              onClick={() => openUrl(share.url).catch(() => setError("无法打开浏览器，请复制地址访问"))}>
              {share.url}<ExternalLink size={14} />
            </button>
            <Button icon={<Copy size={14} />} onClick={() => copy(share.url)}>{copied === share.url ? "已复制" : "复制"}</Button>
          </div>
        </Field>
        <p className="pref-important">扫码可直接访问图库，请勿分享二维码截图。</p>
        <Field label="扫码访问" description="扫码直接进入图库。启用密码时，二维码附带一次性登录凭证，最长有效 2 分钟，使用后自动更新。">
          <AddressCode url={share.ticket ? share.url + "#" + share.ticket : share.url} />
        </Field>
        <Field label="在线设备" description="按最近 65 秒访问图库或发送心跳的 IP 去重统计。共用地址的设备只计一次。">
          <span className="text-label">{share.devices} 台 · {share.count} 件作品</span>
        </Field>
      </>}
      {starting && <div role="status">正在加载图库…</div>}
      {status.running && !share && <div role="status">等待可用的网络接口或端口…</div>}
      <Field label="访问密码" description="开启后，手动打开地址需输入密码，扫码可直接登录。请使用独立密码。停用共享后可修改，下次开启时保存。">
        <Switch label="访问密码" checked={o.password} disabled={busy || running} onChange={value => update({password:value})} />
      </Field>
      {o.password && !running && <Field label="设置密码" description="最多 128 个字符，使用 Windows 当前用户凭据加密保存。HTTP 传输仍为明文。">
        <Input type="password" autoComplete="new-password" aria-label="设置密码" className="box-input" maxLength={128}
          value={password} placeholder={savedPassword ? "留空沿用已保存密码" : "输入独立访问密码"} onChange={e => setPassword(e.target.value)} />
      </Field>}
    </SectionCard>
    <details>
      <summary className="cursor-pointer text-body text-text">高级设置</summary>
      <SectionCard title="连接" description="端口和网卡在开启共享时保存。修改前请先关闭共享。">
        <Field label="监听端口" description="默认 18766。被占用时最多向后尝试 99 个端口，以访问地址为准。">
          <Input className="box-input w-[110px]" aria-label="监听端口" type="number" min="1024" max="65535" disabled={busy || running} value={port} onChange={e => setPort(e.target.value)} />
        </Field>
        <Field label="网络适配器" description="自动选择已连接的有线或无线网卡。可手动选择虚拟网卡，指定网卡断开时等待其恢复。">
          {running || busy ? <span className="text-label">{choices.find(c => c.value === o.adapter)?.label}</span> :
            <Select ariaLabel="网络适配器" options={choices} value={o.adapter} onChange={adapter => update({adapter})} />}
        </Field>
        <Field label="启动时自动开启共享" description="使用上次开启时保存的目录和访问权限。首次启用需先开启共享。网络切换后会自动重新监听。">
          <Switch label="启动时自动开启共享" checked={o.startup} disabled={busy || starting || (!running && !o.startup)}
            onChange={enabled => apply(async () => { await call(CMD.remoteStartup, {enabled}); update({startup:enabled}); })} />
        </Field>
      </SectionCard>
    </details>
    {(error || status.error) && <p role="alert" className="text-label">{error || status.error}</p>}
  </>;
}
