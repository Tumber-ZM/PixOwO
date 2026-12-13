import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { test } from "node:test";
import { createServer } from "vite";

test("下载按点击顺序入队，重复点击和迟到事件不能复活已取消的任务", async (t) => {
  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => server.close());

  const checks = [];
  const downloads = [];
  const storage = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    __TAURI_INTERNALS__: {
      transformCallback: () => downloads.length,
      invoke(command, args) {
        if (command === "online_is_downloaded") {
          return new Promise((resolve, reject) => checks.push({ id: args.illustId, resolve, reject }));
        }
        if (command === "online_download") {
          return new Promise((resolve, reject) => {
            downloads.push({ id: args.illustId, progress: args.onProgress.onmessage, resolve, reject });
          });
        }
        if (command === "online_cancel_waiting_download") {
          assert.equal(args.queueId, 42);
          downloads[1].reject({ code: "CANCELLED", message: "任务已取消" });
          return true;
        }
        throw new Error(command);
      },
    },
  };
  t.after(() => { delete globalThis.window; });
  const { downloadOnlineIllust, cancelWaitingOnlineDownload } = await server.ssrLoadModule("/src/lib/onlineDownload.ts");
  const { useUi } = await server.ssrLoadModule("/src/stores/ui.ts");
  const submit = (id) => downloadOnlineIllust({ illust_id: id, title: String(id), url_square: "", is_r18: false });
  const statuses = () => useUi.getState().onlineDownloads.map((row) => row.status);

  for (const id of [1, 2, 2, 3]) submit(id);
  await flush();
  for (const [index, id] of [1, 2, 3].entries()) {
    assert.equal(checks.length, index + 1);
    assert.equal(checks[index].id, id);
    checks[index].resolve(false);
    await flush();
    assert.equal(downloads[index].id, id);
    assert.equal(checks.length, index + 1);
    downloads[index].progress(index === 0 ? { phase: "running" } : { phase: "waiting", queue_id: 41 + index });
    await flush();
  }
  assert.deepEqual(statuses(), ["running", "waiting", "waiting"]);
  submit(2);
  cancelWaitingOnlineDownload(42);
  await flush();
  assert.equal(checks.length, 3);
  downloads[1].progress({ phase: "running" });
  assert.deepEqual(statuses(), ["running", "cancelled", "waiting"]);
  useUi.getState().clearOnlineDownloadHistory();
  assert.deepEqual(statuses(), ["running", "waiting"]);
  const saved = JSON.parse(storage.get("pixiv-archive-ui")).state.onlineDownloads;
  assert.deepEqual(saved.map((row) => row.status), ["interrupted", "interrupted"]);
  assert.ok(saved.every((row) => row.queueId === undefined));

  downloads[0].resolve({ pages: 1, directory: "A" });
  downloads[2].progress({ phase: "running" });
  submit(2);
  submit(4);
  await flush();
  checks[3].resolve(false);
  await flush();
  downloads[3].reject({ code: "IO", message: "目录不可用" });
  await flush();
  assert.equal(checks[4].id, 4);
  checks[4].resolve(true);
  downloads[2].resolve({ pages: 1, directory: "C" });
  await flush();
  assert.deepEqual(downloads.map((task) => task.id), [1, 2, 3, 2]);
  assert.deepEqual(statuses(), ["done", "done", "failed"]);
});
