# 评论表情（stamp）显示 · 施工规格

> Pixiv 评论的「表情/贴图」= `stamp` 对象。v3 响应示例：
> `"stamp": { "stamp_id": 304, "stamp_url": "https://s.pximg.net/common/images/stamp/generated-stamps/304_s.jpg?20180605" }`
> 无表情时为 `null`。`s.pximg.net` 已在 online_image 白名单内，无需改图片通道。

## A. 后端 `src-tauri/src/net/pixiv.rs`

### A1. `OnlineComment` 结构增加字段
```rust
pub struct OnlineComment {
    // ...现有字段
    /// 表情/贴图地址；纯文字评论为 None
    pub stamp_url: Option<String>,
}
```

### A2. `parse_comment` 解析
在构造 `OnlineComment` 时增加：
```rust
stamp_url: value
    .pointer("/stamp/stamp_url")
    .and_then(Value::as_str)
    .map(str::to_string),
```

### A3. `comment` 字段的占位规则调整
当前逻辑：`comment` 为空 → `"[贴图]"`。改为：
```rust
let stamp_url = value
    .pointer("/stamp/stamp_url")
    .and_then(Value::as_str)
    .map(str::to_string);
let raw_comment = value.get("comment").and_then(Value::as_str).unwrap_or("").to_string();
let comment = if raw_comment.trim().is_empty() && stamp_url.is_none() {
    // 既没有文字也没有表情：保留占位，避免空白行
    "[无可读内容]".to_string()
} else {
    raw_comment
};
```
注意：`stamp_url` 需在构造前算一次并复用（不要重复解析）。
最终 `OnlineComment { comment, stamp_url, ... }`。

## B. 前端

### B1. `src/types/ipc.ts` — `OnlineComment`
```ts
export interface OnlineComment {
  // ...现有
  /** 表情/贴图地址；纯文字评论为 null */
  stamp_url: string | null;
}
```

### B2. `src/components/online/OnlineComments.tsx` — 评论项渲染
新增局部组件（文件内）：
```tsx
/** 评论表情：24px，走现有在线图片缓存；加载失败回退为文字 */
function CommentStamp({ url }: { url: string }) {
  const image = useOnlineImage(url);
  if (image.error) {
    return <span className="text-micro" style={{ color: "var(--viewer-text-2)" }}>[表情]</span>;
  }
  return image.src ? (
    <img src={image.src} alt="表情" className="inline-block h-6 w-6 align-middle" />
  ) : (
    <span className="inline-block h-6 w-6 align-middle rounded bg-surface-2" />
  );
}
```
在评论项里（正文之后、点赞按钮之前）渲染：
```tsx
{comment.stamp_url && (
  <div className="mt-1">
    <CommentStamp url={comment.stamp_url} />
  </div>
)}
```
正文渲染条件改为：`comment.comment && <p ...>{comment.comment}</p>`（文字为空时不再渲染空段落，只显示表情）。

### B3. 不需要改
- `online_image` 白名单（已含 `s.pximg.net`）；
- 评论发布/点赞；
- 相关推荐；
- 本地查看器。

## C. 验收
1. `cd src-tauri && cargo check` 通过；`cargo test --lib` 通过；`pnpm build` 通过。
2. 后端单测补充：构造含 `stamp.stamp_url` 的 JSON，断言 `stamp_url == Some(url)`；构造纯文字评论，断言 `stamp_url == None` 且 `comment` 原文保留。
3. 前端评论项：有表情时显示 24px 图片；纯文字评论布局不变；表情加载失败显示「[表情]」占位；文字与表情同时存在时两者都显示。
4. 无颜色字面量；不改其它功能。

## D. 非目标
- 不做表情选择器（发布评论时插入表情）；
- 不显示表情名称/ID；
- 不改 stamp 图片缓存策略。
