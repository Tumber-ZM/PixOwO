# PixOwO 优化交接

2026-12-12 · 基于 v1.1.1（`1406620`）的工作区改动 · 原排期见 [优化路线图](OPTIMIZATION_ROADMAP.md)

## P0 收藏订阅

客户报告将私密收藏批量改为公开后，「检查」和「全量检查」均显示「新增 0 · 下载 0 · 失败 0 · 翻页 1」，文件夹和画廊均无新增。代码检查发现，旧版会把缺失或类型错误的 `illusts` 解析为空数组，空页即结束翻页。有效空页、响应异常和首页作品全已入库可能产生同样的统计。客户当时的 Pixiv 响应仍待核实。

- **响应与分页。** 收藏响应校验作品数组、作品 ID 和下一页游标，异常进入检查结果。有效空页带游标时继续翻页，重复游标或达到页数上限且还有后续页时报告检查未完整。公开和私密列表按作品 ID 去重，多条订阅共享本轮已入库的页数信息。 [收藏响应解析](src-tauri/src/net/pixiv.rs) · [订阅检查与分页](src-tauri/src/commands/subs.rs)
- **结果与入库反馈。** 单条结果显示目标 UID、检查范围、读取作品数、已齐全作品数、下载结果及停止原因。批量检查分别统计成功、异常和未检查条数。最近检查记录保留错误信息，认证中断会在任务进度和侧栏通知中显示。实际入库后触发本地画廊刷新。 [订阅页面](src/views/BookmarkSubs.tsx) · [侧栏任务入口](src/components/sidebar/Sidebar.tsx) · [IPC 结果类型](src/types/ipc.ts)
- **添加账号自动订阅。** 设置中网页登录添加账号后，使用登录结果里的 Pixiv UID 建立本人收藏订阅。手动保存 Token 也走同一套订阅写入逻辑，身份未知时先识别当前账号。已存在的同 UID 订阅会补齐本人订阅标记，保留原来的自动下载开关。保存后通知订阅页刷新。切换账号后，仅当前账号的本人订阅读取私密收藏，其他订阅仍检查公开收藏。 [网页登录](src-tauri/src/commands/web_login.rs) · [设置保存](src-tauri/src/commands/settings.rs) · [订阅写入](src-tauri/src/commands/browse.rs)

客户回归可用一件刚从私密改为公开且未入库的插画进行。记录 PixOwO 版本、登录 UID、目标订阅 UID 和作品 ID，对照官网、在线收藏与订阅检查的结果。反馈中的昵称也要确认是用于订阅页顶部筛选，还是用于「添加订阅」弹窗。当前添加弹窗按数字 UID 预览账号，预览成功只代表能继续添加订阅。

## 在线下载

- **按钮状态。** 查看器打开作品时按 Pixiv ID 查询本地资料库，已知页数齐全时显示「已下载」。入库或本地库变化后重查。提交下载前再查一次本地状态，从画廊移除作品后可以重新下载，即使历史里仍有完成记录。 [在线查看器](src/components/online/OnlineViewer.tsx) · [下载入口](src/lib/onlineDownload.ts) · [本地入库查询](src-tauri/src/commands/online.rs)
- **下载历史。** 记录保存在应用 WebView 的本地存储中，退出和切换在线账号后继续保留。重启时，退出前仍在执行的条目显示为「已中断」，可手动重试。「清空记录」保留进行中的任务，只移除列表历史，画廊和原图继续可用。 [状态持久化](src/stores/ui.ts) · [下载列表](src/views/online/Downloads.tsx)

队列取消、跨重启自动续跑和残片校验仍按路线图后续阶段推进。

## 右下角通知

普通提示、任务进度和版本更新提示已接入同一个右下角通知容器。新卡片加入底部，把仍可见的旧卡片向上顶。任务进度在原卡片更新，关闭或到期的卡片自动补位。列表超出可用高度时可滚动查看。 [通知容器](src/components/ui/NotificationStack.tsx) · [应用入口](src/App.tsx)

## 第 14 项 · 资料库只读检查

[检查工具](scripts/library_health.py) 需要 Python 3.11 或以上版本和 Pillow。先关闭应用，准备一份完整的静态数据库副本。可将 `thumbnails`、`raw` 和 `metadata` 一起复制到数据库旁。工具会跳过缺失的派生目录，并在报告中记录。请使用可信的副本，库中的绝对路径仍会指向原图，工具按数据库所在目录解析相对路径。

```powershell
python scripts/library_health.py "D:\PixOwO-copy\library.db" "D:\PixOwO-copy\health.jsonl"
```

工具以只读模式打开副本，发现非空 WAL 或回滚日志时停止。报告使用新文件，已有文件会保留。每条作品记录列出问题和建议，页码从 0 开始，缺页区间包含两端。未同步的 Pixiv 作品标为总页数待核实。解码检查覆盖 JPEG、PNG、GIF 和 WebP 首帧，有 SHA-256 记录时另行校验整个文件。派生目录中没有对应作品的文件仅列为待核对项。

按 Ctrl+C 可取消，已完成的记录仍可查看。末行 `checked` 是已检查作品数，`affected` 是有待核对项的作品数。`status` 为 `cancelled` 或缺少末行汇总时，检查尚未完成。报告包含本地路径，对外分享前请脱敏。

[画廊](src-tauri/src/commands/artworks.rs) 和作者、标签列表优先读取本地图片的 `local-数字.jpg` 封面，兼容旧版负数文件名。[重建缩略图](src-tauri/src/commands/download.rs) 失败时保留旧封面。勾选删除原图时，如果其他作品仍引用完全相同的 `images.path`，应用会保留原图。不同大小写、路径别名和链接仍需人工核对。

## 验证记录

- 2026-12-12 本轮 Rust 库测试通过 161 项，按配置跳过 8 项。[只读检查测试](scripts/test_library_health.py) 通过 5 项。临时副本覆盖缺页、损坏图片、目录不可用、共享路径与取消。扫描前后数据库和原图的 SHA-256 一致。真实旧库的异常数量和检查耗时待测。

- 前端生产构建、IPC 契约检查和任务状态、列表刷新、在线预览、画廊布局回归测试已通过。
- Rust IPC 契约测试已通过，`SubResult` 序列化夹具已重新生成。 [IPC 夹具](src/types/ipc.fixtures.json)
- 客户账号实测待补。公开收藏批量转换后，该账号的 Pixiv 响应与下载结果尚未复核。
- 桌面验收场景包括新账号自动出现且同 UID 只有一行、重启保留下载记录、清空后原图可打开、已下载作品移出库后能再次下载，以及连续触发三类通知时新通知始终从底部加入。

复跑命令

```text
npm run build
npm run check:ipc
npm run test:tasks
npm run test:refresh
npm run test:preview
npm run test:wall
node scripts/test-rust.mjs
python -B scripts/test_library_health.py -v
```
