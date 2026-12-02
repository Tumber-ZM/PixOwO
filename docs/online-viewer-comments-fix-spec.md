# 评论 404 修复 + 相关推荐横向卷轴条 · 施工规格

## A. 评论接口 404 兼容处理

### A1. `src-tauri/src/net/pixiv.rs` — `illust_comments`
现状：只请求 `/v1/illust/comments`，404 直接冒泡成「Pixiv 上没有找到这个资源」。

改为：
```rust
/// 一页评论。offset 为页偏移（0 起，步长 20）。
///
/// 个别作品/风控场景下 v1 会返回 404（伪装成资源不存在），
/// 这里对 404 再试一次 v2，仍失败则给出可读文案而不是「资源不存在」。
pub async fn illust_comments(&self, illust_id: i64, offset: Option<i64>) -> AppResult<OnlineCommentPage> {
    let offset = offset.unwrap_or(0).max(0);
    let v1 = format!("{API_BASE}/v1/illust/comments?illust_id={illust_id}&offset={offset}&limit=20");
    match self.api_get_online(&v1).await {
        Ok(value) => Ok(parse_comment_page(&value)),
        Err(error) if error.code == "NOT_FOUND" => {
            let v2 = format!("{API_BASE}/v2/illust/comments?illust_id={illust_id}&offset={offset}&limit=20");
            match self.api_get_online(&v2).await {
                Ok(value) => Ok(parse_comment_page(&value)),
                Err(second) if second.code == "NOT_FOUND" => Err(AppError::not_found(
                    "该作品的评论不可读取：可能已关闭评论、作品已删除或当前账号不可见",
                )),
                Err(second) => Err(second),
            }
        }
        Err(error) => Err(error),
    }
}
```

### A2. 前端错误展示（`OnlineComments.tsx`）
错误区域保持现有 `text-micro text-danger` + 重试按钮；无需改结构。
仅当错误 code 为 `NOT_FOUND` 时文案已由后端改得更具体，前端原样显示即可。

### A3. 验收
- `cargo check` 通过；
- 评论仍失败时的提示不再是「Pixiv 上没有找到这个资源」，而是说明可能原因；
- 若 v1 恢复正常则行为不变。

## B. 相关推荐改「固定横向卷轴条」

### B1. `src/components/online/OnlineRelated.tsx` 重写
要求：
- 单行横向排列，卡片固定宽度 96px（`w-24 shrink-0`），缩略图 96×96 方形，标题单行截断；
- 容器 `flex gap-2 overflow-x-auto scroll-x-hidden`；
- **滚轮横向滚动**：鼠标在推荐条上滚轮时，纵向 `deltaY` 转换为 `scrollLeft` 增量（非 passive 监听）；
- 保留原有数据请求逻辑（`illustId` 变化重新拉取、取前 12、失败/空返回 null）；
- 加载态：4 个 96×96 骨架方块横排；
- 不再显示 SectionTitle「相关作品」，改为在左侧固定一个小标签？——**否**：因为是固定条，标题占宽，改为下方/上方都不合适。规格定为：**不显示标题**，靠位置（底栏上方）与视觉自明。若需要提示，卡片 `title` 属性已有作品名。

完整实现：
```tsx
import { useEffect, useRef, useState } from "react";

import { CMD, call } from "../../lib/ipc";
import { useOnlineImage } from "../../lib/onlineImage";
import type { OnlineIllust, OnlinePage } from "../../types/ipc";

interface OnlineRelatedProps {
  illustId: number;
  onOpen: (item: OnlineIllust) => void;
}

const SKELETONS = [0, 1, 2, 3, 4];

function RelatedTile({ item, onOpen }: { item: OnlineIllust; onOpen: (item: OnlineIllust) => void }) {
  const image = useOnlineImage(item.url_square);
  return (
    <button
      type="button"
      className="w-24 shrink-0 text-left"
      title={item.title}
      onClick={() => onOpen(item)}
    >
      <div className="h-24 w-24 overflow-hidden rounded bg-surface-2">
        {image.src && <img src={image.src} alt="" className="h-full w-full object-cover" />}
      </div>
      <p className="mt-1 truncate text-micro" style={{ color: "var(--viewer-text-2)" }}>
        {item.title}
      </p>
    </button>
  );
}

/**
 * 相关作品横向卷轴条：固定在信息区底部操作条上方，不随上方内容滚动。
 * 指针在本条上滚动滚轮时，纵向增量转成横向滚动。
 */
export function OnlineRelated({ illustId, onOpen }: OnlineRelatedProps) {
  const [items, setItems] = useState<OnlineIllust[]>([]);
  const [loading, setLoading] = useState(true);
  const scrollerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setItems([]);
    call<OnlinePage>(CMD.onlineIllustRelated, { illustId, cursor: null })
      .then((page) => {
        if (!cancelled) setItems(page.items.slice(0, 12));
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [illustId]);

  // 滚轮转横向：React 的 onWheel 在根部是 passive，preventDefault 无效，必须手动挂非 passive
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  if (!loading && items.length === 0) return null;

  return (
    <div
      ref={scrollerRef}
      className="scroll-x-hidden flex shrink-0 gap-2 overflow-x-auto border-t px-4 py-3"
      style={{ borderColor: "var(--viewer-line)" }}
    >
      {loading
        ? SKELETONS.map((key) => (
            <div key={key} className="h-24 w-24 shrink-0 rounded bg-surface-2" />
          ))
        : items.map((item) => (
            <RelatedTile key={item.illust_id} item={item} onOpen={onOpen} />
          ))}
    </div>
  );
}
```

### B2. `src/components/online/OnlineViewer.tsx` 结构调整
当前结构：
```
<aside>
  评论面板 或 详情内容（flex-1 overflow-y-auto）
  底部操作条
</aside>
```
改为：
```
<aside>
  评论面板 或 详情内容（flex-1 overflow-y-auto）
  {panel === "detail" && <OnlineRelated illustId={item.illust_id} onOpen={openOnlineViewer} />}   ← 固定条，在底栏上方
  底部操作条
</aside>
```
要求：
- 从详情内容区**移除**现有的 `<OnlineRelated .../>`（原在描述之后）；
- 相关推荐条只在详情面板显示（评论面板不显示，避免评论输入区被挤）；
- 条本身 `shrink-0`，内容区继续 `min-h-0 flex-1 overflow-y-auto`，两者互不影响；
- 传 `key={item.illust_id}` 防切换作品时旧数据闪帧。

### B3. 验收
1. `pnpm build` 通过；
2. 相关推荐显示为单行横向条，固定在底部操作条上方；上方详情内容上下滚动时推荐条不动；
3. 鼠标在推荐条上滚动滚轮 → 推荐条左右滚动，页面不上下滚动；
4. 点击推荐卡片切换当前作品；切换后推荐条刷新为新作品的相关作品；
5. 加载时显示 4 个方块骨架；无相关作品/失败时整条不显示（不留空白）；
6. 评论面板打开时推荐条隐藏；
7. 无颜色字面量；不改本地查看器。

## C. 非目标
- 不实现评论回复/删除；
- 不改评论列表布局；
- 不改相关推荐的接口与数量（仍 12 个）。
