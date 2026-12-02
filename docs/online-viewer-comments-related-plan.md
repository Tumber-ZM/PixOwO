# 在线查看器：数据条图标化 + 评论区二级视图 + 相关推荐 · 方案（待拍板）

> 三项需求同属在线查看器（OnlineViewer）。本文档给出 UI、数据流、后端改动与风险；确认后另出施工规格。

## 1. 现状

| 项 | 现状 |
| --- | --- |
| 收藏/浏览 | 两列大数字（`text-subheading`）+ 下方小字标签 |
| 评论 | 无入口；后端无评论 API 封装；`online_illust_detail` 不含评论数 |
| 相关推荐 | 无；后端无 `/v2/illust/related` 封装 |
| 底部操作条 | 收藏 / 下载 / 浏览器 三个图标按钮 |

## 2. UI 方案

### 2.1 收藏/浏览改为「图标 + 数字」一行
```
♡ 12,345      👁 67,890
```
- 位置：作者行 / 徽章行下方，单独一行；
- 图标 14px、`text-3` 色；数字 `text-label`（12px）+ `text` 色；数字与图标间距 4px，两组间距 16px；
- 去掉当前「Pixiv 数据」SectionCard 与大数字块，信息区更紧凑；
- 图标：收藏用 `Heart`（与 Pixiv 收藏语义一致），浏览用 `Eye`。

### 2.2 评论区：底部按钮 + 侧栏二级视图

**入口**：底部固定操作条左侧（`ml-auto` 之前）新增 `MessageSquare` 图标按钮，`label="评论"`。

**二级视图**：点击后侧栏内容区整体切换为「评论」面板，图片区不变（不遮挡看图）。
```
┌──────────────────────────────┐
│ ← 返回    评论                  │  ← 顶部：返回按钮 + 标题
├──────────────────────────────┤
│ ◉ 用户名            2024-01-01 │
│   评论正文第一行……              │
│   可能多行，保留换行             │
│   ♡ 3                          │  ← 点赞按钮 + 赞数（有则显示）
│ ─────────────────────────────│
│ ◉ 另一位用户        2024-01-02 │
│   评论正文……                   │
│   ♡                            │
│           [ 加载更多 ]          │
├──────────────────────────────┤
│ [写下你的评论…              ]  │  ← 底部固定输入区
│                       [发送]   │
└──────────────────────────────┘
```
- 列表项：24px 圆头像（懒加载、失败回退首字母）+ 用户名 + 日期（只显示 `YYYY-MM-DD`）+ 评论正文（`text-body`，`whitespace-pre-wrap`，纯文本）；
- **点赞**：每条评论下方 `Heart` 图标按钮（14px）；已赞填充 + `accent-text`；有赞数则显示数字；点击调用点赞接口，乐观更新，失败回滚并提示；
- **发布**：评论面板底部固定输入区（`textarea` 2 行自适应、最多 500 字、剩余字数提示）+「发送」按钮；发送中禁用、成功后清空输入并把新评论插入列表顶部（不等重新拉取）；失败保留草稿并提示；
- 分页：首次 20 条；有 `next` 时显示「加载更多」按钮，追加而非替换；
- 状态：加载中骨架 3 条 / 空态「还没有评论」/ 错误提示 + 重试按钮；
- 返回：回到详情视图，**不重置**当前作品、页码、收藏状态；
- 切换作品（上一件/下一件/相关推荐）时自动退回详情视图并清空评论列表；
- 本期不做**回复**（楼中楼）与评论删除，只做发布 + 点赞 + 平铺展示。

### 2.3 相关推荐区域
- 位置：详情视图底部，「描述」之后新增「相关作品」分区；
- 布局：2 列缩略图卡片（`aspect-square` 裁切，圆角 6px），标题单行截断；一次取 **12 个**，超出在侧栏内滚动；
- 点击卡片：`openOnlineViewer(item)` 直接切换当前查看作品（查看器不关闭、不跳页）；
- 加载态：6 个方形骨架块；空结果：整个分区不显示；
- 数据按 `illust_id` 缓存（后端 URL 缓存已有），重复切换回来不重复请求。

## 3. 后端改动

### 3.1 评论
**新增结构**（`src-tauri/src/net/pixiv.rs`）：
```rust
#[derive(Debug, Clone, Serialize)]
pub struct OnlineComment {
    pub id: i64,
    pub user_id: i64,
    pub user_name: String,
    pub user_avatar: Option<String>,
    pub comment: String,
    pub date: Option<String>,
    /// 服务端返回的已赞状态（无此字段时前端按本地乐观状态处理）
    pub is_liked: bool,
    /// 赞数（服务端不返回时为 None，前端不显示数字）
    pub like_count: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OnlineCommentPage {
    pub items: Vec<OnlineComment>,
    pub next: Option<String>,
}
```
**新增方法**：
```rust
pub async fn illust_comments(&self, illust_id: i64, offset: Option<i64>) -> AppResult<OnlineCommentPage>
```
- URL：`/v1/illust/comments?illust_id={id}&offset={offset}&limit=20`
- 用 `api_get_online`（带 OAuth / Referer / 缓存）
- 解析：`comments[]` → `id` / `comment` / `date` / `user{id,name,profile.image_urls.px_50x50}`；`is_liked` 取 `is_liked`（缺省 false）；`like_count` 取 `like_count`/`likes`（缺省 None）
- `next` 取 `next_url`
- 评论可能为贴图（`comment` 为空、`stamp` 非空）：`comment` 为空时文本置为「[贴图]」占位

