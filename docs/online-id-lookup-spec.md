# 在线搜索「ID 直达」施工规格

> 目标：在线搜索页支持输入**作品 ID**直接打开查看器、输入**作者 ID**直接进入作者页。
> 只做在线搜索，不动本地画廊与后端（接口已存在）。

## 1. 新增组件 `src/components/online/IdLookup.tsx`

完整实现如下（照抄，不自行改设计）：

```tsx
import { useState } from "react";

import { CMD, call, isAppError } from "../../lib/ipc";
import { useUi } from "../../stores/ui";
import type { OnlineDetail, OnlineIllust, OnlineUser } from "../../types/ipc";
import { Button } from "../ui";

/** 把详情接口返回的作品转成查看器需要的列表结构（列表字段用首图占位） */
function toIllust(detail: OnlineDetail): OnlineIllust {
  const first = detail.image_urls[0] ?? "";
  return {
    illust_id: detail.illust_id,
    title: detail.title,
    url_square: first,
    url_medium: first,
    url_large: first,
    url_original: detail.original_urls[0] ?? first,
    width: detail.width ?? 0,
    height: detail.height ?? 0,
    page_count: detail.page_count,
    user_id: detail.author_id,
    user_name: detail.author_name,
    user_avatar: detail.author_avatar,
    create_date: detail.create_date,
    ai_type: detail.ai_type,
    is_ugoira: detail.is_ugoira,
    is_r18: detail.is_r18,
    tags: detail.tags.map((tag) => tag.name),
    total_view: detail.total_view,
    total_bookmarks: detail.total_bookmarks,
    is_bookmarked: false,
  };
}

/** 纯数字 ID 校验：正整数，1–12 位 */
function parseId(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,12}$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * 在线搜索页的 ID 直达：作品 ID → 查看器，作者 ID → 作者页。
 * 后端 `online_illust_detail` / `online_user_detail` 已存在，这里只做入口与错误提示。
 */
export function IdLookup() {
  const openViewer = useUi((state) => state.openOnlineViewer);
  const openAuthor = useUi((state) => state.openOnlineAuthor);
  const setSourceKey = useUi((state) => state.setOnlineSourceKey);

  const [illustId, setIllustId] = useState("");
  const [userId, setUserId] = useState("");
  const [busy, setBusy] = useState<"illust" | "user" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = (reason: unknown) =>
    setError(isAppError(reason) ? reason.message : String(reason));

  const openIllust = async () => {
    const id = parseId(illustId);
    if (id === null) {
      setError("请输入正确的作品 ID（纯数字）");
      return;
    }
    setBusy("illust");
    setError(null);
    try {
      const detail = await call<OnlineDetail>(CMD.onlineIllustDetail, { illustId: id });
      // 直达没有来源列表：清空来源键，查看器的上一个/下一个按钮自然禁用
      setSourceKey("");
      openViewer(toIllust(detail));
    } catch (reason: unknown) {
      fail(reason);
    } finally {
      setBusy(null);
    }
  };

  const openUser = async () => {
    const id = parseId(userId);
    if (id === null) {
      setError("请输入正确的作者 ID（纯数字）");
      return;
    }
    setBusy("user");
    setError(null);
    try {
      const user = await call<OnlineUser>(CMD.onlineUserDetail, { userId: id });
      openAuthor(user.user_id, user.name);
    } catch (reason: unknown) {
      fail(reason);
    } finally {
      setBusy(null);
    }
  };

  const onEnter = (event: React.KeyboardEvent<HTMLInputElement>, run: () => void) => {
    if (event.key === "Enter") {
      event.preventDefault();
      run();
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-micro text-text-2">
        ID 直达：知道 Pixiv 作品或作者 ID 时，直接打开，不用关键词搜索。
      </p>
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-micro text-text-2">作品 ID</span>
          <div className="flex items-center gap-2">
            <input
              className="box-input w-[180px]"
              inputMode="numeric"
              placeholder="例如 12345678"
              value={illustId}
              onChange={(event) => setIllustId(event.currentTarget.value)}
              onKeyDown={(event) => onEnter(event, () => void openIllust())}
              aria-label="作品 ID"
            />
            <Button
              className="shrink-0"
              disabled={busy !== null}
              onClick={() => void openIllust()}
            >
              {busy === "illust" ? "打开中…" : "打开作品"}
            </Button>
          </div>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-micro text-text-2">作者 ID</span>
          <div className="flex items-center gap-2">
            <input
              className="box-input w-[180px]"
              inputMode="numeric"
              placeholder="例如 1234567"
              value={userId}
              onChange={(event) => setUserId(event.currentTarget.value)}
              onKeyDown={(event) => onEnter(event, () => void openUser())}
              aria-label="作者 ID"
            />
            <Button
              className="shrink-0"
              disabled={busy !== null}
              onClick={() => void openUser()}
            >
              {busy === "user" ? "打开中…" : "打开作者"}
            </Button>
          </div>
        </label>
      </div>
      {error && <p className="text-micro text-danger">{error}</p>}
    </div>
  );
}
```

说明：
- 错误信息两种来源：`AppError.message`（如「作品不存在」/「请求失败」）或纯数字校验提示。
- `setSourceKey("")` 是必要步骤：`onlineSourceKey` 为假值时查看器不挂旧列表，避免出现错误的上一个/下一个。
- 不写搜索历史、不改 `onlineQuery`、不触发 `onlineSearch`。

## 2. `src/views/online/SearchView.tsx` 挂载

在空搜索分支（`if (!query.trim())` 的返回 JSX）里，于「搜索 Pixiv / 说明」之后、「最近搜索」之前插入：

```tsx
<IdLookup />
```

并在顶部 import：`import { IdLookup } from "../../components/online/IdLookup";`

顺序：标题 → 说明 → **ID 直达** → 最近搜索。

## 3. 不改动

- `src-tauri` 后端（`online_illust_detail` / `online_user_detail` 已存在）。
- `OnlineViewer`、`OnlineAuthorView`、`onlineSourceKey` 的既有逻辑。
- 顶栏搜索框与关键词搜索流程。
- 本地画廊搜索（本次不做）。
- 其它在线分区。

## 4. 验收

1. `pnpm build` 通过。
2. 在线搜索页无关键词时：显示「ID 直达」区，含作品 ID / 作者 ID 两个输入与按钮，「最近搜索」仍在其后。
3. 输入合法作品 ID + Enter 或点按钮：打开查看器并加载该作品；查看器上一个/下一个按钮为禁用态（无来源列表）。
4. 输入不存在的作品 ID：显示后端错误原文，不打开查看器。
5. 输入合法作者 ID：进入该作者页。
6. 输入非数字（如 `abc`、空、`0`、负数）点按钮：显示「请输入正确的作品 ID（纯数字）」类提示，不发请求。
7. 加载中两个按钮均禁用，文案变「打开中…」。
8. 无颜色字面量、无布局回归、不新增后端命令、不改本地搜索。

## 5. 非目标
- 不做本地画廊作者 ID 搜索（用户已明确只做在线）。
- 不做单输入框自动区分作品/作者。
- 不做搜索无结果时的「按 ID 直达」引导。
