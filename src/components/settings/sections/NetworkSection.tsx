import { useEffect, useState } from "react";

import { Dialog } from "../../dialog/Dialog";
import { CMD, call, isAppError } from "../../../lib/ipc";
import { useUi } from "../../../stores/ui";
import type { AccountView } from "../../../types/ipc";
import { Button, Field, NumberField, SectionCard, Select } from "../../ui";

const MODE_OPTIONS = [
  { value: "direct", label: "直连（普通 HTTPS）" },
  { value: "proxy", label: "指定代理" },
  { value: "system", label: "跟随系统代理" },
];

export interface NetworkSectionProps {
  /** 账号列表；当前账号由 `is_active` 标出 */
  accounts: AccountView[];
  /** 账号增删改 / 切换后重新拉列表与当前账号状态 */
  onRefreshAccounts: () => void;
  /** 账号弹窗打开时通知壳层，别让 Esc 顺手关掉整个设置面板 */
  onDialogOpenChange: (open: boolean) => void;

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
  accounts,
  onRefreshAccounts,
  onDialogOpenChange,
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
  const pushToast = useUi((state) => state.pushToast);
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [newToken, setNewToken] = useState("");
  const [renameTarget, setRenameTarget] = useState<AccountView | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [removeTarget, setRemoveTarget] = useState<AccountView | null>(null);

  // 账号弹窗打开时通知壳层，避免 Esc 同时关掉设置面板
  useEffect(() => {
    onDialogOpenChange(renameTarget !== null || removeTarget !== null);
  }, [renameTarget, removeTarget, onDialogOpenChange]);
  useEffect(() => () => onDialogOpenChange(false), [onDialogOpenChange]);

  const addAccount = () => {
    const refreshToken = newToken.trim();
    if (!refreshToken || accountBusy) return;
    void (async () => {
      setAccountBusy(true);
      setAccountError(null);
      try {
        await call<AccountView>(CMD.addAccount, { refreshToken });
        setNewToken("");
        onRefreshAccounts();
        pushToast({ title: "账号已添加", tone: "info" });
      } catch (reason: unknown) {
        setAccountError(isAppError(reason) ? reason.message : String(reason));
      } finally {
        setAccountBusy(false);
      }
    })();
  };

  const switchAccount = (account: AccountView) => {
    if (accountBusy) return;
    void (async () => {
      setAccountBusy(true);
      setAccountError(null);
      try {
        await call(CMD.switchAccount, { id: account.id });
        // 旧账号的 access token 不能接着用：丢掉在线客户端缓存与界面数据
        await call(CMD.onlineResetClient).catch(() => undefined);
        useUi.getState().resetOnlineSession();
        onRefreshAccounts();
        pushToast({ title: `已切换到 ${account.name}`, tone: "info" });
      } catch (reason: unknown) {
        setAccountError(isAppError(reason) ? reason.message : String(reason));
      } finally {
        setAccountBusy(false);
      }
    })();
  };

  const openRename = (account: AccountView) => {
    setAccountError(null);
    setRenameTarget(account);
    setRenameDraft(account.name);
  };

  const renameAccount = () => {
    const target = renameTarget;
    const name = renameDraft.trim();
    if (!target || accountBusy) return;
    if (!name) {
      setAccountError("账号名不能为空");
      return;
    }
    void (async () => {
      setAccountBusy(true);
      setAccountError(null);
      try {
        await call(CMD.renameAccount, { id: target.id, name });
        setRenameTarget(null);
        onRefreshAccounts();
        pushToast({ title: "账号名已更新", tone: "info" });
      } catch (reason: unknown) {
        setAccountError(isAppError(reason) ? reason.message : String(reason));
        setRenameTarget(null);
      } finally {
        setAccountBusy(false);
      }
    })();
  };

  const removeAccount = () => {
    const target = removeTarget;
    if (!target || accountBusy) return;
    void (async () => {
      setAccountBusy(true);
      setAccountError(null);
      try {
        await call(CMD.removeAccount, { id: target.id });
        // 删掉当前账号会换 active，旧 token 的在线数据必须清掉
        if (target.is_active) {
          await call(CMD.onlineResetClient).catch(() => undefined);
          useUi.getState().resetOnlineSession();
        }
        setRemoveTarget(null);
        onRefreshAccounts();
        pushToast({ title: "账号已删除", tone: "info" });
      } catch (reason: unknown) {
        setAccountError(isAppError(reason) ? reason.message : String(reason));
        setRemoveTarget(null);
      } finally {
        setAccountBusy(false);
      }
    })();
  };

