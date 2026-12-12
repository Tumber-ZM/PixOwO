use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::Ordering;

use rusqlite::Connection;
use tauri::{AppHandle, State};

use super::download;
use super::task::{TaskKind, TaskRegistry, TaskSlot, TaskUpdate};
use crate::db;
use crate::error::{AppError, AppResult};
use crate::net::pixiv::{BookmarkIllust, PixivClient};
use crate::platform::paths;

const MAX_PAGES: usize = 100;

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct SubResult {
    pub pixiv_user_id: i64,
    pub name: String,
    /// 收藏列表里发现、库里还没有的作品数
    pub new_found: usize,
    /// 库里已有、但缺页需要补的作品数
    pub repaired: usize,
    pub downloaded: usize,
    pub failed: usize,
    pub pages_scanned: usize,
    /// 快速模式下「整页都已入库」提前停止
    pub caught_up: bool,
    /// 用户点取消后提前结束（前端据此显示「已取消」而不是「检查完成」）
    pub cancelled: bool,
    pub error: Option<String>,
}

fn open_library() -> AppResult<db::LibraryConnection> {
    let path = paths::db_path()?;
    let data_dir = paths::data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    if !path.is_file() {
        db::init(&path)?;
        return db::open(&path);
    }
    db::open(&path)
}

fn known_pixiv_ids(conn: &Connection) -> AppResult<HashSet<i64>> {
    let mut stmt = conn.prepare("SELECT pixiv_id FROM artworks WHERE pixiv_id > 0")?;
    let rows = stmt.query_map([], |row| row.get::<_, i64>(0))?;
    let mut known = HashSet::new();
    for row in rows {
        known.insert(row?);
    }
    Ok(known)
}

/// 订阅会拿到最新的远端总页数。只统计从第 0 页起连续入库的页数，避免漏掉中间的缺页。
fn local_page_counts(conn: &Connection) -> AppResult<HashMap<i64, i64>> {
    let mut stmt = conn.prepare(
        "SELECT a.pixiv_id, i.page
           FROM artworks a
           LEFT JOIN images i ON i.artwork_id = a.id
          WHERE a.pixiv_id > 0
          ORDER BY a.id, i.page",
    )?;
    let mut rows = stmt.query([])?;
    let mut counts = HashMap::new();
    while let Some(row) = rows.next()? {
        let next = counts.entry(row.get(0)?).or_insert(0);
        if row.get::<_, Option<i64>>(1)? == Some(*next) {
            *next += 1;
        }
    }
    Ok(counts)
}

/// 订阅检查的进度一律经任务槽推送：带上任务 id，前端按 id 独立显示。
fn emit(
    task: &TaskSlot<'_>,
    current: usize,
    total: usize,
    imported: usize,
    backlog: usize,
    message: &str,
) {
    task.report(
        TaskUpdate::default()
            .current(current)
            .total(total)
            .imported(imported)
            .backlog(backlog)
            .message(message),
    );
}

/// 订阅检查结果的收尾：取消、认证失败、正常完成分别落不同终态。
fn finish_subs(task: &TaskSlot<'_>, outcome: &AppResult<Vec<SubResult>>) {
    match outcome {
        Err(error) => task.fail(error.message.clone()),
        Ok(results) => {
            let new_found: usize = results.iter().map(|row| row.new_found).sum();
            let downloaded: usize = results.iter().map(|row| row.downloaded).sum();
            let failed: usize = results.iter().map(|row| row.failed).sum();
            let summary = format!("新增 {new_found} · 下载 {downloaded} · 失败 {failed}");
            // 取消可能发生在最后一件之后（循环没来得及再判一次），两处来源都看
            let cancelled = task.is_cancelled()
                || results.last().map(|row| row.cancelled).unwrap_or(false);
            if cancelled {
                task.cancelled(format!("订阅检查已取消：{summary}"));
            } else {
                task.succeed(format!("订阅检查完成：{summary}"));
            }
        }
    }
}

