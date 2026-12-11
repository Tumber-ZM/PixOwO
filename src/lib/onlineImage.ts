import { Channel, convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { CMD, call, isAppError } from "./ipc";

// 静态图按 URL 缓存，动图按作品 ID 缓存。
type AssetKey = string | number;

type UgoiraTransferProgress =
  | { phase: "downloading"; received: number; total: number | null }
  | { phase: "encoding"; processed: number; total: number };

type UgoiraProgress = UgoiraTransferProgress | { phase: "displaying" };

interface AssetRequest {
  task: Promise<string>;
  progress?: UgoiraProgress;
}

const cache = new Map<AssetKey, string>();
const inflight = new Map<AssetKey, AssetRequest>();
const listeners = new Set<() => void>();
const progressListeners = new Set<() => void>();
let cacheGeneration = 0;
let previewVersion = Date.now();

/** 清除本地路径后通知仍在显示的作品重新加载。 */
export function clearOnlineImageCache() {
  cacheGeneration += 1;
  cache.clear();
  inflight.clear();
  listeners.forEach((notify) => notify());
  progressListeners.forEach((notify) => notify());
}

function resolveOnlineAsset(key: AssetKey, refresh = false): Promise<string> {
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);

  const pending = inflight.get(key);
  if (pending) return pending.task;

  const generation = cacheGeneration;
  const preview = typeof key === "number";
  const reportProgress = (progress: UgoiraProgress) => {
    const current = inflight.get(key);
    if (!current || current.task !== task || current.progress?.phase === "displaying") return;
    current.progress = progress;
    progressListeners.forEach((notify) => notify());
  };
  const request = preview
    ? call<string>(CMD.onlineUgoiraPreview, {
        illustId: key,
        refresh,
        onProgress: new Channel<UgoiraTransferProgress>(reportProgress),
      })
    : call<string>(CMD.onlineImage, { url: key });
  const task: Promise<string> = request
    .then(async (path) => {
      const asset = convertFileSrc(path);
      // 同名 GIF 重新生成后，WebView 需要重新读取文件。
      const src = preview ? `${asset}?v=${++previewVersion}` : asset;
      if (preview && generation === cacheGeneration) {
        reportProgress({ phase: "displaying" });
        const image = new Image();
        image.src = src;
        try {
          await image.decode();
        } catch {
          throw { code: "DECODE", message: "动图解码失败" };
        }
      }
      if (generation === cacheGeneration) cache.set(key, src);
      return src;
    })
    .finally(() => {
      if (inflight.get(key)?.task === task) inflight.delete(key);
    });

  inflight.set(key, { task });
  return task;
}

/** Pixiv 图片由后端带 Referer 下载，再通过本地 asset 协议显示。 */
export function resolveOnlineImage(url: string): Promise<string> {
  return resolveOnlineAsset(url);
}

export interface OnlineImageState {
  src: string | null;
  error: boolean;
  message: string | null;
  retry: () => void;
  handleImageError: () => void;
}

interface AssetResult {
  key: AssetKey;
  src: string | null;
  message: string | null;
}

function useOnlineAsset(key: AssetKey | null | undefined): OnlineImageState {
  const [result, setResult] = useState<AssetResult | null>(() => {
    const hit = key ? cache.get(key) : undefined;
    return key && hit ? { key, src: hit, message: null } : null;
  });
  const [attempt, setAttempt] = useState<{ refreshKey: AssetKey | null }>({ refreshKey: null });

  useEffect(() => {
    if (!key) {
      setResult(null);
      return undefined;
    }
    const hit = cache.get(key);
    if (hit) {
      setResult({ key, src: hit, message: null });
      return undefined;
    }

    let cancelled = false;
    const generation = cacheGeneration;
    setResult(null);
    resolveOnlineAsset(key, attempt.refreshKey === key)
      .then((src) => {
        if (!cancelled && generation === cacheGeneration) setResult({ key, src, message: null });
      })
      .catch((reason: unknown) => {
        if (cancelled || generation !== cacheGeneration) return;
        const message = isAppError(reason) ? reason.message : String(reason);
        setResult({ key, src: null, message });
      });
    return () => {
      cancelled = true;
    };
  }, [key, attempt]);

  useEffect(() => {
    const reload = () => {
      setResult(null);
      setAttempt({ refreshKey: null });
    };
    listeners.add(reload);
    return () => {
      listeners.delete(reload);
    };
  }, []);

  const retry = useCallback(() => {
    if (!key) return;
    cache.delete(key);
    setResult(null);
    setAttempt({ refreshKey: key });
  }, [key]);

  const handleImageError = useCallback(() => {
    if (!key) return;
    cache.delete(key);
    const message = typeof key === "number" ? "动图解码失败" : "图片解码失败，请重试";
    setResult({ key, src: null, message });
  }, [key]);

  const current = result?.key === key ? result : null;
  return {
    src: current?.src ?? null,
    error: current !== null && current.message !== null,
    message: current?.message ?? null,
    retry,
    handleImageError,
  };
}

export function useOnlineImage(url: string | null | undefined): OnlineImageState {
  return useOnlineAsset(url);
}

export function useOnlineUgoira(illustId: number | null): OnlineImageState {
  return useOnlineAsset(illustId);
}

function subscribeToUgoiraProgress(notify: () => void) {
  progressListeners.add(notify);
  return () => {
    progressListeners.delete(notify);
  };
}

export function useOnlineUgoiraProgress(illustId: number) {
  return useSyncExternalStore(subscribeToUgoiraProgress, () => inflight.get(illustId)?.progress ?? null);
}
