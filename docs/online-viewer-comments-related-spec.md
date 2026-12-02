# 在线查看器：数据条图标化 + 评论（发布/点赞）+ 相关推荐 · 施工规格

> 依据 `docs/online-viewer-comments-related-plan.md`（A~H 采纳）。
> 分两阶段：后端命令 → 前端组件与集成。严格按本规格，不改其它在线功能。

## A. 后端

### A1. `src-tauri/src/net/pixiv.rs` 新增结构
```rust
/// 一条作品评论
#[derive(Debug, Clone, Serialize)]
pub struct OnlineComment {
    pub id: i64,
    pub user_id: i64,
    pub user_name: String,
    pub user_avatar: Option<String>,
    pub comment: String,
    pub date: Option<String>,
    pub is_liked: bool,
    pub like_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OnlineCommentPage {
    pub items: Vec<OnlineComment>,
    pub next: Option<String>,
}
```

解析函数（同文件，放在 `parse_online_page` 附近）：
```rust
fn parse_comment_page(value: &Value) -> OnlineCommentPage {
    let items = value
        .get("comments")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(parse_comment).collect())
        .unwrap_or_default();
    let next = value
        .get("next_url")
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .map(str::to_string);
    OnlineCommentPage { items, next }
}

fn parse_comment(value: &Value) -> Option<OnlineComment> {
    let id = value.get("id")?.as_i64()?;
    let user = value.get("user");
    let comment = value
        .get("comment")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let comment = if comment.trim().is_empty() {
        // 贴图评论没有文本，用占位避免空白行
        "[贴图]".to_string()
    } else {
        comment
    };
    Some(OnlineComment {
        id,
        user_id: user.and_then(|u| u.get("id")).and_then(Value::as_i64).unwrap_or(0),
        user_name: user
            .and_then(|u| u.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        user_avatar: user
            .and_then(|u| u.pointer("/profile/image_urls/px_50x50"))
            .and_then(Value::as_str)
            .map(str::to_string),
        comment,
        date: value.get("date").and_then(Value::as_str).map(str::to_string),
        is_liked: value.get("is_liked").and_then(Value::as_bool).unwrap_or(false),
        like_count: value
            .get("like_count")
            .or_else(|| value.get("likes"))
            .and_then(Value::as_i64),
    })
}
```

### A2. 客户端方法（`impl PixivClient`，放在 `online_detail` 附近）
```rust
/// 一页评论。offset 为页偏移（0 起，步长 20）。
pub async fn illust_comments(&self, illust_id: i64, offset: Option<i64>) -> AppResult<OnlineCommentPage> {
    let offset = offset.unwrap_or(0).max(0);
    let url = format!(
        "{API_BASE}/v1/illust/comments?illust_id={illust_id}&offset={offset}&limit=20"
    );
    let value = self.api_get_online(&url).await?;
    Ok(parse_comment_page(&value))
}

/// 相关作品，复用在线列表解析。
pub async fn illust_related(&self, illust_id: i64, next: Option<&str>) -> AppResult<OnlinePage> {
    let url = match next {
        Some(next) if next.starts_with("https://app-api.pixiv.net/") => next.to_string(),
        _ => format!("{API_BASE}/v2/illust/related?illust_id={illust_id}&filter=for_android"),
    };
    self.online_feed(&url).await
}
```

### A3. 发布 / 点赞（POST）
照抄 `set_bookmark` 的鉴权与错误处理循环（`ensure_online_ready` → `throttle_online` → `access_token` →
`stamp(self.http.post(&url)).bearer_auth(token).form(&form)` → 401 重试一次 → 403 风控 → 429 限流 → 非 2xx 解析 error/message → `note_success`）。

```rust
/// 发布评论。成功后清评论列表缓存，下次拉取能看到新评论。
pub async fn add_comment(&self, illust_id: i64, comment: &str) -> AppResult<()> {
    let url = format!("{API_BASE}/v1/illust/comment/add");
    let form = vec![
        ("illust_id", illust_id.to_string()),
        ("comment", comment.to_string()),
    ];
    // ... 照抄 set_bookmark 的 POST 循环，错误文案用「评论发布」
    // 成功后：self.invalidate_comment_cache(illust_id);
    Ok(())
}

/// 点赞 / 取消点赞评论。
pub async fn set_comment_like(&self, comment_id: i64, liked: bool) -> AppResult<()> {
    let url = format!("{API_BASE}/v1/illust/comment/like");
    let form = vec![
        ("comment_id", comment_id.to_string()),
        ("action", if liked { "add".to_string() } else { "remove".to_string() }),
    ];
    // ... 同上循环，错误文案用「评论点赞」
    Ok(())
}

fn invalidate_comment_cache(&self, illust_id: i64) {
    if let Ok(mut guard) = self.api_cache.lock() {
        guard.retain(|key| !key.contains(&format!("/v1/illust/comments?illust_id={illust_id}")));
    }
}
```
> 若实测 404，把 `comment/add` 改 `comment/add` 的 v2 变体前先报告，不自行改结构。

