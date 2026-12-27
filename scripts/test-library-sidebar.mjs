import { runBrowserTest } from "./browser-test.mjs";

await runBrowserTest("library-sidebar", `
import { createUiRoot } from "./src/uiRoot";
import { Sidebar } from "./src/components/sidebar/Sidebar";
import { initLibrarySession } from "./src/lib/ipc";
import { useUi } from "./src/stores/ui";

const send = data => fetch("/result", { method: "POST", body: JSON.stringify(data) });
const check = (ok, why) => { if (!ok) throw Error(why + " " + document.body.innerText); };
const find = s => document.querySelector(s);
const button = text => [...document.querySelectorAll("button")].find(el => el.innerText === text);
async function until(test) {
  for (let i = 0; i < 200; i++) {
    if (test()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  check(false, String(test));
}

const selection = { id: "a", activation: "one" };
const rows = [
  { id: "a", name: "主图库", root: "D:/A", active: true, counts: { works: 92 } },
  { id: "b", name: "测试图库", root: "E:/B", counts: { works: 3 } },
  { id: "c", root: "F:/C", error: "目录未连接或已移动" },
];
let reads = 0, fail = false, finishStats;
const switches = [];
window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
  if (cmd === "library_session") return { token: "token", selection };
  if (cmd === "get_stats") {
    await new Promise(resolve => { finishStats = resolve; });
    return { artworks: 92, images: 94, authors: 8 };
  }
  if (cmd === "library_list") {
    if (args?.activeOnly) return rows.filter(row => row.active);
    reads++;
    if (fail) throw Error("读取失败");
    return rows.map(row => ({ ...row, selection }));
  }
  if (cmd === "library_switch") {
    switches.push(args);
    if (!args.stopSharing) throw { code: "SHARING_ACTIVE", message: "共享中" };
    throw { code: "BUSY", message: "图库忙碌" };
  }
  throw Error(cmd);
} };

(async () => {
  await initLibrarySession();
  createUiRoot(find(".view-scroll")).render(<Sidebar/>);
  const trigger = () => find(".rail-switch");
  const items = () => document.querySelectorAll(".rail-library-choices button");
  const open = async () => {
    await until(() => trigger() && !trigger().disabled && !find(".library-picker"));
    trigger().click();
    await until(() => find(".library-picker"));
  };
  await until(() => trigger()?.innerText.includes("主图库"));
  check(trigger().innerText.includes("92 件作品"), "切换器未显示作品数");
  find('[aria-label="图库工具"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await until(() => find(".px-library"));
  check(!find(".rail-library-choices") && find(".px-library").innerText.includes("扫描图片"), "工具菜单混入图库列表");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !find(".px-library"));
  check(reads === 0, "提前读取图库");
  await open();
  await until(() => items().length === 3);
  check(!find(".library-search"), "少量图库不需要搜索");
  const [active, next, offline] = items();
  check(active.ariaCurrent === "true" && active.disabled && active.innerText.includes("92 件"), "当前库标记或数量错误");
  check(offline.disabled && offline.innerText.includes("离线"), "离线库可选");
  // The picker can be ready before startup statistics finish on a large library.
  next.click();
  await new Promise(resolve => setTimeout(resolve, 50));
  check(switches.length === 0, "读取完成前切换了图库");
  finishStats();
  check(!useUi.getState().toasts.some(t => t.title === "切换图库失败"), "短暂的统计读取导致切换被拒绝");
  await until(() => button("停止共享并切换"));
  button("取消").click();
  await until(() => !button("取消"));
  check(switches.length === 1 && !switches[0].stopSharing, "取消时停止共享");

  useUi.setState({ sidebarCollapsed: true });
  rows[1].name = "新名称".repeat(18);
  for (let i = 0; i < 12; i++) rows.push({ id: String(i), name: "图库" + i, root: "E:/" + i });
  await open();
  await until(() => items().length === rows.length);
  const list = find(".rail-library-choices");
  check(reads === 2 && items()[1].innerText.includes("新名称"), "未重新读取");
  check(list.scrollHeight > list.clientHeight && list.scrollWidth <= list.clientWidth + 1, "列表溢出");
  const search = find(".library-search input");
  const footer = find(".library-picker-footer");
  const y = footer.offsetTop;
  list.scrollTop = list.scrollHeight;
  check(footer.offsetTop === y && list.scrollTop > 0, "管理入口随列表滚动");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(search,"新名称");
  search.dispatchEvent(new Event("input",{bubbles:true}));
  await until(() => items().length === 1);
  items()[0].click();
  await until(() => button("停止共享并切换"));
  button("停止共享并切换").click();
  await until(() => useUi.getState().toasts.some(t => t.detail === "图库忙碌"));
  check(switches.length === 3 && switches[2].stopSharing &&
    switches.every(args => args.expected.activation === "one" && args.target === "b"), "重试目标错误");

  fail = true;
  await open();
  await until(() => document.body.innerText.includes("读取失败"));
  const manage = find(".library-picker-footer button");
  manage.click();
  await until(() => useUi.getState().settingsSection === "libraries");
  rows.length = 0;
  fail = false;
  useUi.setState({ sidebarCollapsed: false, settingsOpen: false });
  await until(() => trigger()?.innerText.includes("默认图库"));
  await open();
  await until(() => document.body.innerText.includes("尚未登记图库"));
  check(!!find(".library-picker-footer button"), "空列表缺少管理入口");
  send("独立切换器、默认图库、工具菜单、折叠、搜索、固定入口、共享确认与错误恢复通过");
})().catch(e => send({ error: String(e) }));
`);
