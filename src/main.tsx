import React from "react";
import { createUiRoot } from "./uiRoot";
import App from "./App";
import "./lib/contextMenu";
import { CMD, call } from "./lib/ipc";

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

createUiRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
