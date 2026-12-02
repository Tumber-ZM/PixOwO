# 评论删除后残留修复 · 施工规格

> 根因：删除接口只带 comment_id，后端未清评论列表缓存（`api_get_online` 对 `/illust/comments` 有 60s TTL）。
> 前端删除后 `loadFirstPage()` 命中旧缓存 → 已删评论仍在列表 → 再点删除必 404。
> 修复：后端删除成功后清空全部评论相关缓存；前端删除成功后本地立即移除该条。

## A. 后端 `src-tauri/src/net/pixiv.rs`

### A1. 新增全量评论缓存清理
```rust
/// 删除评论时只有 comment_id、拿不到作品 ID：直接清掉所有评论列表/回复缓存。
fn invalidate_all_comment_caches(&self) {
    if let Ok(mut guard) = self.api_cache.lock() {
        guard.retain(|key| {
            !key.contains("/illust/comments") && !key.contains("/illust/comment/replies")
        });
    }
}
```

### A2. `delete_comment` 成功分支调用
在 `self.note_success();` 之后、`return Ok(());` 之前：
```rust
self.invalidate_all_comment_caches();
```

> `add_comment` 现有的 `invalidate_comment_cache(illust_id)` 保持不变。

## B. 前端 `src/components/online/OnlineComments.tsx`

`confirmDelete` 改为本地立即移除，不再依赖重新拉取：
```tsx
const confirmDelete = async () => {
  const target = deleteTarget;
  if (!target) return;
  setDeleting(true);
  setError(null);
  try {
    await call(CMD.onlineDeleteComment, { commentId: target.id });
    setDeleteTarget(null);
    // 先从本地列表移除，避免缓存/分页导致「删了还在」
    setItems((prev) => prev.filter((comment) => comment.id !== target.id));
    // 已展开的回复列表重载（后端缓存已清）
    setRepliesVersion((prev) => prev + 1);
  } catch (reason: unknown) {
    report(reason);
  } finally {
    setDeleting(false);
  }
};
```
注意：
- 删除的是回复项（depth=1）时，`onDelete` 同样走这个函数；`setItems` 过滤不到（回复在 `CommentReplies` 内部），但 `repliesVersion` 递增会让回复列表重新加载（后端缓存已清）。
- 移除原来 `await loadFirstPage();` 的调用，避免列表跳回第一页与缓存覆盖。

## C. 验收
1. `cargo check`、`cargo test --lib`、`pnpm build` 通过。
2. 删除自己的评论：点击确认后该条立即从列表消失；再次打开评论面板确认已删除。
3. 连续对同一位置操作不会出现 404（因为列表已无该条）。
4. 删除回复后，父评论展开的回复列表刷新且不再包含该回复。
5. 不新增颜色字面量、不改其它评论逻辑。

## D. 非目标
- 不做删除撤销；
- 不改评论分页规则。
