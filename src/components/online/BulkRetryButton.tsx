import { retryAllFailedTiles, useFailedTileCount } from "../../lib/failedTiles";
import { Button } from "../ui";

/**
 * 悬浮"重试全部失败（N）"（issue #7 第 2 点）。
 * 无失败卡时不渲染；N 来自失败卡注册表，隐藏分区的失败也计入。
 */
export function BulkRetryButton() {
  const count = useFailedTileCount();
  if (count === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center">
      <Button variant="primary" className="pointer-events-auto rounded-full px-5 shadow-lg" onClick={() => retryAllFailedTiles()}>
        重试全部失败（{count}）
      </Button>
    </div>
  );
}
