import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { CMD, call, isAppError } from "../../lib/ipc";
import { useUi } from "../../stores/ui";
import type { SettingsView } from "../../types/ipc";

export type PreviewQuality = "medium" | "large" | "original";
export type DetailQuality = "large" | "original";

interface OnlineAuthValue {
  /** null = 还在读设置 */
  hasToken: boolean | null;
  error: string | null;
  /** 列表缩略图质量（设置 → 在线 → 列表画质） */
  previewQuality: PreviewQuality;
  /** 查看器画质（设置 → 在线 → 详情画质） */
  detailQuality: DetailQuality;
  /** 重新读一次；设置面板关掉后调用 */
  refresh: () => void;
}

function asPreviewQuality(value: string | undefined): PreviewQuality {
  return value === "large" || value === "original" ? value : "medium";
}

function asDetailQuality(value: string | undefined): DetailQuality {
  return value === "original" ? "original" : "large";
}

const OnlineAuthContext = createContext<OnlineAuthValue>({
  hasToken: null,
  error: null,
  previewQuality: "medium",
  detailQuality: "large",
  refresh: () => undefined,
});

export function useOnlineAuth(): OnlineAuthValue {
  return useContext(OnlineAuthContext);
}

/**
 * 在线面的账号状态。
 *
 * token 只落在后端 `settings.json`，这里只读 `has_token`，
 * 不把 token 本身带到前端。设置面板关掉后再确认一次账号状态，
 * 用户刚粘贴完 token 就能直接看到内容。
 */
export function OnlineAuthProvider({ children }: { children: ReactNode }) {
  const settingsOpen = useUi((state) => state.settingsOpen);
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewQuality, setPreviewQuality] = useState<PreviewQuality>("medium");
  const [detailQuality, setDetailQuality] = useState<DetailQuality>("large");
  const firstPass = useRef(true);
  const requestId = useRef(0);

  const refresh = useCallback(() => {
    const request = ++requestId.current;
    setError(null);
    // 设置里改过 token / 代理 / 画质：让后端丢掉缓存的在线客户端，下次请求重建
    call(CMD.onlineResetClient).catch(() => undefined);
    call<SettingsView>(CMD.getSettings)
      .then((value) => {
        if (request !== requestId.current) return;
        setHasToken(value.has_token);
        setPreviewQuality(asPreviewQuality(value.online_preview_quality));
        setDetailQuality(asDetailQuality(value.online_detail_quality));
      })
      .catch((reason: unknown) => {
        if (request !== requestId.current) return;
        setHasToken(null);
        setError(isAppError(reason) ? reason.message : String(reason));
      });
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (firstPass.current) {
      firstPass.current = false;
      return;
    }
    if (!settingsOpen) refresh();
  }, [settingsOpen, refresh]);

  return (
    <OnlineAuthContext.Provider value={{ hasToken, error, previewQuality, detailQuality, refresh }}>
      {children}
    </OnlineAuthContext.Provider>
  );
}