**新增发布/点赞方法**（POST，参照 `set_bookmark` 的鉴权/重试/风控写法）：
```rust
pub async fn add_comment(&self, illust_id: i64, comment: &str) -> AppResult<()>
```
- `POST /v1/illust/comment/add`，form：`illust_id`、`comment`
- 成功后由前端重新拉第一页（或把返回的评论对象插入本地列表）

```rust
pub async fn set_comment_like(&self, comment_id: i64, liked: bool) -> AppResult<()>
```
- `POST /v1/illust/comment/like`，form：`comment_id`、`action = "add" | "remove"`

> 端点说明：以上为 Pixiv App API 逆向接口（与现有 `set_bookmark` 同类）。若实测 404，备选为 `/v2/illust/comment/add` 与 `/v2/illust/comment/like`；施工时以实际返回为准，只改常量不改结构。

**新增命令**（`src-tauri/src/commands/online.rs`）：
```rust
pub async fn online_illust_comments(state, illust_id, offset: Option<i64>) -> AppResult<OnlineCommentPage>
pub async fn online_add_comment(state, illust_id: i64, comment: String) -> AppResult<()>
pub async fn online_comment_like(state, comment_id: i64, liked: bool) -> AppResult<()>
```

### 3.2 相关推荐
**新增方法**（复用 `parse_online_page`）：
```rust
pub async fn illust_related(&self, illust_id: i64, next: Option<&str>) -> AppResult<OnlinePage>
```
- URL：`/v2/illust/related?illust_id={id}&filter=for_android`
- 返回 `illusts[]` + `next_url`，结构同在线列表，直接复用 `parse_online_page`

**新增命令**：
```rust
pub async fn online_illust_related(
    state: tauri::State<'_, OnlineClient>,
    illust_id: i64,
    cursor: Option<String>,
) -> AppResult<OnlinePage>
```

### 3.3 前端类型与 IPC
- `src/types/ipc.ts`：`OnlineComment`、`OnlineCommentPage`；
- `src/lib/ipc.ts`：`onlineIllustComments`、`onlineAddComment`、`onlineCommentLike`、`onlineIllustRelated`。

## 4. 前端结构

```
src/components/online/
  OnlineViewer.tsx          # 增加 panel: "detail" | "comments" 本地状态、底部评论按钮
  OnlineComments.tsx        # 新：评论二级视图（列表 + 加载更多 + 空/错态）
  OnlineRelated.tsx         # 新：相关作品 2 列网格（点击切换作品）
```

状态全部放 `OnlineViewer` 本地，不改全局 store（除现有 `openOnlineViewer`）。
- `panel` 切换时保留 `detail` 数据，不重新请求详情；
- 评论列表 state 在 `OnlineComments` 内部（按 `illustId` 重新挂载即可清空）；
- 相关推荐在 `OnlineRelated` 内部按 `item.illust_id` 请求。

## 5. 风险与注意

1. **评论接口鉴权**：App API 的 `/v1/illust/comments` 通常只需 Bearer token；若实测 403，需要补 `X-User-Id` header（方案预留，不影响 UI）。
2. **评论内容安全**：纯文本渲染（`white-space: pre-wrap`），不使用 HTML，避免注入；超长评论不折叠（评论一般较短），如需要可加 6 行截断。
3. **相关推荐内容**：由 Pixiv 账号的 R18 设置决定，前端不做额外过滤（与在线列表一致）。
4. **性能**：相关推荐 12 张缩略图走现有图片缓存；评论 20 条/页，翻页增量加载。
5. **失败隔离**：评论或相关推荐加载失败不影响详情视图与看图。

## 6. 拍板项

| # | 决策点 | 推荐 |
| --- | --- | --- |
| A | 收藏/浏览改为「图标 + 数字」一行，移除大数字块 | 采纳 |
| B | 评论区用侧栏二级视图（非弹窗、非跳页），保留图片区 | 采纳 |
| C | 评论入口放底部操作条左侧（收藏左边） | 采纳 |
| D | 相关推荐放描述下方，2 列 12 个，点击切换当前作品 | 采纳 |
| E | 评论支持发布（底部固定输入框 + 发送）与点赞（每条评论下方） | 采纳 |
| F | 是否显示评论赞数：接口返回才显示，不返回只显示已赞状态 | 采纳 |
| G | 评论为空贴图显示「[贴图]」占位 | 采纳 |
| H | 本期不做回复（楼中楼）与删除评论 | 采纳 |

## 7. 非目标
- 不做评论回复（楼中楼）与评论删除；
- 不做相关推荐的筛选或排序；
- 不改本地查看器；
- 不改在线列表/搜索。
