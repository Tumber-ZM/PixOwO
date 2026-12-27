// Windows release regression. Run from the repository root after tauri build --no-bundle.
// All app state lives in two unique temporary directories. Never load a user catalog.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const exe = resolve("src-tauri/target/release/PixOwO.exe");
assert(process.platform === "win32" && existsSync(exe), "需要 Windows 正式构建");
const processes = execFileSync("tasklist", ["/FI", "IMAGENAME eq PixOwO.exe", "/FO", "CSV"], { windowsHide: true });
assert(!processes.toString().toLowerCase().includes('"pixowo.exe"'), "检测到运行中的 PixOwO，跳过单实例测试");
const base = mkdtempSync(join(tmpdir(), "pixowo-smoke-"));
const device = join(base, "device");
let scratch, app, browser, page;

async function start() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  app = spawn(exe, [], {
    cwd: base, windowsHide: true, stdio: "ignore",
    env: { ...process.env, PIXIV_ARCHIVE_DATA_DIR: device,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port },
  });
  await once(app, "spawn");
  const endpoint = "http://127.0.0.1:" + port;
  for (let i = 0; i < 300; i++) {
    assert.equal(app.exitCode, null, "测试实例提前退出");
    if (await fetch(endpoint + "/json/version").then(r => r.ok).catch(() => false)) break;
    await delay(200);
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
  for (let i = 0; i < 100 && !page; i++) {
    page = browser.contexts().flatMap(context => context.pages())
      .find(tab => new URL(tab.url()).hostname === "tauri.localhost");
    if (!page) await delay(100);
  }
  assert(page && existsSync(device), "隔离窗口未就绪");
  page.setDefaultTimeout(15000);
  await page.waitForSelector(".rail-switch");
}

async function ipc(cmd, args) {
  return page.evaluate(async ([cmd, args]) => {
    const t = window.__TAURI_INTERNALS__;
    try {
      const session = window.testSession ??= await t.invoke("library_session");
      if (cmd === "library_session") return session;
      const { token } = session;
      return await t.invoke(cmd, args, { headers: { "x-pixowo-session": token } });
    } catch (error) {
      throw new Error([cmd, error.code, error.message || String(error)].join(" "));
    }
  }, [cmd, args]);
}

function seed(root, name) {
  // Same IDs in both libraries. A stale result cannot pass by ID alone.
  copyFileSync(resolve("src-tauri/icons/32x32.png"), join(root, name + ".png"));
  const db = new DatabaseSync(join(root, ".pixowo/library.db"));
  try {
    db.prepare("INSERT INTO artworks(id,pixiv_id,title) VALUES(1,123,?)").run(name);
    db.prepare("INSERT INTO images(artwork_id,page,path) VALUES(1,0,?)").run(name + ".png");
    db.prepare("INSERT INTO favorites(id,name) VALUES(1,?)").run(name);
    db.exec("INSERT INTO favorite_artworks(favorite_id,artwork_id) VALUES(1,1)");
  } finally {
    db.close();
  }
}

async function choose(name) {
  const before = await page.evaluate(() => performance.timeOrigin);
  await page.locator(".rail-switch").click();
  const item = page.locator(".rail-library-choices button").filter({ has: page.getByText(name, { exact: true }) });
  await item.click();
  await page.waitForFunction(old =>
    (performance.timeOrigin !== old && document.querySelector(".rail-switch") !== null) ||
    document.body.innerText.includes("切换图库失败"), before);
  assert.notEqual(await page.evaluate(() => performance.timeOrigin), before, "切换被拒绝");
  const current = await ipc("library_list", { activeOnly: true });
  assert.deepEqual(current.map(row => row.name), [name]);
  assert.equal((await ipc("list_favorites"))[0].name, name);
  const work = await ipc("get_artwork", { artworkId: 1 });
  assert.equal(work.title, name);
  const file = work.images[0].path;
  assert.equal(file, join(base, "图库 " + name, name + ".png"));
  return file;
}

async function media(file) {
  return page.evaluate(async file => {
    const t = window.__TAURI_INTERNALS__;
    const { token } = window.testSession;
    const url = t.convertFileSrc(file, "pixmedia") + "?session=" + token;
    const img = new Image();
    img.src = url;
    await img.decode();
    return url;
  }, file);
}

try {
  scratch = mkdtempSync(resolve("src-tauri/target/m24-copy-"));
  await start();
  assert.deepEqual(await ipc("library_list"), []);
  const a = join(base, "图库 A"), b = join(base, "图库 B");
  for (const [root, name] of [[a, "A"], [b, "B"]]) {
    mkdirSync(root);
    await ipc("library_create", { root, name });
    seed(root, name);
  }
  const old = await media(await choose("A"));
  await page.getByRole("button", { name: "折叠侧栏" }).click();
  for (let i = 0; i < 3; i++) {
    await media(await choose("B"));
    await media(await choose("A"));
  }
  assert(await page.evaluate(async url => {
    const img = new Image();
    img.src = url;
    return img.decode().then(() => false, () => true);
  }, old), "旧媒体地址仍然可用");
  console.log("同 ID 的作品、收藏、原图隔离及旧授权回收通过");

  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByText("存储与备份", { exact: true }).last().click();
  await page.getByText(/搬迁时请先退出软件/).waitFor();
  assert.equal(await page.getByText("重新关联图片路径", { exact: true }).count(), 0);
  assert.equal(await page.getByText("导入旧项目数据", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "关闭设置" }).click();
  console.log("独立图库备份入口通过");

  const [first, second] = await ipc("library_list");
  await assert.rejects(ipc("library_detach", { id: first.id }));
  await ipc("library_rename", { id: second.id, name: "B local" });
  assert.equal((await ipc("library_list"))[1].name, "B local");
  await ipc("library_detach", { id: second.id });
  await ipc("library_add", { root: b });
  assert.equal((await ipc("library_list"))[1].name, "B");

  // Simulate an unplugged active library and a copy on another volume.
  const moved = join(scratch, "图库 A");
  renameSync(a, a + ".offline");
  cpSync(a + ".offline", moved, { recursive: true });
  assert.equal((await ipc("get_settings")).active_library_id, first.id);
  const session = await ipc("library_session");
  const request = { expected: session.selection, token: session.token, target: first.id, stopSharing: false };
  await assert.rejects(ipc("library_switch", { ...request, relocation: b }));
  assert.equal((await ipc("get_settings")).active_library_id, first.id);
  await ipc("library_switch", { ...request, relocation: moved });
  await page.reload();
  await page.waitForSelector(".rail-switch");
  assert.notEqual((await ipc("library_session")).token, session.token);
  const file = (await ipc("get_artwork", { artworkId: 1 })).images[0].path;
  assert.equal(file, join(moved, "A.png"));
  await media(file);
  console.log("移除与重加、离线拒绝错误目录、搬迁重连通过", base.slice(0, 2), scratch.slice(0, 2));
} finally {
  await browser?.close().catch(() => {});
  if (app?.pid && app.exitCode === null) {
    try { execFileSync("taskkill", ["/pid", String(app.pid), "/T", "/F"], { windowsHide: true }); }
    catch { if (app.exitCode === null) app.kill(); }
  }
  for (const dir of [base, scratch]) {
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
}
