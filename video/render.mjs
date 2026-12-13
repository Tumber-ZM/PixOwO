// PixOwO 介绍视频渲染器
// 用无头 Edge（DevTools 协议）逐帧截图 intro.html，再用 ffmpeg 编码。
// 零依赖：Node 22+（内置 WebSocket）+ Microsoft Edge + ffmpeg。
//
// 用法：
//   node render.mjs --stills 1.5,8,13.2        # 导出指定时间点的静帧到 out/stills/
//   node render.mjs --sheet --step 2.5         # 导出全片缩略图联系表到 out/contact-sheet.jpg
//   node render.mjs --preview                  # 启动预览服务，浏览器里实时播放
//   node render.mjs --jobs 4                   # 渲染全片（无声）到 out/video.mp4
//   node render.mjs --from 12.5 --to 22.5      # 只渲染一段
//   node render.mjs --resume                   # 沿用 out/frames 里已有的帧，继续渲染缺的部分
//   node render.mjs --encode-only              # 不截图，只把 out/frames 重新编码
//   node render.mjs --bench --from 13          # 计时：seek 与截图各占多少毫秒
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(ROOT, '..');
const OUT = path.join(ROOT, 'out');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const flag = (name) => args.includes(`--${name}`);

const W = 1920;
const H = 1080;
const FPS = Number(opt('fps', 30));
const STILLS = opt('stills', null);
const SHEET = flag('sheet');
const PREVIEW = flag('preview');
const FROM = Number(opt('from', 0));
const TO = opt('to', null);
const JOBS = Number(opt('jobs', 1));
const CRF = opt('crf', '16');
const FMT = opt('fmt', 'jpeg'); // jpeg 截图快一倍；需要无损中间帧时用 --fmt png
const PAGE_PATH = opt('page', '/video/intro.html');
const KEEP = flag('keep-frames');
const RESUME = flag('resume');
const ENCODE_ONLY = flag('encode-only');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.wav': 'audio/wav',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.normalize(path.join(PROJECT, urlPath));
      if (!file.startsWith(PROJECT)) {
        res.writeHead(403).end();
        return;
      }
      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404).end('not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function findEdge() {
  const candidates = [
    process.env.EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('找不到 Edge / Chrome，可用环境变量 EDGE_PATH 指定');
  return hit;
}

class Browser {
  static async launch() {
    const b = new Browser();
    b.pages = [];
    b.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pixowo-render-'));
    b.proc = spawn(
      findEdge(),
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--mute-audio',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--force-device-scale-factor=1',
        '--font-render-hinting=none',
        '--force-color-profile=srgb',
        `--window-size=${W},${H}`,
        '--remote-debugging-port=0',
        `--user-data-dir=${b.profile}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('浏览器启动超时\n' + buf)), 30000);
      b.proc.stderr.on('data', (d) => {
        buf += d.toString();
        const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      b.proc.on('exit', (code) => reject(new Error(`浏览器提前退出 (${code})\n${buf}`)));
    });
    b.port = port;
    return b;
  }

  async newPage() {
    const r = await fetch(`http://127.0.0.1:${this.port}/json/new?about:blank`, { method: 'PUT' });
    const info = await r.json();
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('CDP 连接失败'));
    });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        console.error('[page error]', d.exception?.description || d.text, d.url ? `@ ${d.url}:${d.lineNumber}` : '');
        return;
      }
      if (m.method === 'Runtime.consoleAPICalled') {
        console.error('[page console]', m.params.args.map((a) => a.value ?? a.description).join(' '));
        return;
      }
      if (!m.id || !pending.has(m.id)) return;
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) rej(new Error(`${m.error.message}`));
      else res(m.result);
    };
    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const i = ++id;
        pending.set(i, { res, rej });
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        throw new Error('页面脚本出错: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      }
      return r.result.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.bringToFront');
    this.pages.push({ ws, send, evaluate });
    return this.pages[this.pages.length - 1];
  }

  async close() {
    try {
      if (process.platform === 'win32') {
        // 连同渲染进程一起结束，否则子进程会留在后台
        await new Promise((res) => {
          const p = spawn('taskkill', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' });
          p.on('exit', res);
          p.on('error', res);
        });
      } else {
        this.proc.kill();
      }
    } catch {}
    await sleep(300);
    try {
      fs.rmSync(this.profile, { recursive: true, force: true });
    } catch {}
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${label}（${ms}ms）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function openComposition(browser, baseUrl) {
  const page = await browser.newPage();
  await page.send('Page.navigate', { url: `${baseUrl}${PAGE_PATH}?render=1` });
  const deadline = Date.now() + 30000;
  for (;;) {
    const ok = await page.evaluate('document.readyState === "complete" && !!window.__ready');
    if (ok) break;
    if (Date.now() > deadline) throw new Error('页面加载超时');
    await sleep(100);
  }
  await page.evaluate('window.__ready.then(() => true)');
  const duration = await page.evaluate('window.__duration');
  return { page, duration };
}

async function capture(page, t) {
  await page.evaluate(`window.__seek(${t})`);
  const params = { format: FMT, captureBeyondViewport: false, optimizeForSpeed: true };
  if (FMT === 'jpeg') params.quality = 98;
  const { data } = await page.send('Page.captureScreenshot', params);
  return Buffer.from(data, 'base64');
}

async function shoot(page, t) {
  // 标签页偶尔不出帧：先把它切到前台再试
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTimeout(capture(page, t), 15000, `截图超时 t=${t}`);
    } catch (err) {
      if (attempt >= 3) throw err;
      console.error(`[retry ${attempt + 1}] ${err.message}`);
      await page.send('Page.bringToFront').catch(() => {});
      await sleep(500);
    }
  }
}

