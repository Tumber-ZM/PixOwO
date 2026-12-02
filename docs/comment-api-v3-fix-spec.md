# 评论接口迁移到 v3 · 修复规格

> 根因（已查证 upbit/pixivpy issue #349）：Pixiv 2024 年 4 月起把作品评论接口从
> `/v1/illust/comments` 迁到 **`/v3/illust/comments`**，v1/v2 均返回 404。
> v3 响应格式：`comments[] / next_url / comment_access_control`，
> 评论 user 头像在 `user.profile_image_urls.medium`（v1 是 `px_50x50`）。

## A. `src-tauri/src/net/pixiv.rs`

### A1. `illust_comments` 改为 v3 优先
```rust
pub async fn illust_comments(
    &self,
    illust_id: i64,
    offset: Option<i64>,
) -> AppResult<OnlineCommentPage> {
    let offset = offset.unwrap_or(0).max(0);
    // v3 是当前 Pixiv App 使用的版本；v1 仅作为旧环境兜底
    let v3 = format!(
        "{API_BASE}/v3/illust/comments?illust_id={illust_id}&offset={offset}&limit=20"
    );
    match self.api_get_online(&v3).await {
        Ok(value) => Ok(parse_comment_page(&value)),
        Err(error) if error.code == "NOT_FOUND" => {
            let v1 = format!(
                "{API_BASE}/v1/illust/comments?illust_id={illust_id}&offset={offset}&limit=20"
            );
            match self.api_get_online(&v1).await {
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

### A2. `parse_comment` 头像路径兼容 v3
把 `user_avatar` 的解析改为依次尝试：
```rust
user_avatar: user
    .and_then(|u| {
        u.pointer("/profile_image_urls/medium")      // v3
            .or_else(|| u.pointer("/profile_image_urls/px_50x50"))
            .or_else(|| u.pointer("/profile/image_urls/px_50x50"))
    })
    .and_then(Value::as_str)
    .map(str::to_string),
```

### A3. 发布 / 点赞加 v3 回退
`add_comment`：
- 先请求 `/v1/illust/comment/add`；若返回 `NOT_FOUND`（HTTP 404），改用 `/v3/illust/comment/add` 重发同一 form；仍失败才报错。
- 实现方式：抽一个内部辅助函数，或在现有 POST 循环外做一层「URL 候选」循环。要求：
  - 保留现有 401 换票 / 403 / 429 / 错误解析逻辑不变；
  - 两个候选 URL 顺序为 v1 → v3；
  - 只有 404 才换下一个候选，其它错误立即返回；
  - 成功后 `invalidate_comment_cache(illust_id)`。

`set_comment_like`：
- 候选 `/v1/illust/comment/like` → `/v3/illust/comment/like`（同样只对 404 回退）。
- 成功后无需清缓存（点赞状态在列表里由前端乐观维护）。

> 若 v3 发布/点赞端点实际不存在，行为等同现状（两次 404 后返回明确错误），不会更差。

### A4. 不改
- `OnlineComment` / `OnlineCommentPage` 结构与前端类型不变；
- 命令签名与注册不变；
- 相关推荐（`illust_related`）不动。

## B. 验收
1. `cd src-tauri && cargo check` 通过（无 warning）；
2. `illust_comments` 的 v3 URL 为 `/v3/illust/comments?illust_id=...&offset=...&limit=20`；
3. 头像候选路径含 `profile_image_urls/medium`；
4. 发布/点赞在 404 时会换 v3 端点重试一次，其它错误不重试；
5. 前端无需改动，`pnpm build` 仍通过。

## C. 说明
- 真实网络响应无法在沙箱验证；本修复基于 Pixiv 官方 App 的实际端点演进（issue 记录 + v3 响应样例）。
- 若 v3 仍 404，请把具体作品 ID 与错误发回，届时改为 Web Ajax 接口（`/ajax/illust/{id}/comments`）方案。
