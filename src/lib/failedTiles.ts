import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { CMD, call } from "./ipc";

/**
 * 失败卡注册表（issue #7）。
 *
 * 卡片进入失败态时向这里注册自己的 retry；注册表驱动两件事：
 * 1. 每张卡的有界自动重试（5s / 15s / 45s，恢复或卸载即取消）；
 * 2. 页面级"重试全部失败"悬浮按钮（模块级 store，隐藏分区的失败也计入）。
 */

type Entry = { retry: () => void };

// 键可以是作品 ID（数字）或封面/头像 URL、`avatar:<uid>` 等字符串键。
const entries = new Map<number | string, Entry>();
const listeners = new Set<() => void>();
let snapshotCount = 0;

function notify() {
  snapshotCount = entries.size;
  listeners.forEach((listener) => listener());
}

export function registerFailedTile(id: number | string, retry: () => void): () => void {
  entries.set(id, { retry });
  notify();
  return () => {
    if (entries.get(id)?.retry === retry) entries.delete(id);
    notify();
  };
}

export function retryAllFailedTiles(): number {
  const count = entries.size;
  entries.forEach((entry) => entry.retry());
  return count;
}

function subscribeFailedTiles(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFailedTileCount(): number {
  return useSyncExternalStore(subscribeFailedTiles, () => snapshotCount);
}

/** 自动重试节奏：失败后 5s / 15s / 45s 各试一次，耗尽即停手交还手动与批量入口。 */
const AUTO_RETRY_DELAYS_MS = [5000, 15000, 45000];

/**
 * @param recovered 图片是否真正加载成功（src 非空）。retry() 途中失败态会短暂
 *   闪回"无错误"，那不算恢复；只有 src 出现才清零计数，上限才生效。
 */
export function useFailedTileAutoRetry(
  id: number | string,
  failed: boolean,
  recovered: boolean,
  retry: () => void,
): void {
  const retryRef = useRef(retry);
  retryRef.current = retry;
  const [attempts, setAttempts] = useState(0);

  // 真正恢复才清零，下次失败重新计数
  useEffect(() => {
    if (recovered) setAttempts((previous) => (previous === 0 ? previous : 0));
  }, [recovered]);

  // 每次重试后 attempts 变化会重跑本 effect，排下一次；耗尽即停
  useEffect(() => {
    if (!failed || attempts >= AUTO_RETRY_DELAYS_MS.length) return undefined;
    const timer = window.setTimeout(() => {
      void call(CMD.logFrontend, {
        level: "warn",
        message: `thumbnail id=${id} auto_retry=${attempts + 1}`,
      }).catch(() => undefined);
      setAttempts((previous) => previous + 1);
      retryRef.current();
    }, AUTO_RETRY_DELAYS_MS[attempts]);
    return () => window.clearTimeout(timer);
  }, [failed, attempts, id]);
}
