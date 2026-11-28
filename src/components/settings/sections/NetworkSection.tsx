import { Field, NumberField, SectionCard, Select } from "../../ui";
import { Tooltip } from "../../common/Tooltip";

const MODE_OPTIONS = [
  { value: "direct", label: "直连（普通 HTTPS）" },
  { value: "proxy", label: "指定代理" },
  { value: "system", label: "跟随系统代理" },
];

export interface NetworkSectionProps {
  token: string;
  onTokenChange: (value: string) => void;
  hasToken: boolean;
  hasWebSession: boolean;
  webLoginBusy: boolean;
  webLoginMessage: string | null;
  onWebLogin: () => void;
  selfChecking: boolean;
  selfCheck: string | null;
  onDiagnoseSelf: () => void;
  busy: boolean;

  mode: string;
  onModeChange: (value: string) => void;
  proxy: string;
  onProxyChange: (value: string) => void;
  mirror: string;
  onMirrorChange: (value: string) => void;

  delay: string;
  onDelayChange: (value: string) => void;
  concurrency: string;
  onConcurrencyChange: (value: string) => void;
  onlineDelay: string;
  onOnlineDelayChange: (value: string) => void;
  onlineConcurrency: string;
  onOnlineConcurrencyChange: (value: string) => void;
}

/** 网络与账号：凭据、连接方式与请求参数。 */
export function NetworkSection({
  token,
  onTokenChange,
  hasToken,
  hasWebSession,
  webLoginBusy,
  webLoginMessage,
  onWebLogin,
  selfChecking,
  selfCheck,
  onDiagnoseSelf,
  busy,
  mode,
  onModeChange,
  proxy,
  onProxyChange,
  mirror,
  onMirrorChange,
  delay,
  onDelayChange,
  concurrency,
  onConcurrencyChange,
  onlineDelay,
  onOnlineDelayChange,
  onlineConcurrency,
  onOnlineConcurrencyChange,
}: NetworkSectionProps) {
  return (
    <div className="flex flex-col gap-5">
      <SectionCard title="账号">
        <Field
          label={
            <Tooltip text="token 只保存在本机 settings.json；在线浏览、同步元数据与「收藏订阅」下载都需要它。">
              Pixiv Refresh Token
            </Tooltip>
          }
        >
          <input
            className="box-input w-[320px]"
            type="password"
            placeholder={hasToken ? "已保存；留空则不修改" : "粘贴 refresh_token"}
            value={token}
            onChange={(event) => onTokenChange(event.currentTarget.value)}
          />
        </Field>

        <div className="flex flex-wrap items-center gap-2 pt-3">
          <button
            type="button"
            className="btn"
            disabled={webLoginBusy || busy}
            onClick={onWebLogin}
            title="打开 Pixiv 网页登录窗口，自动获取 Refresh Token 和 PHPSESSID"
          >
            {webLoginBusy ? "等待登录…" : "网页登录 Pixiv"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={selfChecking || busy}
            onClick={onDiagnoseSelf}
            title="用已保存的 token 查一下我是谁、私密收藏能读到多少"
          >
            {selfChecking ? "检查中…" : "检查私密收藏"}
          </button>
        </div>
        <p className="mt-2 text-micro text-text-2">
          {hasWebSession
            ? "已获取网页会话（R18 发现可用）"
            : "尚未获取网页会话（R18 发现需要它）"}
        </p>
        <p className="mt-1 text-micro text-text-3">
          网页会话（PHPSESSID）由上面的「网页登录」自动获取并保存，不需要手动填写。
        </p>
        {webLoginMessage && <p className="mt-1 text-micro text-text-2">{webLoginMessage}</p>}
        {selfCheck && <p className="mt-1 break-all text-micro text-text-2">{selfCheck}</p>}
      </SectionCard>

      <SectionCard title="连接">
        <Field label="连接模式">
          <div className="w-[220px]">
            <Select
              value={mode}
              options={MODE_OPTIONS}
              onChange={onModeChange}
              ariaLabel="连接模式"
            />
          </div>
        </Field>

        {mode === "proxy" && (
          <Field label="代理地址">
            <input
              className="box-input w-[320px]"
              placeholder="http://127.0.0.1:7890"
              value={proxy}
              onChange={(event) => onProxyChange(event.currentTarget.value)}
            />
          </Field>
        )}

        <Field label="图片镜像（可选）">
          <input
            className="box-input w-[320px]"
            placeholder="如 i.example.com，留空则直连官方域名"
            value={mirror}
            onChange={(event) => onMirrorChange(event.currentTarget.value)}
          />
        </Field>
      </SectionCard>

      <SectionCard title="请求参数">
        <Field
          label={
            <Tooltip text="同步元数据与订阅下载每次请求之间的等待时间，默认 200 毫秒；0 表示不限速。">
              本地任务请求间隔
            </Tooltip>
          }
        >
          <div className="w-[150px]">
            <NumberField
              value={delay}
              onChange={onDelayChange}
              unit="ms"
              min={0}
              step={100}
              ariaLabel="本地任务请求间隔（毫秒）"
            />
          </div>
        </Field>
        <Field
          label={
            <Tooltip text="同时下载的图片数量（1–8），默认 2。数值越大越快，也越容易触发 Pixiv 限流。">
              本地下载并发
            </Tooltip>
          }
          description="数值越大下载越快，也越容易触发 Pixiv 限流。"
        >
          <div className="w-[150px]">
            <NumberField
              value={concurrency}
              onChange={onConcurrencyChange}
              unit="张"
              min={1}
              step={1}
              ariaLabel="本地下载并发（张）"
            />
          </div>
        </Field>
        <Field
          label={
            <Tooltip text="两次在线接口请求之间的最小间隔（200–2000 毫秒），默认 600。调大更不容易触发风控。">
              在线浏览请求间隔
            </Tooltip>
          }
          description="仅在线模式"
        >
          <div className="w-[150px]">
            <NumberField
              value={onlineDelay}
              onChange={onOnlineDelayChange}
              unit="ms"
              min={200}
              step={100}
              ariaLabel="在线浏览请求间隔（毫秒）"
            />
          </div>
        </Field>
        <Field
          label={
            <Tooltip text="在线图片同时请求数量（1–8），默认 4。和下载队列的并发分开算。">
              在线图片并发
            </Tooltip>
          }
          description="仅在线模式"
        >
          <div className="w-[150px]">
            <NumberField
              value={onlineConcurrency}
              onChange={onOnlineConcurrencyChange}
              unit="张"
              min={1}
              step={1}
              ariaLabel="在线图片并发（张）"
            />
          </div>
        </Field>
        <p className="mt-2 text-micro text-text-3">
          间隔调大更稳，但列表加载会慢一些；被 429 限流后程序会自动暂停 60 秒。
        </p>
      </SectionCard>
    </div>
  );
}