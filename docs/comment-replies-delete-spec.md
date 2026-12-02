# 评论：移除点赞 + 回复 + 删除自己的评论 · 施工规格

> 依据用户确认：移除点赞；做一层回复；自己的评论可删除（Pixiv 不支持编辑）。
> 不改表情显示、相关推荐、普通评论发布。

## A. 后端

### A1. 移除点赞
- `src-tauri/src/net/pixiv.rs`：删除 `pub async fn set_comment_like(...)` 整个方法。
- `src-tauri/src/commands/online.rs`：删除 `online_comment_like` 命令。
- `src-tauri/src/lib.rs`：删除 `commands::online::online_comment_like` 注册。
- `OnlineComment` 的 `is_liked` / `like_count` 字段保留（解析不变，前端不使用）。

### A2. `OnlineComment` 增加 `has_replies`
```rust
pub struct OnlineComment {
    // ...现有字段
    /// 是否还有回复（v3 评论对象字段）
    pub has_replies: bool,
}
```
`parse_comment` 增加：
```rust
has_replies: value.get("has_replies").and_then(Value::as_bool).unwrap_or(false),
```

### A3. 回复列表方法
```rust
/// 某条评论下的回复。v2 是当前 App 使用的版本；v1 仅兜底。
pub async fn illust_comment_replies(
    &self,
    comment_id: i64,
    offset: Option<i64>,
) -> AppResult<OnlineCommentPage> {
    let offset = offset.unwrap_or(0).max(0);
    let v2 = format!(
        "{API_BASE}/v2/illust/comment/replies?comment_id={comment_id}&offset={offset}&limit=20"
    );
    match self.api_get_online(&v2).await {
        Ok(value) => Ok(parse_comment_page(&value)),
        Err(error) if error.code == "NOT_FOUND" => {
            let v1 = format!(
                "{API_BASE}/v1/illust/comment/replies?comment_id={comment_id}&offset={offset}&limit=20"
            );
            match self.api_get_online(&v1).await {
                Ok(value) => Ok(parse_comment_page(&value)),
                Err(second) if second.code == "NOT_FOUND" => Err(AppError::not_found(
                    "该评论的回复不可读取：可能已删除或当前账号不可见",
                )),
                Err(second) => Err(second),
            }
        }
        Err(error) => Err(error),
    }
}
```

### A4. `add_comment` 支持 `parent_comment_id`
签名改为：
```rust
pub async fn add_comment(
    &self,
    illust_id: i64,
    comment: &str,
    parent_comment_id: Option<i64>,
) -> AppResult<()>
```
form 构造改为：
```rust
let mut form = vec![
    ("illust_id", illust_id.to_string()),
    ("comment", comment.to_string()),
];
if let Some(parent) = parent_comment_id {
    form.push(("parent_comment_id", parent.to_string()));
}
```
其余（v1→v3 的 404 回退、鉴权、错误处理、缓存失效）不变。

### A5. 删除自己的评论
```rust
/// 删除自己发表的评论。候选 v1 → v3，仅 404 回退。
pub async fn delete_comment(&self, comment_id: i64) -> AppResult<()> {
    // 结构照抄 add_comment 的候选循环：
    // candidates = [/{API_BASE}/v1/illust/comment/delete, /{API_BASE}/v3/illust/comment/delete]
    // form = [("comment_id", comment_id.to_string())]
    // 401 换票 / 403 / 429 / 非 2xx 解析 error.message
    // 成功 return Ok(())
}
```

### A6. 命令（`commands/online.rs`）
```rust
#[tauri::command]
pub async fn online_illust_comment_replies(state, comment_id: i64, offset: Option<i64>) -> AppResult<OnlineCommentPage>

#[tauri::command]
pub async fn online_add_comment(state, illust_id: i64, comment: String, parent_comment_id: Option<i64>) -> AppResult<()>

#[tauri::command]
pub async fn online_delete_comment(state, comment_id: i64) -> AppResult<()>
```
- `online_add_comment` 保留空串与 500 字校验；
- `online_delete_comment` 无需额外校验。

### A7. `lib.rs` 注册
新增 `online_illust_comment_replies`、`online_delete_comment`；删除 `online_comment_like`；`online_add_comment` 已有。

## B. 前端

### B1. `src/types/ipc.ts`
- `OnlineComment` 增加 `has_replies: boolean;`
- `OnlineCommentPage` 不变（回复列表复用）。

