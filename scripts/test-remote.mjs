import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { lanQr } from "../src/lib/lanQr.ts";

// Matrix fixtures independently checked against QRCode (version 4, level L, mask 0).
const token = "abc12345".repeat(4);
for (const [url, expected] of [
  ["http://192.168.100.100:18766/", "c12292c7f7fb30e94148b08a6b678a303fde60ea6cd972266ac59238fe5d0bd2"],
  ["http://10.0.0.1:1024/", "5328f14dbcdd500a0c94a3f5e2cdbe51ad484fd1ba677c9bd27450215e67e182"],
  ["http://100.100.123.254:65535/#" + token, "99c2e40284a2c60c31e399170eca125227b274767ba9d13e19a44c380fe7bf05"],
]) {
  const data = lanQr(url).flat();
  assert.equal(data.length, 33 * 33);
  assert.equal(createHash("sha256").update(data.join("")).digest("hex"), expected);
}

const source = readFileSync(new URL("../src-tauri/src/commands/remote/viewer.js", import.meta.url), "utf8");
async function visit(hash, accepted) {
  const events = [], view = {};
  const element = id => view[id] ??= {
    hidden: true, children: [{}, {}, {}], firstElementChild: {}, lastElementChild: {},
    close() {}, replaceChildren() {},
  };
  await runInNewContext(source, {
    location: {hash, pathname: "/"},
    history: {replaceState: (_, __, url) => events.push(["clear",url])},
    document: {getElementById: element, querySelector: element},
    window: {scrollTo() {}}, URLSearchParams, setInterval() {},
    fetch: async (url, opts) => {
      events.push([url, opts?.headers["X-Ticket"]]);
      return {ok: accepted, status: accepted ? 200 : 401, json: async () => ({items:[],more:false})};
    },
  });
  assert.equal(view.gallery.hidden, !accepted);
  assert.equal(view.login.hidden, accepted);
  return events;
}
for (const accepted of [true,false]) {
  const actions = await visit("#" + token, accepted);
  assert.deepEqual(actions.slice(0,2), [["clear","/"],["/login",token]]);
  assert.equal(actions.length, 3);
}
for (const accepted of [true,false]) assert.equal((await visit("",accepted)).length, 1);
console.log("Remote viewer QR, sign-in and password fallback checks passed.");
