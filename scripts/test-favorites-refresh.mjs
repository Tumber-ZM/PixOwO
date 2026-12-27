import { runBrowserTest } from "./browser-test.mjs";

await runBrowserTest("favorites-refresh", `
import { createUiRoot } from "./src/uiRoot";
import { Favorites } from "./src/views/Favorites";
import { useUi } from "./src/stores/ui";

const send = data => fetch("/result", { method: "POST", body: JSON.stringify(data) });
const check = (ok, why) => { if (!ok) throw Error(why); };
const tick = () => new Promise(resolve => setTimeout(resolve, 25));
async function until(test) {
  for (let i = 0; i < 200; i++) {
    if (test()) return;
    await tick();
  }
  throw Error(String(test) + " " + document.body.innerText);
}

let count = 1, lists = 0, covers = 0, release;
window.__TAURI_INTERNALS__ = {
  convertFileSrc: path => "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E#" + path,
  invoke: async (cmd, args) => {
    if (cmd === "list_favorites") {
      lists++;
      return [{ id: 1, name: "测试收藏", artwork_count: count }];
    }
    if (cmd === "list_artworks" && args.query.favorite_id === 1) {
      covers++;
      const result = { items: [{ cover_path: "cover-" + count }] };
      if (count === 3) await new Promise(resolve => { release = resolve; });
      return result;
    }
    throw Error(cmd);
  },
};

(async () => {
  const { activateView, setMode, setPageSearch } = useUi.getState();
  const matches = n => document.body.innerText.includes(n + " 件作品") &&
    (n ? document.querySelector(".favorite-cover img")?.src.includes("#cover-" + n)
       : !document.querySelector(".favorite-cover img"));
  useUi.setState({ view: "gallery", mode: "local" });
  createUiRoot(document.querySelector(".view-scroll")).render(<Favorites />);
  await tick();
  check(!lists, "隐藏时加载了收藏夹");
  activateView("favorites");
  await until(() => matches(1));
  setPageSearch("favorites", "测试");
  activateView("gallery");
  await tick();
  count = 2;
  activateView("favorites");
  await until(() => matches(2));
  check(useUi.getState().pageSearch.favorites === "测试", "搜索被重置");
  count = 3;
  activateView("favorites");
  await until(() => release);
  setMode("online");
  await tick();
  count = 0;
  setMode("local");
  await until(() => matches(0));
  release();
  await tick();
  check(matches(0), "迟到的封面覆盖了空收藏夹");
  check(lists === 4 && covers === 3, "请求数异常 " + lists + "/" + covers);
  send("本地收藏跨页面、手动刷新、切换模式、清空封面与旧请求回归通过");
})().catch(error => send({ error: String(error) }));
`);
