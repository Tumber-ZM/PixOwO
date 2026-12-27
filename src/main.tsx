import React from "react";
import { createUiRoot } from "./uiRoot";
import App from "./App";
import { bindDownloadLibrary } from "./stores/ui";
import "./lib/contextMenu";
import { CMD, call, initLibrarySession } from "./lib/ipc";

/** 把前端未捕获错误写进后端运行日志（data/logs/pixowo-*.log）。 */
function report(level: string, message: string) {
  void call(CMD.logFrontend, { level, message }).catch(() => undefined);
}

window.addEventListener("error", (event) => {
  report("error", `${event.message} @ ${event.filename}:${event.lineno}`);
});
window.addEventListener("unhandledrejection", (event) => {
  report("error", `unhandled rejection: ${String(event.reason)}`);
});

const root = createUiRoot(document.getElementById("root") as HTMLElement);
void initLibrarySession().then(selection => {
  if (selection) bindDownloadLibrary(selection.id, selection.activation === null);
  root.render(<React.StrictMode><App /></React.StrictMode>);
}).catch(() => {
  root.render(<button onClick={() => location.reload()}>初始化图库失败，点击重新加载</button>);
});
