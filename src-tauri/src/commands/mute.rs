//! 本机设备共用的标签和画师屏蔽规则。只影响在线列表。
use crate::preferences::open;
use rusqlite::{Connection, params};
use serde::Serialize;

#[cfg(test)]
use crate::db;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize)]
pub struct MutedUser {
    pub user_id: i64,
    pub name: Option<String>,
}

/// 当前全部屏蔽规则。前端拿它做在线列表的前端过滤（不影响翻页语义）。
#[derive(Debug, Clone, Default, Serialize)]
pub struct MuteRules {
    pub tags: Vec<String>,
    pub users: Vec<MutedUser>,
}

pub fn rules_of(conn: &Connection) -> AppResult<MuteRules> {
    let mut tag_stmt = conn.prepare("SELECT name FROM muted_tags ORDER BY name COLLATE NOCASE")?;
    let tags = tag_stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;

    let mut user_stmt =
        conn.prepare("SELECT pixiv_user_id, name FROM muted_users ORDER BY pixiv_user_id")?;
    let users = user_stmt
        .query_map([], |row| {
            Ok(MutedUser {
                user_id: row.get(0)?,
                name: row.get(1)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(MuteRules { tags, users })
}

#[tauri::command]
pub fn mute_list() -> AppResult<MuteRules> {
    let conn = open()?;
    rules_of(&conn)
}

#[tauri::command]
pub fn mute_add_tag(name: String) -> AppResult<MuteRules> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::invalid("标签不能为空"));
    }
    let conn = open()?;
    conn.execute(
        "INSERT OR IGNORE INTO muted_tags(name) VALUES (?1)",
        params![name],
    )?;
    rules_of(&conn)
}

#[tauri::command]
pub fn mute_remove_tag(name: String) -> AppResult<MuteRules> {
    let conn = open()?;
    conn.execute(
        "DELETE FROM muted_tags WHERE name = ?1",
        params![name.trim()],
    )?;
    rules_of(&conn)
}

#[tauri::command]
pub fn mute_add_user(user_id: i64, name: Option<String>) -> AppResult<MuteRules> {
    if user_id <= 0 {
        return Err(AppError::invalid("用户 ID 不合法"));
    }
    let conn = open()?;
    conn.execute(
        "INSERT INTO muted_users(pixiv_user_id, name) VALUES (?1, ?2) \
         ON CONFLICT(pixiv_user_id) DO UPDATE SET name = excluded.name",
        params![user_id, name],
    )?;
    rules_of(&conn)
}

#[tauri::command]
pub fn mute_remove_user(user_id: i64) -> AppResult<MuteRules> {
    let conn = open()?;
    conn.execute(
        "DELETE FROM muted_users WHERE pixiv_user_id = ?1",
        params![user_id],
    )?;
    rules_of(&conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(db::schema::SCHEMA_SQL).unwrap();
        conn
    }

    #[test]
    fn add_and_remove_rules() {
        let conn = memory_db();
        conn.execute("INSERT INTO muted_tags(name) VALUES ('R-18')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO muted_users(pixiv_user_id, name) VALUES (42, 'someone')",
            [],
        )
        .unwrap();

        let rules = rules_of(&conn).unwrap();
        assert_eq!(rules.tags, vec!["R-18"]);
        assert_eq!(rules.users.len(), 1);
        assert_eq!(rules.users[0].user_id, 42);
        assert_eq!(rules.users[0].name.as_deref(), Some("someone"));
    }

    #[test]
    fn duplicate_tag_is_ignored() {
        let conn = memory_db();
        for _ in 0..2 {
            let _ = conn.execute("INSERT OR IGNORE INTO muted_tags(name) VALUES ('ai')", []);
        }
        assert_eq!(rules_of(&conn).unwrap().tags, vec!["ai"]);
    }
}