### A4. `src-tauri/src/commands/online.rs` 新增命令
```rust
use crate::net::pixiv::{OnlineCommentPage, OnlinePage}; // 按文件实际 use 调整

#[tauri::command]
pub async fn online_illust_comments(
    state: tauri::State<'_, OnlineClient>,
    illust_id: i64,
    offset: Option<i64>,
) -> AppResult<OnlineCommentPage> {
    client(&state)?.illust_comments(illust_id, offset).await
}

#[tauri::command]
pub async fn online_add_comment(
    state: tauri::State<'_, OnlineClient>,
    illust_id: i64,
    comment: String,
) -> AppResult<()> {
    let text = comment.trim();
    if text.is_empty() {
        return Err(AppError::invalid("评论内容不能为空"));
    }
    if text.chars().count() > 500 {
        return Err(AppError::invalid("评论最多 500 字"));
    }
    client(&state)?.add_comment(illust_id, text).await
}

#[tauri::command]
pub async fn online_comment_like(
    state: tauri::State<'_, OnlineClient>,
    comment_id: i64,
    liked: bool,
) -> AppResult<()> {
    client(&state)?.set_comment_like(comment_id, liked).await
}

#[tauri::command]
pub async fn online_illust_related(
    state: tauri::State<'_, OnlineClient>,
    illust_id: i64,
    cursor: Option<String>,
) -> AppResult<OnlinePage> {
    client(&state)?.illust_related(illust_id, cursor.as_deref()).await
}
```

### A5. `src-tauri/src/lib.rs` 注册
在 `invoke_handler` 的 online 命令列表中按字母序插入：
`online_add_comment`、`online_comment_like`、`online_illust_comments`、`online_illust_related`。

### A6. 后端验收
- `cd src-tauri && cargo check` 通过（无 warning）；
- 4 个命令已注册；不修改现有命令行为。

## B. 前端类型与 IPC

### B1. `src/types/ipc.ts`
```ts
export interface OnlineComment {
  id: number;
  user_id: number;
  user_name: string;
  user_avatar: string | null;
  comment: string;
  date: string | null;
  is_liked: boolean;
  like_count: number | null;
}

export interface OnlineCommentPage {
  items: OnlineComment[];
  next: string | null;
}
```

### B2. `src/lib/ipc.ts`
在 CMD 对象中新增：
```ts
onlineIllustComments: "online_illust_comments",
onlineAddComment: "online_add_comment",
onlineCommentLike: "online_comment_like",
onlineIllustRelated: "online_illust_related",
```

## C. 前端组件

### C1. `src/components/online/OnlineComments.tsx`（新建）
职责：评论二级面板，含列表、分页、发布、点赞。

```tsx
interface OnlineCommentsProps {
  illustId: number;
  onBack: () => void;
}
```

实现要点：
- state：`items: OnlineComment[]`、`next: string | null`、`loading`、`error`、`draft`、`sending`；
- 首次挂载（`illustId` 变化）拉第一页：
  ```ts
  call<OnlineCommentPage>(CMD.onlineIllustComments, { illustId, offset: 0 })
  ```
- 「加载更多」：用 `offset = items.length` 再拉一页并 `setItems((prev) => [...prev, ...page.items])`；
- 顶部：`IconButton`（`ArrowLeft`，label「返回详情」）+ 「评论」标题；
- 列表项：
  - 24px 圆头像：`useOnlineImage(comment.user_avatar)`（从 `../../lib/onlineImage`），加载前首字母占位；
  - 用户名 `text-body` + 日期 `text-micro text-text-3`（`date.slice(0,10)`）；
  - 正文 `text-body whitespace-pre-wrap break-words`；
  - 点赞按钮（评论项底部）：
    ```tsx
    <button type="button" className="flex items-center gap-1 text-micro"
      style={{ color: liked ? "var(--color-accent-text)" : "var(--viewer-text-2)" }}
      onClick={() => toggleLike(comment)}>
      <Heart size={12} fill={liked ? "currentColor" : "none"} />
      {comment.like_count != null && <span>{comment.like_count}</span>}
    </button>
    ```
    `liked` 用本地 `Map<number, boolean>` 覆盖 `comment.is_liked`；点击先乐观切换，调用 `CMD.onlineCommentLike`，失败回滚并 `setError`；
