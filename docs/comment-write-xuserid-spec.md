# 评论删除/发布 404 修复：补 X-User-Id · 施工规格

> 根因：Pixiv App API 的评论写操作要求请求头 `X-User-Id`（当前登录用户 ID）。
> 参考实现 `pixiv-cli` 的 API Client 构造时显式传入 `UserID`（`api.New(api.Config{... UserID: value.UserID})`）。
> 我们的 POST 只带 Bearer token，导致 `/v1/illust/comment/delete` 与 `/v1/illust/comment/add` 返回 404。
> 端点版本确认：评论列表 `v3`，发布/删除仍是 `v1`（无需 v3 候选）。

## A. `src-tauri/src/net/pixiv.rs`

### A1. 新增私有辅助：取当前用户 ID
`self.self_user()` 已有缓存（token 换票响应里的 `user.id`），可直接用：
```rust
/// 评论写操作要求 X-User-Id；失败时说明账号身份不可用。
async fn comment_user_id(&self) -> AppResult<String> {
    let (user_id, _) = self.self_user().await?;
    Ok(user_id.to_string())
}
```

### A2. `add_comment` 改造
1. 删除 v3 候选，只保留 `format!("{API_BASE}/v1/illust/comment/add")`；
2. 循环前取一次：
   ```rust
   let user_id = self.comment_user_id().await?;
   ```
3. POST 请求链增加 header：
   ```rust
   .header("X-User-Id", user_id.as_str())
   ```
4. 其余（401 换票、403、429、错误解析、缓存失效）保持不变。
5. 由于只剩一个候选，删除 `candidates` / `candidate` 变量与 404 换端点逻辑。

### A3. `delete_comment` 改造
1. 只保留 `format!("{API_BASE}/v1/illust/comment/delete")`；
2. 循环前取 `let user_id = self.comment_user_id().await?;`
3. POST 链增加 `.header("X-User-Id", user_id.as_str())`；
4. 删除候选循环，其余错误处理保持。

### A4. 不改
- `illust_comments`（v3）与 `illust_comment_replies`（v2→v1）；
- 命令签名与前端；
- 其它在线接口。

## B. 验收
1. `cd src-tauri && cargo check` 通过；`cargo test --lib` 通过。
2. `grep -n "X-User-Id" src-tauri/src/net/pixiv.rs` 命中两处（add / delete）。
3. `grep -n "v3/illust/comment/add\|v3/illust/comment/delete" src-tauri/src/net/pixiv.rs` 为 0。
4. `pnpm build` 仍通过（前端未改）。
5. 报告说明：发布/删除评论请求现在带 `X-User-Id`。

## C. 说明
- 若补 header 后仍 404，则需要抓一次实际响应体（Pixiv 可能返回具体错误信息），届时再排查；
- 不影响列表读取。
