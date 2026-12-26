import { runBrowserTest } from "./browser-test.mjs";

await runBrowserTest("device-mutes", `
import { useUi } from "./src/stores/ui";
import { refreshMuteRules, muteTag, unmuteTag, muteUser, unmuteUser, isOnlineIllustMuted } from "./src/lib/mute";

const send = data => fetch("/result", { method: "POST", body: JSON.stringify(data) });
const check = (ok, msg) => { if (!ok) throw Error(msg); };
const state = useUi.getState;
const item = { title: "标题", tags: ["Test"], translated_tags: ["示例"], user_id: 42 };
const hidden = () => isOnlineIllustMuted(item, state().muteTags, state().muteUsers);
let rules = { tags: [], users: [] };
window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => {
    switch (cmd) {
      case "mute_list": break;
      case "mute_add_tag": rules.tags = [args.name]; break;
      case "mute_remove_tag": rules.tags = []; break;
      case "mute_add_user": rules.users = [{ user_id: args.userId }]; break;
      case "mute_remove_user": rules.users = []; break;
      default: throw Error(cmd);
    }
    return structuredClone(rules);
  },
};
(async () => {
  await refreshMuteRules();
  const { libraryEpoch, statsEpoch } = state();
  await muteTag(" test ");
  check(hidden(), "原名匹配失败");
  state().resetOnlineSession();
  check(hidden(), "账号切换丢失标签规则");
  await unmuteTag(" test ");
  check(!hidden(), "取消标签屏蔽失败");
  for (const word of ["示例", "标题", "Tes"]) {
    await muteTag(word);
    check(!hidden(), "误屏蔽译名、标题或部分标签 " + word);
    await unmuteTag(word);
  }
  await muteUser(42, "作者");
  state().resetOnlineSession();
  check(hidden(), "账号切换丢失作者规则");
  await unmuteUser(42);
  check(!hidden(), "取消作者屏蔽失败");
  check(state().libraryEpoch === libraryEpoch && state().statsEpoch === statsEpoch, "在线屏蔽触发了本地刷新");
  send("仅在线原名和作者屏蔽、账号切换和本地缓存隔离通过");
})().catch(error => send({ error: String(error) }));
`);
