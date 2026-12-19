import { runBrowserTest } from "./browser-test.mjs";

await runBrowserTest("viewer", `
import { createRoot } from "react-dom/client";
import { OnlineViewer } from "./src/components/online/OnlineViewer";
import { useUi } from "./src/stores/ui";
import "./src/styles/global.css";

const send = data => fetch("/result", { method: "POST", body: JSON.stringify(data) });
window.addEventListener("error", e => send({ error: e.message }));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (ok, msg) => { if (!ok) throw Error(msg); };
const find = sel => document.querySelector(sel);
const requests = [];
const until = async (test, msg) => {
  for (let i = 0; i < 100; i++) {
    if (test()) return;
    await wait(20);
  }
  throw Error(msg + " " + JSON.stringify(requests));
};
const item = id => ({ illust_id: id, artwork_type: "manga", page_count: id === 5 || id === 6 ? id : 50, title: "test",
  user_id: 1, user_name: "A", author_name: "A", description: "", tags: [], total_view: 0, total_bookmarks: 0 });
let release;
let releasePrefetch;
const held = new Promise(done => { releasePrefetch = done; });
window.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  convertFileSrc: path => "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600"/>') + "#" + path,
  invoke: async (cmd, args) => {
    if (cmd === "online_illust_detail") {
      const urls = size => Array.from({ length: item(args.illustId).page_count }, (_, i) => args.illustId + size + (i + 1));
      return { ...item(args.illustId), image_urls: urls("p"), thumbnail_urls: urls("t"), original_urls: urls("o") };
    }
    if (cmd === "online_image") {
      requests.push(args.url);
      if (args.url === "6p2" || args.url === "6p3") await held;
      if (args.url === "1p30") await new Promise(done => { release = done; });
      return args.url;
    }
    if (cmd === "online_illust_related") return { items: [], next: null };
    return null;
  }
};
const open = id => useUi.getState().openOnlineViewer(item(id));
const image = () => find(".viewer-primary-image");
const showing = path => image()?.src.endsWith("#" + path) && image().naturalWidth;
const jump = page => {
  const input = find(".viewer-page-jump input");
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, String(page));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.form.requestSubmit();
};
(async () => {
  useUi.setState({ mode: "online", wheelPages: false });
  createRoot(find(".view-scroll")).render(<OnlineViewer />);
  open(1);
  await until(() => showing("1p1") && requests.includes("1p4") && document.querySelectorAll(".viewer-thumbnail img").length === 5, "首屏");
  check(requests.length === 9 && !requests.includes("1p5"), "首屏仅取五张小图和四张大图");
  const stage = find(".viewer-stage");
  const before = image().getBoundingClientRect();
  const x = Math.round(before.left + before.width * 0.7);
  const y = Math.round(before.top + before.height * 0.3);
  stage.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, deltaY: -100, cancelable: true }));
  await until(() => image().getBoundingClientRect().width > before.width, "滚轮缩放");
  await wait(100);
  const after = image().getBoundingClientRect();
  const dx = after.left + (x - before.left) * after.width / before.width - x;
  const dy = after.top + (y - before.top) * after.height / before.height - y;
  check(Math.hypot(dx, dy) < 1, "缩放锚点偏移 " + [dx,dy]);
  const input = find(".viewer-page-jump input");
  input.focus();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  check(document.activeElement !== input && showing("1p1"), "Esc 应取消跳页");
  const media = find(".viewer-media");
  media.style.width = "420px";
  await wait(80);
  const nav = find(".viewer-pagination").getBoundingClientRect();
  const zoom = find(".viewer-zoom").getBoundingClientRect();
  check(nav.width <= 420 && nav.bottom <= zoom.top, "窄窗口页码导航与缩放控件重叠");
  media.style.width = "";
  jump(20);
  await until(() => showing("1p20") && [19,21,22,23].every(n => requests.includes("1p" + n)), "跳页和正向预取");
  check(image().style.transform.includes("scale(1)"), "翻页未复位");
  check(!requests.includes("1p18") && !requests.includes("1p24"), "正向范围超限");
  jump(12);
  await until(() => showing("1p12") && [9,10,11,13].every(n => requests.includes("1p" + n)), "反向预取");
  check(!requests.includes("1p8") && !requests.includes("1p14"), "反向范围超限");
  jump(30);
  await until(() => release, "延迟响应");
  open(2);
  await until(() => showing("2p1"), "切换作品");
  release();
  await wait(250);
  check(showing("2p1"), "旧图覆盖新作品");
  jump(99);
  await until(() => showing("2p50"), "超出页数时定位末页");
  useUi.getState().closeOnlineViewer();
  await wait(300);
  check(!requests.includes("2p49"), "关闭后仍启动预取");
  open(6);
  await until(() => showing("6p1") && requests.includes("6p2") && requests.includes("6p3"), "六页作品预取");
  check(!requests.includes("6p4"), "预取并发超限");
  useUi.getState().openOnlineViewer({ ...item(5), history_page: 2 });
  await until(() => showing("5p3"), "短篇从历史页打开");
  releasePrefetch();
  await until(() => [1,2,3,4,5].every(n => requests.includes("5p" + n)), "五页作品未全部预取");
  check(!requests.includes("6p4"), "切换后仍加载旧作品的排队页");
  open(6);
  await until(() => requests.includes("6p4"), "六页作品未预取到第四页");
  await wait(100);
  check(!requests.includes("6p5") && !requests.includes("6p6"), "六页作品不应全量加载");
  open(3);
  await until(() => showing("3p1"), "打开长作品");
  const rail = find(".viewer-rail input");
  const rect = rail.getBoundingClientRect();
  rail.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientY: rect.bottom - 1 }));
  await until(() => find(".viewer-rail-preview img")?.src.endsWith("#3t50"), "悬停预览末页");
  const preview = find(".viewer-rail-preview img");
  check(preview.getBoundingClientRect().bottom <= preview.parentElement.getBoundingClientRect().bottom,
    "预览图片不应遮挡页码");
  check(showing("3p1"), "悬停不应翻页");
  rail.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
  await until(() => !find(".viewer-rail-preview"), "移开收起预览");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(rail, "50");
  rail.dispatchEvent(new Event("input", { bubbles: true }));
  await until(() => showing("3p50"), "进度条跳页");
  find(".viewer-sheet-toggle").click();
  await until(() => find(".viewer-sheet [aria-current]")?.textContent === "50", "定位当前页");
  check(document.querySelectorAll(".viewer-sheet button").length < 50, "不应挂载全部页");
  find(".viewer-stage").click();
  await until(() => !find(".viewer-sheet"), "空白收起");
  find(".viewer-sheet-toggle").click();
  await until(() => find(".viewer-sheet button"), "重新展开");
  find(".viewer-sheet").scrollTop = 0;
  await until(() => find(".viewer-sheet button")?.textContent === "1", "滚动到首页");
  find(".viewer-sheet button").click();
  await until(() => showing("3p1") && !find(".viewer-sheet") && rail.value === "1", "选页并同步进度");
  send("5、6、50 页作品通过预取范围、并发、取消、缩放、跳页、悬停预览和缩略图抽屉测试");
})().catch(error => send({error: String(error)}));
`);