### B2. `src/lib/ipc.ts`
- 删除 `onlineCommentLike`；
- 新增 `onlineIllustCommentReplies: "online_illust_comment_replies"`、`onlineDeleteComment: "online_delete_comment"`。

### B3. `src/components/online/OnlineComments.tsx` 重构

**移除点赞**：删除 `liked` state、`toggleLike`、点赞按钮及相关 import（`Heart` 保留给表情？不需要则删除）。

**新增状态**：
```tsx
const [selfUserId, setSelfUserId] = useState<number | null>(null);
const [replyTo, setReplyTo] = useState<OnlineComment | null>(null);
const [deleteTarget, setDeleteTarget] = useState<OnlineComment | null>(null);
const [deleting, setDeleting] = useState(false);
const [expanded, setExpanded] = useState<Set<number>>(() => new Set());

useEffect(() => {
  call<OnlineSelf>(CMD.onlineSelf)
    .then((self) => setSelfUserId(self.user_id))
    .catch(() => setSelfUserId(null));
}, []);
```

**评论项渲染**（抽 `CommentItem` 局部组件，供主列表与回复列表复用）：
- 头部：头像 + 用户名 + 日期；
- 正文：`comment.comment`（非空才渲染）+ 表情（现有 `CommentStamp`）；
- 操作行（`mt-1 flex items-center gap-3 text-micro`）：
  - `回复` 按钮 → `onReply(comment)`（设置 replyTo，滚到底部输入区并聚焦）；
  - `has_replies` 时显示 `查看回复 / 收起回复`（切换 expanded）；
  - `comment.user_id === selfUserId` 时显示 `删除`（`text-danger`）→ 打开确认框；
- 展开后渲染 `<CommentReplies commentId={comment.id} onReply={onReply} />`（缩进 `ml-8`）。

**子组件 `CommentReplies`**：
```tsx
function CommentReplies({ commentId, onReply }: { commentId: number; onReply: (c: OnlineComment) => void }) {
  const [items, setItems] = useState<OnlineComment[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 首屏 call(CMD.onlineIllustCommentReplies, { commentId, offset: 0 })
  // 加载更多 offset = items.length
  // 渲染 CommentItem 列表（depth=1，不再展开回复）
}
```

**输入区改造**：
- `replyTo` 非空时，输入框上方显示一行：
  ```tsx
  <div className="mb-2 flex items-center gap-2 text-micro" style={{ color: "var(--viewer-text-2)" }}>
    <span>回复 @{replyTo.user_name}</span>
    <button type="button" onClick={() => setReplyTo(null)} className="text-text-3">取消</button>
  </div>
  ```
- 发送：
  ```tsx
  await call(CMD.onlineAddComment, { illustId, comment: text, parentCommentId: replyTo?.id ?? null });
  ```
- 发送成功后：清空草稿、`setReplyTo(null)`、`await loadFirstPage()`；
- 聚焦：给 textarea 一个 `ref`，`onReply` 时 `textareaRef.current?.focus()`。

**删除确认**：
```tsx
<Dialog
  open={deleteTarget !== null}
  title="删除评论"
  confirmLabel="删除"
  danger
  busy={deleting}
  onCancel={() => setDeleteTarget(null)}
  onConfirm={async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await call(CMD.onlineDeleteComment, { commentId: deleteTarget.id });
      setDeleteTarget(null);
      await loadFirstPage();
    } catch (reason) { report(reason); }
    finally { setDeleting(false); }
  }}
>
  <p>删除后无法恢复，确定删除这条评论吗？</p>
</Dialog>
```

### B4. 不改
- 表情显示、相关推荐、`online_illust_comments` 列表接口；
- 评论面板布局与底部固定条。

## C. 验收
1. `cd src-tauri && cargo check` 通过；`cargo test --lib` 通过；`pnpm build` 通过。
2. 点赞入口完全消失（前端 grep `onlineCommentLike`、`set_comment_like` 为 0）。
3. 回复：
   - 点击「回复」后输入区显示「回复 @用户名」并可发送带 parent_comment_id 的请求；
   - `has_replies` 的评论可展开回复列表，加载更多可用；回复项显示头像/名字/日期/内容/表情；
   - 取消回复后恢复普通评论。
4. 删除：
   - 自己的评论显示「删除」，别人的不显示；
   - 确认后调用删除接口并从列表移除；失败提示。
5. 无颜色字面量（`var(--...)` 除外）；不改其它功能。

## D. 非目标
- 不做评论编辑（Pixiv 不支持）；
- 不做多层楼中楼（只一层回复）；
- 不做回复的回复。