  return (
    <div className="flex flex-col gap-5">
      <SectionCard
        title="账号"
        description="网页会话（PHPSESSID）由上面的「网页登录」自动获取并保存，不需要手动填写。"
      >
        <div className="flex flex-col gap-2 pt-3">
          {accounts.length === 0 && (
            <p className="text-micro text-text-2">还没有账号，粘贴 refresh token 添加</p>
          )}
          {accounts.map((account) => (
            <div
              key={account.id}
              className="flex flex-wrap items-center gap-3 rounded-card border border-line px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-body text-text">
                  {account.name}
                  {account.is_active && (
                    <span className="ml-2 text-micro text-text-2">当前</span>
                  )}
                </p>
                <p className="mt-0.5 text-micro text-text-2">
                  {account.has_token ? "token 已保存" : "缺少 token"} ·{" "}
                  {account.has_web_session ? "网页会话已保存" : "无网页会话"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!account.is_active && (
                  <Button disabled={accountBusy} onClick={() => switchAccount(account)}>
                    切换
                  </Button>
                )}
                <Button disabled={accountBusy} onClick={() => openRename(account)}>
                  重命名
                </Button>
                <Button
                  variant="danger"
                  disabled={accountBusy}
                  onClick={() => setRemoveTarget(account)}
                >
                  删除
                </Button>
              </div>
            </div>
          ))}
        </div>
        {accountError && <p className="mt-2 break-all text-micro text-danger">{accountError}</p>}

        <Field
          label="添加账号"
          description="粘贴另一个 Pixiv 账号的 refresh token；添加后不会自动切换。"
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="box-input w-[320px]"
              type="password"
              placeholder="粘贴 refresh_token"
              value={newToken}
              onChange={(event) => setNewToken(event.currentTarget.value)}
            />
            <Button disabled={accountBusy || !newToken.trim()} onClick={addAccount}>
              添加
            </Button>
          </div>
        </Field>

        <Field
          label="Pixiv Refresh Token"
          description="token 只保存在本机 settings.json；在线浏览、同步元数据与「收藏订阅」下载都需要它。"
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
          <Button
            disabled={webLoginBusy || busy}
            onClick={onWebLogin}
            title="打开 Pixiv 网页登录窗口，自动获取 Refresh Token 和 PHPSESSID"
          >
            {webLoginBusy ? "等待登录…" : "网页登录 Pixiv"}
          </Button>
          <Button
            disabled={selfChecking || busy}
            onClick={onDiagnoseSelf}
            title="用已保存的 token 查一下我是谁、私密收藏能读到多少"
          >
            {selfChecking ? "检查中…" : "检查私密收藏"}
          </Button>
        </div>
        <p className="mt-2 text-micro text-text-2">
          {hasWebSession
            ? "已获取网页会话（R18 发现可用）"
            : "尚未获取网页会话（R18 发现需要它）"}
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

      <SectionCard
        title="请求参数"
        description="间隔调大更稳，但列表加载会慢一些；被 429 限流后程序会自动暂停 60 秒。"
      >
        <Field
          label="本地任务请求间隔"
          description="同步元数据与订阅下载每次请求之间的等待时间，默认 200 毫秒；0 表示不限速。"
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
          label="本地下载并发"
          description="同时下载的图片数量（1–8），默认 2。数值越大越快，也越容易触发 Pixiv 限流。"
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
          label="在线浏览请求间隔"
          description="两次在线接口请求之间的最小间隔（200–2000 毫秒），默认 600。调大更不容易触发风控。仅在线模式。"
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
          label="在线图片并发"
          description="在线图片同时请求数量（1–8），默认 4。和下载队列的并发分开算。仅在线模式。"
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
      </SectionCard>

      <Dialog
        open={renameTarget !== null}
        title="重命名账号"
        confirmLabel="保存"
        busy={accountBusy}
        onCancel={() => setRenameTarget(null)}
        onConfirm={renameAccount}
      >
        <input
          className="box-input w-full"
          value={renameDraft}
          placeholder="账号名"
          onChange={(event) => setRenameDraft(event.currentTarget.value)}
        />
      </Dialog>

      <Dialog
        open={removeTarget !== null}
        title="删除账号"
        confirmLabel="删除"
        danger
        busy={accountBusy}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={removeAccount}
      >
        <p className="text-body text-text">
          删除「{removeTarget?.name}」后，保存的 token 与网页会话会一起移除，无法撤销。
        </p>
        {removeTarget?.is_active && (
          <p className="mt-2 text-micro text-text-2">
            这是当前账号，删除后会自动切到剩余账号里的第一个。
          </p>
        )}
      </Dialog>
    </div>
  );
}