/// 检查单个收藏订阅（`full` = 翻遍全部收藏页）。
#[tauri::command]
pub async fn check_bookmark_sub(
    app: AppHandle,
    state: State<'_, TaskRegistry>,
    pixiv_user_id: i64,
    full: Option<bool>,
) -> AppResult<SubResult> {
    let Some(task) = state.begin_with_app(TaskKind::Subs, "准备检查订阅…", &app) else {
        return Err(AppError::invalid("已有任务在运行"));
    };
    let outcome = run_checks(&task, vec![pixiv_user_id], full.unwrap_or(false)).await;
    finish_subs(&task, &outcome);
    let mut results = outcome?;
    results
        .pop()
        .ok_or_else(|| AppError::internal("检查没有返回结果"))
}

/// 「订阅更新」：检查所有 `auto_download = 1` 的订阅。
#[tauri::command]
pub async fn check_all_bookmark_subs(
    app: AppHandle,
    state: State<'_, TaskRegistry>,
    full: Option<bool>,
) -> AppResult<Vec<SubResult>> {
    let ids: Vec<i64> = {
        let conn = open_library()?;
        let mut stmt = conn.prepare(
            "SELECT pixiv_user_id FROM bookmark_subs WHERE auto_download = 1 \
             ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, i64>(0))?;
        rows.filter_map(Result::ok).collect()
    };

    if ids.is_empty() {
        return Err(AppError::invalid(
            "还没有启用中的收藏订阅，先在「收藏订阅」里添加并开启自动下载",
        ));
    }

    let Some(task) = state.begin_with_app(TaskKind::Subs, "准备检查订阅…", &app) else {
        return Err(AppError::invalid("已有任务在运行"));
    };
    let outcome = run_checks(&task, ids, full.unwrap_or(false)).await;
    finish_subs(&task, &outcome);
    outcome
}

async fn run_checks(
    task: &TaskSlot<'_>,
    user_ids: Vec<i64>,
    full: bool,
) -> AppResult<Vec<SubResult>> {
    let cancel = task.cancel();
    let client = PixivClient::from_settings()?;
    let source_root = crate::commands::settings::image_source_dir()?
        .map(std::path::PathBuf::from)
        .ok_or_else(|| AppError::invalid("还没有设置图片目录（设置 → 基础）"))?;
    let data_dir = paths::data_dir()?;

    let mut conn = open_library()?;
    let mut known = known_pixiv_ids(&conn)?;
    let local_pages = local_page_counts(&conn)?;
    let total = user_ids.len();
    let mut results = Vec::with_capacity(total);
    let mut cancelled = false;

    for (index, user_id) in user_ids.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let mut result = SubResult {
            pixiv_user_id: *user_id,
            ..Default::default()
        };
        let (name, restrict) = conn
            .query_row(
                "SELECT COALESCE(name, ''), COALESCE(restrict, 'public')
                   FROM bookmark_subs WHERE pixiv_user_id = ?1",
                [user_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .unwrap_or_else(|_| (String::new(), "public".to_string()));
        result.name = name;

        // 订阅名缺失（老数据 / 订阅时离线）时顺手补一次，检查结果里也能显示真名
        if result.name.trim().is_empty() {
            if let Ok(Some(name)) = client.user_name(*user_id).await {
                let _ = conn.execute(
                    "UPDATE bookmark_subs SET name = ?1 WHERE pixiv_user_id = ?2",
                    rusqlite::params![name, user_id],
                );
                result.name = name;
            }
        }

        emit(
            task,
            index,
            total,
            0,
            0,
            &format!("检查订阅 {}/{}", index + 1, total),
        );

        let outcome = check_one(
            &client,
            &mut conn,
            &mut known,
            &local_pages,
            &data_dir,
            &source_root,
            user_id,
            full,
            &restrict,
            task,
            &mut result,
        )
        .await;

        let auth_failed = matches!(&outcome, Err(error) if error.code == "AUTH");
        if let Err(error) = outcome {
            result.error = Some(error.message);
        }

        let summary = format!(
            "新增 {} · 下载 {} · 失败 {}",
            result.new_found, result.downloaded, result.failed
        );
        let _ = conn.execute(
            "UPDATE bookmark_subs SET last_checked = datetime('now'), last_result = ?1 \
             WHERE pixiv_user_id = ?2",
            rusqlite::params![summary, user_id],
        );

        results.push(result);
        if auth_failed {
            break;
        }
    }

    // 取消发生在「上一个用户检查完、下一个还没开始」时，最后一个结果也要标出来
    if cancelled {
        if let Some(last) = results.last_mut() {
            last.cancelled = true;
        }
    }
    // check_one 内部发现取消时也会标 result；最终提示统一看这两个来源
    let cancelled = cancelled || results.last().map(|row| row.cancelled).unwrap_or(false);

    emit(
        task,
        total,
        total,
        0,
        0,
        if cancelled {
            "订阅检查已取消"
        } else {
            "订阅检查完成"
        },
    );
    Ok(results)
}

#[allow(clippy::too_many_arguments)]
async fn check_one(
    client: &PixivClient,
    conn: &mut Connection,
    known: &mut HashSet<i64>,
    local_pages: &HashMap<i64, i64>,
    data_dir: &Path,
    source_root: &Path,
    user_id: &i64,
    full: bool,
    restrict: &str,
    task: &TaskSlot<'_>,
    result: &mut SubResult,
) -> AppResult<()> {
    let cancel = task.cancel();
    // 1. 翻收藏列表，收集库里没有的。
    //    自己的订阅（private）先翻私密、再翻公开：两份收藏都要覆盖。
    let restricts: &[&str] = if restrict == "private" {
        &["private", "public"]
    } else {
        &["public"]
    };
    let mut collected: Vec<BookmarkIllust> = Vec::new();
    let mut pages = 0usize;
    // 每一份列表都没有因为「整页齐全」提前退出，才算真正追平
    let mut caught_up = true;

    for kind in restricts {
        let mut next_url: Option<String> = None;
        let mut layer_pages = 0usize;
        let mut layer_caught_up = false;

        while layer_pages < MAX_PAGES {
            if cancel.load(Ordering::Relaxed) {
                result.cancelled = true;
                break;
            }
            let (illusts, next) = client
                .user_bookmarks(*user_id, *kind, next_url.as_deref())
                .await?;
            layer_pages += 1;
            pages += 1;
            if illusts.is_empty() {
                break;
            }

            let mut page_all_complete = true;
            for item in &illusts {
                // 本地页数和远端 page_count 对得上才算齐全；缺页的已知作品也要重新入队
                let complete = local_pages
                    .get(&item.pixiv_id)
                    .map(|pages| *pages >= item.page_count)
                    .unwrap_or(false);
                if complete {
                    continue;
                }
                page_all_complete = false;
                known.insert(item.pixiv_id);
                collected.push(item.clone());
            }

            let label = if *kind == "private" { "私密" } else { "公开" };
            emit(
                task,
                pages,
                0,
                result.downloaded,
                0,
                &format!(
                    "收藏订阅「{}」：{}收藏第 {} 页，已发现 {} 件待处理",
                    result.name,
                    label,
                    pages,
                    collected.len()
                ),
            );

            let Some(next) = next else {
                break;
            };
            // 快速模式：整页都已齐全 → 这一份列表已追平
            // （收藏按时间倒序，新收藏在最前）
            if !full && page_all_complete {
                layer_caught_up = true;
                break;
            }
            next_url = Some(next);
        }

        if result.cancelled {
            break;
        }
        if !layer_caught_up {
            caught_up = false;
        }
    }
    result.caught_up = caught_up && pages > 0;

    result.pages_scanned = pages;
    // 已知但缺页的作品算「补缺」，不算新增
    result.repaired = collected
        .iter()
        .filter(|item| local_pages.contains_key(&item.pixiv_id))
        .count();
    result.new_found = collected.len() - result.repaired;
    collected.sort_by_key(|item| item.pixiv_id); // 旧 → 新

    // 2. 入队：本次发现的与上次失败的都在队列里，一起消费
    for item in &collected {
        download::enqueue(conn, item.pixiv_id)?;
    }

    // 3. 循环消费队列：每批 QUEUE_CHUNK 件。分批只决定进度刷新粒度，不是
    //    下载量上限——一批处理完会接着取下一批，直到取不到可处理项。
    let plan_total = download::queue_len(conn)?;
    let mut handled = 0usize;

    loop {
        if cancel.load(Ordering::Relaxed) {
            result.cancelled = true;
            break;
        }

        // 队列里可能只剩还没到重试时间的失败项，此时取到空批就收工；
        // 不能拿 queue_len 当循环条件，否则会原地空转。
        let queued = download::pending_queue(conn, download::QUEUE_CHUNK)?;
        if queued.is_empty() {
            break;
        }

        let queued_total = queued.len();
        let backlog = download::queue_len(conn)?;
        // 进度条按「本轮队列总量」走，current 只增不减；plan_total 可能包含
        // 未到重试时间的失败项，差额由收尾的完成事件补满。
        let total = plan_total.max(handled + queued_total);
        emit(
            task,
            handled,
            total,
            result.downloaded,
            backlog,
            &format!(
                "收藏订阅「{}」：本批 {} 件，队列剩余 {} 件",
                result.name, queued_total, backlog
            ),
        );

        let mut stop = false;
        for (idx, pixiv_id) in queued.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                result.cancelled = true;
                stop = true;
                break;
            }

            // 待下载数必须每件实时取：批头那次取值只说明进批时的存量，
            // 用它当整批的 backlog 会让浮窗上的「待下载」一直不动。
            let backlog = download::queue_len(conn)?;
            emit(
                task,
                handled + 1,
                total,
                result.downloaded,
                backlog,
                &format!(
                    "收藏订阅「{}」：本批 {}/{}（PID {}），累计入库 {}",
                    result.name,
                    idx + 1,
                    queued_total,
                    pixiv_id,
                    result.downloaded
                ),
            );

            match client.illust_detail(*pixiv_id).await {
                Ok(data) => {
                    // 头像要在入库前判断：apply_illust 会把 profile_image 更新成新地址
                    let stored_avatar: Option<String> = conn
                        .query_row(
                            "SELECT profile_image FROM authors WHERE pixiv_user_id = ?1",
                            [data.author_id],
                            |row| row.get(0),
                        )
                        .ok()
                        .flatten();
                    let _ = download::ensure_avatar(
                        client,
                        data_dir,
                        data.author_id,
                        data.author_avatar.as_deref(),
                        stored_avatar.as_deref(),
                    )
                    .await;
                    match download::fetch_and_import(
                        client,
                        conn,
                        data_dir,
                        source_root,
                        &data,
                        &cancel,
                    )
                    .await
                    {
                        Ok(imported) => {
                            download::complete_queue_item(conn, *pixiv_id)?;
                            // 非公开 / 已删除作品返回 0（已标记隐藏），不算下载成功
                            if imported > 0 {
                                result.downloaded += 1;
                            }
                        }
                        Err(error) if error.code == "CANCELLED" => {
                            // 用户取消：队列项保持 pending，已下的页留在磁盘，下次接着补，
                            // 也不要记成失败把退避时间推后。
                            result.cancelled = true;
                            stop = true;
                            break;
                        }
                        Err(error) => {
                            download::fail_queue_item(conn, *pixiv_id, &error.message)?;
                            result.failed += 1;
                            eprintln!("下载作品 {pixiv_id} 失败：{}", error.message);
                        }
                    }
                }
                Err(error) if error.code == "AUTH" => return Err(error),
                Err(error) if error.code == "NOT_FOUND" => {
                    // Pixiv 上已删除：移出队列，不再重试
                    download::complete_queue_item(conn, *pixiv_id)?;
                    result.failed += 1;
                }
                Err(error) => {
                    download::fail_queue_item(conn, *pixiv_id, &error.message)?;
                    result.failed += 1;
                }
            }

            handled += 1;
        }

        if stop {
            break;
        }
    }

    Ok(())
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct RepairReport {
    pub checked: usize,
    pub repaired: usize,
    pub failed: usize,
}

/// 校验本地作品：找出「图片数 < page_count」的作品，和远端详情核对后补齐缺页。
///
/// 已经齐全的作品不会下载；缺页但文件已在磁盘上的，只补图片记录、不重新下图。
/// 并发沿用设置里的 `image_concurrency`（由 `PixivClient` 的信号量统一限流）。
#[tauri::command]
pub async fn repair_incomplete_images(
    app: AppHandle,
    state: State<'_, TaskRegistry>,
) -> AppResult<RepairReport> {
    let Some(task) = state.begin_with_app(TaskKind::Repair, "准备校验图片…", &app) else {
        return Err(AppError::invalid("已有任务在运行"));
    };
    let outcome = repair_inner(&task).await;
    match &outcome {
        Err(error) => task.fail(error.message.clone()),
        Ok(report) => {
            let summary = format!(
                "检查 {} · 补齐 {} · 失败 {}",
                report.checked, report.repaired, report.failed
            );
            if task.is_cancelled() {
                task.cancelled(format!("校验已取消：{summary}"));
            } else {
                task.succeed(format!("校验完成：{summary}"));
            }
        }
    }
    outcome
}

/// 重复页和越界页不能抵消缺页，例如五页作品的第 0、1、2、3、5 页仍缺第 4 页。
pub(super) fn repair_targets(conn: &Connection) -> AppResult<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT a.pixiv_id
           FROM artworks a
          WHERE a.pixiv_id > 0
            AND COALESCE(a.pixiv_status, 'active') <> 'deleted'
            AND (SELECT COUNT(DISTINCT i.page) FROM images i
                  WHERE i.artwork_id = a.id AND i.page >= 0
                    AND i.page < MAX(1, COALESCE(a.page_count, 1))) < MAX(1, COALESCE(a.page_count, 1))
          ORDER BY a.id",
    )?;
    let rows = stmt.query_map([], |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

async fn repair_inner(task: &TaskSlot<'_>) -> AppResult<RepairReport> {
    let cancel = task.cancel();
    let client = PixivClient::from_settings()?;
    let source_root = crate::commands::settings::image_source_dir()?
        .map(std::path::PathBuf::from)
        .ok_or_else(|| AppError::invalid("还没有设置图片目录（设置 → 基础）"))?;
    let data_dir = paths::data_dir()?;
    let mut conn = open_library()?;

    let targets = repair_targets(&conn)?;

    let total = targets.len();
    let mut report = RepairReport {
        checked: total,
        ..Default::default()
    };

    for (index, pixiv_id) in targets.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        task.report(
            TaskUpdate::default()
                .current(index + 1)
                .total(total)
                .imported(report.repaired)
                .message(format!("校验作品 {}/{}（PID {}）", index + 1, total, pixiv_id)),
        );

        let data = match client.illust_detail(*pixiv_id).await {
            Ok(data) => data,
            Err(error) => {
                report.failed += 1;
                eprintln!("校验作品 {pixiv_id} 失败：{}", error.message);
                continue;
            }
        };

        match download::fetch_and_import(&client, &mut conn, &data_dir, &source_root, &data, &cancel)
        .await
    {
            // 非公开 / 已删除作品返回 0（已标记隐藏），不算补齐
            Ok(0) => {}
            Ok(_) => report.repaired += 1,
            Err(error) if error.code == "CANCELLED" => break,
            Err(error) => {
                report.failed += 1;
                eprintln!("补页 {pixiv_id} 失败：{}", error.message);
            }
        }
    }

    Ok(report)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incomplete_pages_do_not_count_duplicates_or_skip_gaps() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(crate::db::schema::SCHEMA_SQL).unwrap();
        conn.execute_batch(
            "INSERT INTO artworks (id, pixiv_id, page_count) VALUES (1, 101, 3), (2, 102, 1);
             INSERT INTO images (artwork_id, page, path) VALUES
                (1, 2, 'two'), (1, 0, 'zero'), (1, 0, 'copy'), (1, 3, 'extra');",
        )
        .unwrap();
        let counts = local_page_counts(&conn).unwrap();
        assert_eq!(counts[&101], 1);
        assert_eq!(counts[&102], 0);
        assert_eq!(repair_targets(&conn).unwrap(), [101, 102]);
        conn.execute("INSERT INTO images (artwork_id, page, path) VALUES (1, 1, 'one')", []).unwrap();
        assert_eq!(local_page_counts(&conn).unwrap()[&101], 4);
        assert_eq!(repair_targets(&conn).unwrap(), [102]);
    }
}