function run(cmd, argv) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, argv, { stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${cmd} exit ${c}`))));
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await startServer();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  // 每个 worker 用独立的浏览器实例：同一实例里的后台标签页不会出帧
  const browsers = [];
  const open = async () => {
    const b = await Browser.launch();
    browsers.push(b);
    return openComposition(b, baseUrl);
  };
  try {
    if (PREVIEW) {
      console.log(`预览地址：${baseUrl}${PAGE_PATH}  （空格 暂停，←/→ 跳 1 秒）`);
      await new Promise(() => {});
      return;
    }

    if (flag('bench')) {
      // 计时：分别统计 seek 与截图耗时，定位瓶颈
      const { page } = await open();
      const t0 = Number(opt('from', 13));
      const n = Number(opt('n', 20));
      const hideSel = opt('hide', '');
      if (hideSel) await page.evaluate(`document.querySelectorAll(${JSON.stringify(hideSel)}).forEach((e) => (e.style.display = 'none'))`);
      let seekMs = 0, shotMs = 0;
      for (let i = 0; i < n; i++) {
        const a = performance.now();
        await page.evaluate(`window.__seek(${t0 + i / FPS})`);
        const b = performance.now();
        await page.send('Page.captureScreenshot', { format: FMT, quality: FMT === 'jpeg' ? 98 : undefined, captureBeyondViewport: false, optimizeForSpeed: true });
        const c = performance.now();
        seekMs += b - a;
        shotMs += c - b;
      }
      console.log(`bench t=${t0} fmt=${FMT} hide=${hideSel || '-'}: seek ${(seekMs / n).toFixed(1)} ms/frame, screenshot ${(shotMs / n).toFixed(1)} ms/frame`);
      return;
    }

    if (STILLS) {
      const dir = path.join(OUT, 'stills');
      fs.mkdirSync(dir, { recursive: true });
      const { page } = await open();
      for (const s of STILLS.split(',')) {
        const t = Number(s);
        const file = path.join(dir, `t_${t.toFixed(2).padStart(6, '0')}.${FMT === 'jpeg' ? 'jpg' : 'png'}`);
        fs.writeFileSync(file, await shoot(page, t));
        console.log('still', file);
      }
      return;
    }

    if (SHEET) {
      const dir = path.join(OUT, 'sheet');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const { page, duration } = await open();
      const step = Number(opt('step', 2.5));
      const sheetFrom = Number(opt('from', 0));
      const sheetTo = opt('to', null) === null ? duration : Number(opt('to'));
      const times = [];
      for (let t = sheetFrom; t < sheetTo - 1e-6; t += step) times.push(Number(t.toFixed(3)));
      for (let i = 0; i < times.length; i++) {
        fs.writeFileSync(path.join(dir, `s_${String(i).padStart(3, '0')}.png`), await capture(page, times[i]));
      }
      const cols = Number(opt('cols', 4));
      const rows = Math.ceil(times.length / cols);
      const sheetFile = path.join(OUT, 'contact-sheet.jpg');
      await run('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-framerate', '1', '-i', path.join(dir, 's_%03d.png'),
        '-vf', `scale=640:-1,tile=${cols}x${rows}:padding=6:margin=6:color=0x202020`,
        '-frames:v', '1', '-q:v', '3', sheetFile,
      ]);
      fs.rmSync(dir, { recursive: true, force: true });
      console.log('sheet', sheetFile, `${times.length} frames, duration ${duration}s`);
      return;
    }

    // 全片渲染：多个浏览器并行截图落盘（out/frames），再统一编码
    const ext = FMT === 'jpeg' ? 'jpg' : 'png';
    const framesDir = path.join(OUT, 'frames');
    const frameFile = (i) => path.join(framesDir, `f_${String(i).padStart(5, '0')}.${ext}`);
    let duration = 67.5;
    let probe = null;
    if (!ENCODE_ONLY) {
      probe = await open();
      duration = probe.duration;
    }
    const end = TO === null ? duration : Number(TO);
    const frameStart = Math.round(FROM * FPS);
    const frameEnd = Math.round(end * FPS); // 不含
    const total = frameEnd - frameStart;

    const started = Date.now();
    if (!ENCODE_ONLY) {
      if (!RESUME) fs.rmSync(framesDir, { recursive: true, force: true });
      fs.mkdirSync(framesDir, { recursive: true });
      const queue = [];
      for (let i = frameStart; i < frameEnd; i++) {
        if (RESUME && fs.existsSync(frameFile(i)) && fs.statSync(frameFile(i)).size > 0) continue;
        queue.push(i);
      }
      const jobs = Math.max(1, Math.min(JOBS, Math.ceil(queue.length / 30)));
      console.log(`duration ${duration}s, frames ${frameStart}..${frameEnd - 1} (${total}), to capture ${queue.length}, fps ${FPS}, jobs ${jobs}`);
      let done = 0;
      const tick = setInterval(() => {
        const el = (Date.now() - started) / 1000;
        const rate = done / Math.max(el, 0.001);
        console.log(`  ${done}/${queue.length} frames, ${rate.toFixed(1)} fps, eta ${((queue.length - done) / Math.max(rate, 0.001)).toFixed(0)}s`);
      }, 15000);
      const workers = [];
      for (let k = 0; k < jobs; k++) {
        workers.push(
          (async () => {
            const page = k === 0 ? probe.page : (await open()).page;
            for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
              fs.writeFileSync(frameFile(i), await shoot(page, i / FPS));
              done++;
            }
          })(),
        );
      }
      await Promise.all(workers);
      clearInterval(tick);
      console.log(`captured ${queue.length} frames in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    }

    for (let i = frameStart; i < frameEnd; i++) {
      if (!fs.existsSync(frameFile(i))) throw new Error(`缺少帧 ${i}，可用 --resume 补渲染`);
    }
    const outFile = path.join(OUT, 'video.mp4');
    await run('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-framerate', String(FPS), '-start_number', String(frameStart), '-i', path.join(framesDir, `f_%05d.${ext}`),
      '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', CRF, '-profile:v', 'high',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-g', String(FPS * 2), '-movflags', '+faststart',
      outFile,
    ]);
    if (!KEEP && !RESUME && !ENCODE_ONLY) fs.rmSync(framesDir, { recursive: true, force: true });
    console.log(`done ${outFile} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    for (const b of browsers) await b.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
