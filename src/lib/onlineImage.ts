import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

import { CMD, call, isAppError } from "./ipc";

/** 已解析过的图片地址：同一个 URL 只向后端要一次 */
const cache = new Map<string, string>();
/** 正在下载的图片：并发的卡片共用同一个 Promise，不会重复请求 */
const inflight = new Map<string, Promise<string>>();
/** 清缓存后要通知所有卡片重新取图 */
const listeners = new Set<() => void>();

/** 清空前端图片缓存（后端缓存被清掉时调用，否则会拿着已删除的文件路径） */
export function clearOnlineImageCache() {
  cache.clear();
  inflight.clear();
  listeners.forEach((notify) => notify());
}

/**
 * 在线图片的本地 asset 地址。
 *
 * WebView 直接请求 i.pximg.net 会被 Referer 校验拒绝，所以由后端带
 * Referer 取回、落盘到 data/online_cache，前端只认这个本地路径。
 */
export function resolveOnlineImage(url: string): Promise<string> {
  const hit = cache.get(url);
  if (hit) return Promise.resolve(hit);

  const pending = inflight.get(url);
  if (pending) return pending;

  const task = call<string>(CMD.onlineImage, { url })
    .then((path) => {
      const src = convertFileSrc(path);
      cache.set(url, src);
      return src;
    })
    .finally(() => {
      inflight.delete(url);
    });

  inflight.set(url, task);
  return task;
}

export interface OnlineImageState {
  src: string | null;
  /** 取图失败：卡片据此显示「点击重试」，而不是一直留个灰块 */
  error: boolean;
  /** 失败原因（后端消息里带 HTTP 状态和目标地址），头像排查时有用 */
  message: string | null;
  retry: () => void;
  /** `<img>` 实际解码失败时调用：清掉前端缓存并显示重试入口，避免原生破图 */
  handleImageError: () => void;
}

/**
 * 组件用的版本。失败不吞掉：pixiv 偶尔会 503 / 断流，
 * 重试一次往往就好了，还不行也至少让人知道是图挂了。
 */
export function useOnlineImage(url: string | null | undefined): OnlineImageState {
  const [loaded, setLoaded] = useState<{ url: string; src: string } | null>(() => {
    const hit = url ? cache.get(url) : undefined;
    return url && hit ? { url, src: hit } : null;
  });
  const [error, setError] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!url) {
      setLoaded(null);
      setError(false);
      setMessage(null);
      return undefined;
    }
    const hit = cache.get(url);
    if (hit) {
      setLoaded({ url, src: hit });
      setError(false);
      setMessage(null);
      return undefined;
    }

    let cancelled = false;
    setLoaded(null);
    setError(false);
    setMessage(null);
    resolveOnlineImage(url)
      .then((value) => {
        if (!cancelled) setLoaded({ url, src: value });
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(true);
        setMessage(isAppError(reason) ? reason.message : String(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [url, attempt]);

  // 后端缓存被清空时重新走一遍请求，避免显示已被删除的本地文件
  useEffect(() => {
    const bump = () => setAttempt((value) => value + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);

  const retry = useCallback(() => {
    if (!url) return;
    // 丢掉前端缓存，下一轮重新走后端（后端失败时不落盘，重试是有效的）
    cache.delete(url);
    setError(false);
    setAttempt((value) => value + 1);
  }, [url]);

  const handleImageError = useCallback(() => {
    if (!url) return;
    // 文件可能已被缓存清理删掉，或后端把错误页当成了图片。
    // 这里不清 attempt，避免坏图无限自动重试；交给用户点重试。
    cache.delete(url);
    setLoaded(null);
    setError(true);
    setMessage("图片解码失败，请重试");
  }, [url]);

  const src = loaded?.url === url ? (loaded?.src ?? null) : null;
  return { src, error, message, retry, handleImageError };
}