- 底部固定输入区（`border-t` + `p-4`）：
  - `textarea` 2 行、`box-input`、`maxLength={500}`、placeholder「写下你的评论…」；
  - 右下角字数 `{draft.length}/500`（`text-micro text-text-3`）；「发送」`Button`（`variant="primary"`），`disabled={sending || !draft.trim()}`；
  - 发送成功：清空 draft，调用 `refreshFirstPage()`（重新拉第一页替换列表），失败保留草稿并提示；
- 空态：「还没有评论」（`text-micro text-text-3`）；错误 `text-micro text-danger` + 重试按钮；
- 所有异步失败用 `isAppError` 取 message。

### C2. `src/components/online/OnlineRelated.tsx`（新建）
```tsx
interface OnlineRelatedProps {
  illustId: number;
  onOpen: (item: OnlineIllust) => void;
}
```
- `useEffect` 依赖 `illustId`：`call<OnlinePage>(CMD.onlineIllustRelated, { illustId, cursor: null })`，取前 12 个；
- 渲染：`SectionTitle`「相关作品」+ `grid grid-cols-2 gap-2`；
- 每项：`button` 包 1:1 缩略图（`useOnlineImage(item.url_square)`，`object-cover rounded`）+ 标题单行 `truncate text-micro`；
- 点击：`onOpen(item)`；
- 加载中：6 个 `aspect-square rounded bg-surface-2` 骨架；
- 空/失败：返回 null（不显示分区）。

### C3. `src/components/online/OnlineViewer.tsx` 集成
1. **数据条图标化**：删除「Pixiv 数据」SectionCard，改为作者/徽章下方一行：
   ```tsx
   <div className="mt-2 flex items-center gap-4 text-label" style={{ color: "var(--viewer-text-2)" }}>
     <span className="inline-flex items-center gap-1"><Heart size={14} />{item.total_bookmarks.toLocaleString("en-US")}</span>
     <span className="inline-flex items-center gap-1"><Eye size={14} />{item.total_view.toLocaleString("en-US")}</span>
   </div>
   ```
2. **相关推荐**：详情视图内容末尾（描述之后）挂 `<OnlineRelated illustId={item.illust_id} onOpen={openOnlineViewer} />`；
3. **评论入口**：底部固定条 `ml-auto` 之前加
   ```tsx
   <IconButton label="评论" onClick={() => setPanel("comments")}>
     <MessageSquare size={16} />
   </IconButton>
   ```
   （放在左侧组，与右侧三个操作分开；`setPanel` 为本地 state）
4. **panel 切换**：
   ```tsx
   const [panel, setPanel] = useState<"detail" | "comments">("detail");
   useEffect(() => { setPanel("detail"); }, [item?.illust_id]);
   ```
   内容区：`panel === "comments" ? <OnlineComments illustId={item.illust_id} onBack={() => setPanel("detail")} /> : (原详情内容)`
   底部条在评论面板时仍显示（收藏/下载/浏览器可用）或隐藏？**保持显示**，评论面板自带输入区在内容区底部，二者不冲突（输入区放在内容区内部，不占底部条）。
5. 新增 import：`Eye, Heart, MessageSquare`（`Bookmark/Download/ExternalLink` 保留），`OnlineComments`、`OnlineRelated`。

## D. 验收
1. `cd src-tauri && cargo check` 通过；`pnpm build` 通过。
2. 在线查看器：
   - 收藏/浏览显示为图标+数字一行（千分位）；
   - 底部条出现评论按钮，点击切到评论面板，图片区不受影响；
   - 评论列表加载、加载更多、空/错态正常；发布后新评论出现在顶部；点赞可切换且失败回滚；
   - 返回按钮回到详情，作品/页码不变；
   - 切换作品自动回详情；
   - 相关推荐 2 列最多 12 个，点击切换当前作品，加载失败不显示分区。
3. `grep -rn "text-subheading" src/components/online/OnlineViewer.tsx` 数据块大数字已移除（如有其它用途可保留，需说明）。
4. 无颜色字面量；不改本地查看器、不改在线列表/搜索。
5. 后端只新增命令，不改现有命令签名。

## E. 非目标
- 评论回复（楼中楼）、评论删除；
- 相关推荐分页/换一批；
- 评论富文本/表情。
