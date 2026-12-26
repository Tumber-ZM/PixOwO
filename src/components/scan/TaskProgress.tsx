import { useEffect } from "react";
import { CircleCheck, CircleAlert, CircleMinus, LoaderCircle, Square } from "lucide-react";

import { taskIpc } from "../../lib/ipcTyped";
import { planSnapshotReconcile } from "../../lib/taskTimeline";
import { isTaskTerminal, useUi } from "../../stores/ui";
import type { TaskKind, TaskProgress } from "../../types/ipc";
import { Progress } from "radix-ui";
import { IconButton } from "../settings/Controls";
import { NotificationCard } from "../ui/NotificationStack";

const TITLES: Record<TaskKind, string> = {
  scan: "扫描",
  sync: "同步元数据",
  subs: "更新订阅",
  repair: "校验图片",
  avatar: "更新头像",
};

const DONE_LABELS: Record<TaskKind, string> = {
  scan: "已导入",
  sync: "已更新",
  subs: "已下载",
  repair: "已补齐",
  avatar: "已更新",
};

/** 终态卡片停留时长：失败/取消需要用户看见，成功很快让位给 toast。 */
const DISMISS_MS: Record<TaskProgress["state"], number> = {
  running: 0,
  cancelling: 0,
  succeeded: 1500,
  cancelled: 4000,
  failed: 6000,
};

/**
 * 长任务进度浮窗，固定在右下角，一件任务一张卡片。
 *
 * 所有任务共用 `task-progress` 事件，payload 带唯一 id 与状态：
 * 同步和订阅可以同时出现，取消按钮只调 `cancel_task(id)`，不波及其它任务。
 * 卡片只在组件里排队卸载，避免各入口各自清空共用进度。
 */
export function TaskProgress() {
  const tasks = useUi((state) => state.tasks);
  const removeTask = useUi((state) => state.removeTask);
  const upsertTask = useUi((state) => state.upsertTask);
  const pushToast = useUi((state) => state.pushToast);
  const list = Object.values(tasks).sort((left, right) => left.id - right.id);
  const activeKey = list
    .filter((task) => !isTaskTerminal(task))
    .map((task) => task.id)
    .join(",");

  // 事件丢失或任务静默退出时用快照兜底。快照本身也可能比事件旧：
  // 先记下发起请求时的 revision，只核对「请求前已知且期间没变」的任务；
  // 请求后才启动的任务即使不在快照里也不能删除，快照里新出现的执行中任务要并入。
  useEffect(() => {
    if (!activeKey) return undefined;
    let disposed = false;
    const timer = window.setInterval(() => {
      const before = useUi.getState();
      const baseline = { ...before.taskRevisions };
      void taskIpc.snapshot()
        .then((snapshot) => {
          if (disposed) return;
          const current = useUi.getState();
          const plan = planSnapshotReconcile({
            tasks: current.tasks,
            revisions: current.taskRevisions,
            baseline,
            snapshot,
          });
          plan.merge.forEach(upsertTask);
          plan.remove.forEach(removeTask);
        })
        .catch(() => undefined);
    }, 4000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [activeKey, removeTask, upsertTask]);

  if (list.length === 0) return null;

  const cancel = async (task: TaskProgress) => {
    try {
      const accepted = await taskIpc.cancel(task.id);
      if (!accepted) {
        // 任务刚好已经结束：等终态事件收拾卡片即可，不用报错
        return;
      }
    } catch (reason) {
      pushToast({
        tone: "error",
        title: "取消失败",
        detail: reason && typeof reason === "object" && "message" in reason
          ? String((reason as { message: unknown }).message)
          : String(reason),
      });
    }
  };

  return (
    <>
      {list.map((task) => {
        const terminal = isTaskTerminal(task);
        const percent = task.total > 0 ? Math.max(0, Math.min(100, Math.round((task.current / task.total) * 100))) : null;
        const title = terminal
          ? `${TITLES[task.kind]}${task.state === "succeeded" ? "完成" : task.state === "failed" ? "失败" : "已取消"}`
          : task.state === "cancelling"
            ? `${TITLES[task.kind]}：正在取消…`
            : TITLES[task.kind];
        const countText = task.total > 0 ? `${task.current} / ${task.total}` : "处理中";

        const tone = task.state === "failed" ? "error" : task.state === "succeeded" ? "success"
          : task.state === "cancelled" ? "warning" : "info";
        const Icon = terminal ? tone === "success" ? CircleCheck : tone === "error" ? CircleAlert : CircleMinus : LoaderCircle;
        const detail = task.error || (!terminal ? task.message : "");

        return (
          <NotificationCard key={task.id} duration={DISMISS_MS[task.state]} onDismiss={() => removeTask(task.id)}>
            <div className="notice notice-task" data-tone={tone} data-task={task.id}>
              <Icon className={terminal ? "notice-icon" : "notice-icon animate-spin"} aria-hidden />
              <strong role="status">{title}</strong>
              {!terminal && (
                <IconButton label={task.state === "cancelling" ? "正在取消…" : "取消这个任务"}
                  onClick={() => void cancel(task)} disabled={task.state === "cancelling"}>
                  <Square />
                </IconButton>
              )}
              {!terminal && <Progress.Root className="notice-progress" value={percent} aria-label={TITLES[task.kind]}>
                <Progress.Indicator style={percent === null ? undefined : { width: percent + "%" }} />
              </Progress.Root>}
              <p>
                {terminal ? task.message : countText}
                {!terminal && ` · ${DONE_LABELS[task.kind]} ${task.imported}`}
                {task.kind === "subs" && task.backlog > 0 ? ` · 待下载 ${task.backlog}` : ""}
              </p>
              {detail && (!terminal || detail !== task.message) && <p className="notice-detail" title={detail}>{detail}</p>}
            </div>
          </NotificationCard>
        );
      })}
    </>
  );
}
