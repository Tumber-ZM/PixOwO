import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { runBrowserTest } from "./browser-test.mjs";

const report = body => `fetch("/result", { method: "POST", body: ${JSON.stringify(body)} })`;
const cases = [
  ["success", report('{"ok":true}')],
  ["failure", report('{"error":"fixture failed"}'), /fixture failed/],
  ["invalid", report("invalid JSON"), SyntaxError],
  ["timeout", "void 0", /浏览器测试超时/],
];

for (const [kind, fixture, expected] of cases) {
  test("browser cleanup: " + kind, async () => {
    const name = "cleanup-" + process.pid + "-" + kind;
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    const counts = () => signals.map(signal => process.listenerCount(signal));
    const before = counts();
    const run = runBrowserTest(name, fixture, { timeout: kind === "timeout" ? 500 : 15000 });
    if (expected) await assert.rejects(run, expected);
    else await run;
    assert.deepEqual(counts(), before);
    assert.deepEqual(readdirSync(tmpdir()).filter(dir => dir.startsWith("pixowo-" + name + "-")), []);
  });
}
