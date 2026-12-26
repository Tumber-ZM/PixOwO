import { build } from "vite";
import { chromium } from "playwright-core";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const browser = process.env.BROWSER_BIN || [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].find((file) => existsSync(file));
if (!browser) throw Error("请用 BROWSER_BIN 指定 Edge 或 Chrome 路径");

export async function runBrowserTest(name, fixture, { timeout = 60000 } = {}) {
  const entryName = name + "-test.jsx";
  const entry = resolve(entryName).replaceAll("\\", "/");
  const bundle = await build({
    configFile: false, logLevel: "error",
    oxc: { jsx: { runtime: "automatic" } },
    plugins: [{
      name: "browser-fixture",
      resolveId(id) { if (id.endsWith(entryName)) return entry; },
      load(id) { if (id === entry) return fixture; },
    }],
    build: { write: false, lib: { entry, formats: ["iife"], name: "BrowserFixture" } },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const output = [bundle].flat()[0].output;
  const js = output.find(file => file.type === "chunk").code;
  const css = output.find(file => file.fileName.endsWith(".css"))?.source ?? "";
  const { promise, resolve: finish, reject: fail } = Promise.withResolvers();
  const server = createServer((req, res) => {
    if (req.url === "/result" && req.method === "POST") {
      let data = "";
      req.on("data", chunk => { data += chunk; });
      req.on("end", () => {
        res.end();
        try {
          const result = JSON.parse(data);
          if (result.error) fail(Error(result.error));
          else finish(result);
        } catch (error) {
          fail(error);
        }
      });
    } else if (req.url === "/test.js") {
      res.setHeader("Content-Type", "text/javascript");
      res.end(js);
    } else {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end('<!doctype html><style>' + css + '</style><div class="view-scroll" style="height:640px;overflow:auto;width:980px"></div><script src="/test.js"></script>');
    }
  });
  const profile = mkdtempSync(join(tmpdir(), "pixowo-" + name + "-"));
  const interrupt = () => fail(Error("浏览器测试被中断"));
  // 启动尚未完成时也可能收到中断，等拿到上下文后再清理。
  promise.catch(() => {});
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, interrupt);
  let context, timer, result;
  const errors = [];
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    // Edge 的启动进程可能先退出。通过控制管道关闭独立浏览器，不能只杀启动 PID。
    context = await chromium.launchPersistentContext(profile, {
      executablePath: browser, headless: true, viewport: { width: 1100, height: 800 },
      args: ["--disable-gpu"], timeout: 60000,
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    });
    const page = context.pages()[0] ?? await context.newPage();
    page.once("crash", () => fail(Error("浏览器测试页面崩溃")));
    page.once("close", () => fail(Error("浏览器测试页面提前关闭")));
    timer = setTimeout(() => fail(Error("浏览器测试超时")), timeout);
    page.goto("http://127.0.0.1:" + server.address().port).catch(fail);
    result = await promise;
  } catch (error) {
    errors.push(error);
  } finally {
    clearTimeout(timer);
    try {
      await context?.close();
    } catch (error) {
      errors.push(error);
    }
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
    for (const signal of signals) process.off(signal, interrupt);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      errors.push(Error("浏览器临时目录未清理 " + profile, { cause: error }));
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "浏览器测试与清理均失败");
  console.log(result);
}
