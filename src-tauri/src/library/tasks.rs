//! Device-only task storage. Called by the offline upgrader, never on library discovery.
use crate::{
    error::{AppError, AppResult},
    platform::paths::DevicePaths,
};
use rusqlite::{
    params, params_from_iter, types::Value, Connection, OpenFlags, TransactionBehavior,
};
use uuid::Uuid;

const SCHEMA: &str = "
CREATE TABLE imports(library TEXT PRIMARY KEY NOT NULL, completed TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE owners(
 id INTEGER PRIMARY KEY, library TEXT NOT NULL, account TEXT NOT NULL, user_id INTEGER NOT NULL,
 CHECK((account='' AND user_id=0) OR (length(account)>0 AND user_id>0)),
 UNIQUE(library,account,user_id)
);
CREATE TABLE bookmark_subs(
 owner INTEGER NOT NULL REFERENCES owners(id), pixiv_user_id INTEGER NOT NULL, name TEXT,
 last_pid INTEGER, auto_download INTEGER, restrict TEXT, last_checked TEXT, last_result TEXT,
 created_at TEXT, PRIMARY KEY(owner,pixiv_user_id)
);
CREATE TABLE download_queue(
 owner INTEGER NOT NULL REFERENCES owners(id), id INTEGER NOT NULL, pixiv_id INTEGER NOT NULL,
 status TEXT NOT NULL, attempts INTEGER NOT NULL, next_retry_at TEXT, last_error TEXT,
 created_at TEXT, updated_at TEXT, PRIMARY KEY(owner,pixiv_id)
);
CREATE INDEX due ON download_queue(owner,status,next_retry_at);
CREATE TABLE sub_downloads(
 owner INTEGER NOT NULL REFERENCES owners(id), pixiv_id INTEGER NOT NULL, source_id INTEGER,
 source TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL,
 updated TEXT NOT NULL, PRIMARY KEY(owner,pixiv_id)
);
PRAGMA application_id=1347966035;
PRAGMA user_version=1;";

pub(crate) struct Tasks(Connection, DevicePaths);

// Local account IDs can be reused after deletion. Verify the signed-in Pixiv identity too.
pub(crate) struct Executor<'a> {
    pub account: &'a str,
    pub user_id: i64,
}

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", content = "id")]
pub(crate) enum LegacyTask {
    Subscription(i64),
    Download(i64),
}

#[derive(Debug, Default, PartialEq)]
pub(crate) struct Due {
    pub subscriptions: Vec<i64>,
    pub downloads: Vec<i64>,
}

fn owner(conn: &Connection, library: Uuid, account: &str, uid: i64) -> AppResult<i64> {
    let key = params![library.to_string(), account, uid];
    conn.execute(
        "INSERT INTO owners(library,account,user_id) VALUES(?1,?2,?3)
        ON CONFLICT(library,account,user_id) DO NOTHING",
        key,
    )?;
    Ok(conn.query_row(
        "SELECT id FROM owners WHERE library=?1 AND account=?2 AND user_id=?3",
        key,
        |r| r.get(0),
    )?)
}

// Only fixed table and column lists below are used to generate SQL. Preserve NULLs and timestamps.
fn copy_rows(
    source: &Connection,
    target: &Connection,
    id: i64,
    table: &str,
    columns: &str,
    select: &str,
) -> AppResult<()> {
    let mut read = source.prepare(&format!("SELECT {select} FROM main.{table}"))?;
    let n = read.column_count();
    let placeholders = vec!["?"; n + 1].join(",");
    let mut write = target.prepare(&format!(
        "INSERT INTO {table}(owner,{columns}) VALUES({placeholders})"
    ))?;
    let mut rows = read.query([])?;
    while let Some(row) = rows.next()? {
        let mut values = vec![Value::Integer(id)];
        for i in 0..n {
            values.push(row.get(i)?);
        }
        write.execute(params_from_iter(values))?;
    }
    Ok(())
}

impl Tasks {
    pub fn open(device: &DevicePaths) -> AppResult<Self> {
        let path = device.tasks();
        if super::probe::entry(&path)?.is_some_and(|m| !m.is_file()) {
            return Err(AppError::invalid("设备任务库路径无效"));
        }
        let mut db = Connection::open(path)?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let app: i64 = tx.query_row("PRAGMA application_id", [], |r| r.get(0))?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        match (app, version) {
            (0, 0)
                if !tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
                    r.get::<_, bool>(0)
                })? =>
            {
                tx.execute_batch(SCHEMA)?
            }
            (1347966035, 1) => (),
            _ => return Err(AppError::invalid("设备任务库格式或版本不受支持")),
        }
        tx.commit()?;
        Ok(Self(db, device.clone()))
    }

    // Only the device's own legacy database is eligible. Caller holds the migration lock.
    pub fn import_legacy(&mut self, library: Uuid) -> AppResult<bool> {
        let path = self.1.legacy_db();
        if !super::probe::entry(&path)?.is_some_and(|m| m.is_file()) {
            return Err(AppError::invalid("未找到本机旧图库"));
        }
        let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.execute_batch("PRAGMA trusted_schema=OFF;")?;
        let src = db.transaction()?;
        self.import_snapshot(library, &src)
    }

    pub(super) fn import_snapshot(&mut self, library: Uuid, src: &Connection) -> AppResult<bool> {
        if library.is_nil() {
            return Err(AppError::invalid("图库 ID 无效"));
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM imports WHERE library=?1)",
            [library.to_string()],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(false);
        }
        let unassigned = owner(&tx, library, "", 0)?;
        let mut stmt = src.prepare("SELECT name FROM pragma_table_info('bookmark_subs')")?;
        let cols = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let cursor = if cols.iter().any(|c| c == "last_pid") {
            "last_pid"
        } else {
            "last_bid"
        };
        let visibility = if cols.iter().any(|c| c == "restrict") {
            "restrict"
        } else {
            "'public'"
        };
        copy_rows(
            &src, &tx, unassigned, "bookmark_subs",
            "pixiv_user_id,name,last_pid,auto_download,restrict,last_checked,last_result,created_at",
            &format!("pixiv_user_id,name,{cursor},auto_download,{visibility},last_checked,last_result,created_at"))?;
        let queue = "id,pixiv_id,status,attempts,next_retry_at,last_error,created_at,updated_at";
        copy_rows(&src, &tx, unassigned, "download_queue", queue, queue)?;
        if src.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sub_downloads')",
            [], |r|r.get::<_,bool>(0),
        )? {
            let history="pixiv_id,source_id,source,title,status,message,updated";
            copy_rows(&src,&tx,unassigned,"sub_downloads",history,history)?;
        }
        tx.execute(
            "INSERT INTO imports(library) VALUES(?1)",
            [library.to_string()],
        )?;
        tx.commit()?;
        Ok(true)
    }

    // Verify paused rows against the frozen source even on an idempotent retry.
    pub(super) fn verify_import(&self, src: &Connection, id: Uuid) -> AppResult<()> {
        let tx = self.0.unchecked_transaction()?;
        let owner: i64 = tx.query_row(
            "SELECT o.id FROM owners o JOIN imports i USING(library)
            WHERE library=? AND account='' AND user_id=0",
            [id.to_string()],
            |r| r.get(0),
        )?;
        for (table, key) in [
            ("bookmark_subs", "pixiv_user_id"),
            ("download_queue", "pixiv_id"),
            ("sub_downloads", "pixiv_id"),
        ] {
            let mut fields = crate::db::schema::table_columns(&tx, table)?;
            fields.remove(0);
            let mut legacy = fields.clone();
            let cols = crate::db::schema::table_columns(src, table)?;
            if table == "bookmark_subs" {
                for value in &mut legacy {
                    if !cols.contains(value) {
                        match value.as_str() {
                            "last_pid" => *value = "last_bid".into(),
                            "restrict" => *value = "'public'".into(),
                            _ => (),
                        }
                    }
                }
            }
            let query = if table == "sub_downloads" && cols.is_empty() {
                "SELECT NULL WHERE 0".to_string()
            } else {
                format!("SELECT {} FROM {table} ORDER BY {key}", legacy.join(","))
            };
            let mut a = src.prepare(&query)?;
            let mut b = tx.prepare(&format!(
                "SELECT {} FROM {table} WHERE owner=? ORDER BY {key}",
                fields.join(",")
            ))?;
            let mut original = a.query([])?;
            let mut saved = b.query([owner])?;
            loop {
                match (original.next()?, saved.next()?) {
                    (None, None) => break,
                    (Some(x), Some(y))
                        if (0..fields.len()).all(
                            |i| matches!((x.get_ref(i),y.get_ref(i)),(Ok(u),Ok(v)) if u==v),
                        ) =>
                    {
                        ()
                    }
                    _ => return Err(AppError::invalid("设备任务与恢复快照不一致")),
                }
            }
        }
        Ok(())
    }

    pub fn confirm(
        &mut self,
        library: Uuid,
        executor: &Executor,
        task: LegacyTask,
    ) -> AppResult<()> {
        if library.is_nil() || executor.account.trim().is_empty() || executor.user_id <= 0 {
            return Err(AppError::invalid("请先核对图库与执行账号"));
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let from = owner(&tx, library, "", 0)?;
        let to = owner(&tx, library, executor.account, executor.user_id)?;
        let changed = match task {
            LegacyTask::Subscription(id) => tx.execute(
                "UPDATE bookmark_subs SET owner=? WHERE owner=? AND pixiv_user_id=?",
                params![to, from, id],
            )?,
            LegacyTask::Download(id) => {
                let n = tx.execute(
                    "UPDATE download_queue SET owner=? WHERE owner=? AND pixiv_id=?",
                    params![to, from, id],
                )?;
                n + tx.execute(
                    "UPDATE sub_downloads SET owner=? WHERE owner=? AND pixiv_id=?",
                    params![to, from, id],
                )?
            }
        };
        if changed == 0 {
            return Err(AppError::invalid("任务已确认或不存在"));
        }
        tx.commit()?;
        Ok(())
    }

    pub fn pending_confirmation(&self, library: Uuid) -> AppResult<Vec<LegacyTask>> {
        let mut stmt = self.0.prepare(
            "WITH paused AS (SELECT id FROM owners WHERE library=?1 AND account='' AND user_id=0)
             SELECT 0 AS kind, pixiv_user_id AS target FROM bookmark_subs WHERE owner IN paused
             UNION SELECT 1, pixiv_id FROM download_queue WHERE owner IN paused
             UNION SELECT 1, pixiv_id FROM sub_downloads WHERE owner IN paused
             ORDER BY kind, target",
        )?;
        let rows = stmt.query_map([library.to_string()], |r| {
            let id = r.get(1)?;
            Ok(match r.get::<_, i64>(0)? {
                0 => LegacyTask::Subscription(id),
                _ => LegacyTask::Download(id),
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    // Caller supplies the active library, verified session and UTC cutoff for automatic checks.
    pub fn due(&self, active: Uuid, executor: Option<&Executor>, cutoff: &str) -> AppResult<Due> {
        let Some(e) = executor.filter(|e| e.user_id > 0 && !e.account.trim().is_empty()) else {
            return Ok(Due::default());
        };
        let tx = self.0.unchecked_transaction()?;
        let mut subs = tx.prepare(
            "SELECT pixiv_user_id FROM bookmark_subs JOIN owners o ON owner=o.id
             WHERE library=?1 AND account=?2 AND user_id=?3 AND auto_download=1
             AND (last_checked IS NULL OR datetime(last_checked)<=datetime(?4)) ORDER BY pixiv_user_id"
        )?;
        let mut queue = tx.prepare(
            "SELECT pixiv_id FROM download_queue q JOIN owners o ON owner=o.id
             WHERE library=?1 AND account=?2 AND user_id=?3 AND status IN ('pending','failed')
             AND (next_retry_at IS NULL OR datetime(next_retry_at)<=datetime('now'))
             ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,q.id",
        )?;
        let key = active.to_string();
        let subscriptions = subs
            .query_map(params![key, e.account, e.user_id, cutoff], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        let downloads = queue
            .query_map(params![key, e.account, e.user_id], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(Due {
            subscriptions,
            downloads,
        })
    }
}

// Each task connection pins one device account and library for its entire lifetime.
// Read-only temp views preserve the legacy SELECTs, writes explicitly target the device DB.
pub(crate) fn bind(conn: &Connection) -> AppResult<()> {
    if !scoped(conn) {
        return Ok(());
    }
    let active = super::runtime::current()?.ok_or_else(|| AppError::invalid("图库已切换"))?;
    let (account, user_id) = crate::commands::settings::task_account()?;
    attach(
        conn,
        &DevicePaths(crate::platform::paths::data_dir()?),
        active.id,
        &Executor {
            account: &account,
            user_id,
        },
    )
}

pub(crate) fn scoped(conn: &Connection) -> bool {
    conn.path()
        .is_some_and(|p| super::runtime::portable(std::path::Path::new(p)))
}

pub(crate) fn statement<'a>(conn: &Connection, legacy: &'a str, device: &'a str) -> &'a str {
    if scoped(conn) {
        device
    } else {
        legacy
    }
}

pub(crate) fn verify_executor(conn: &Connection, user: i64) -> AppResult<()> {
    if !scoped(conn) {
        return Ok(());
    }
    let (account, uid) = crate::commands::settings::task_account()?;
    if user != uid
        || !conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM task_store.owners
        WHERE id=(SELECT id FROM temp.task_context) AND account=? AND user_id=?)",
            params![account, user],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err(AppError::invalid("任务执行账号已变化，请重新确认"));
    }
    Ok(())
}

pub(crate) fn attach(
    conn: &Connection,
    device: &DevicePaths,
    id: Uuid,
    who: &Executor,
) -> AppResult<()> {
    if id.is_nil() || who.user_id <= 0 || who.account.trim().is_empty() {
        return Err(AppError::invalid("任务执行账号未确认"));
    }
    let store = Tasks::open(device)?;
    let key = owner(&store.0, id, who.account, who.user_id)?;
    drop(store);
    conn.execute(
        "ATTACH DATABASE ? AS task_store",
        [device
            .tasks()
            .to_str()
            .ok_or_else(|| AppError::invalid("设备任务库路径无效"))?],
    )?;
    conn.execute_batch("CREATE TEMP TABLE task_context(id INTEGER PRIMARY KEY);
        CREATE TEMP VIEW bookmark_subs AS SELECT * FROM task_store.bookmark_subs WHERE owner=(SELECT id FROM task_context);
        CREATE TEMP VIEW download_queue AS SELECT * FROM task_store.download_queue WHERE owner=(SELECT id FROM task_context);
        CREATE TEMP VIEW sub_downloads AS SELECT * FROM task_store.sub_downloads WHERE owner=(SELECT id FROM task_context);")?;
    conn.execute("INSERT INTO temp.task_context VALUES(?)", [key])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, DevicePaths, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let device = DevicePaths(dir.path().to_owned());
        let src = Connection::open(device.legacy_db()).unwrap();
        src.execute_batch(crate::db::schema::SCHEMA_SQL).unwrap();
        src.execute_batch("INSERT INTO bookmark_subs(pixiv_user_id,last_pid,last_checked) VALUES(31,42,'2025-01-01');
            INSERT INTO bookmark_subs(pixiv_user_id,auto_download) VALUES(32,0);
            INSERT INTO download_queue(pixiv_id,status,attempts,last_error) VALUES(42,'failed',3,'offline');
            INSERT INTO download_queue(pixiv_id,next_retry_at) VALUES(43,'2999-01-01');").unwrap();
        (dir, device, src)
    }

    const WHO: Executor = Executor {
        account: "a1",
        user_id: 100,
    };
    const A: Uuid = Uuid::from_u128(1);
    const B: Uuid = Uuid::from_u128(2);
    const WHEN: &str = "2026-01-01";

    #[test]
    fn paused_until_confirmed_and_isolated_across_libraries_and_accounts() {
        let (_dir, device, src) = fixture();
        let mut store = Tasks::open(&device).unwrap();
        for lib in [A, B] {
            assert!(store.import_legacy(lib).unwrap());
            assert_eq!(store.due(lib, Some(&WHO), WHEN).unwrap(), Due::default());
        }
        for id in [31, 32] {
            store
                .confirm(A, &WHO, LegacyTask::Subscription(id))
                .unwrap();
        }
        for id in [42, 43] {
            store.confirm(A, &WHO, LegacyTask::Download(id)).unwrap();
        }
        assert!(store.pending_confirmation(A).unwrap().is_empty());
        assert_eq!(store.pending_confirmation(B).unwrap().len(), 4);
        drop(store);
        let mut store = Tasks::open(&device).unwrap();
        assert!(!store.import_legacy(A).unwrap());
        assert!(store.confirm(A, &WHO, LegacyTask::Download(42)).is_err());
        assert_eq!(
            store.due(A, Some(&WHO), WHEN).unwrap(),
            Due {
                subscriptions: vec![31],
                downloads: vec![42]
            }
        );
        assert!(store
            .due(A, Some(&WHO), "2024-01-01")
            .unwrap()
            .subscriptions
            .is_empty());
        assert_eq!(store.due(B, Some(&WHO), WHEN).unwrap(), Due::default());
        for e in [
            None,
            Some(&Executor {
                account: "a1",
                user_id: 101,
            }),
            Some(&Executor {
                account: "a2",
                user_id: 100,
            }),
        ] {
            assert_eq!(store.due(A, e, WHEN).unwrap(), Due::default());
        }
        store.confirm(B, &WHO, LegacyTask::Download(42)).unwrap();
        assert_eq!(store.due(B, Some(&WHO), WHEN).unwrap().downloads, vec![42]);
        assert_eq!(
            src.query_row(
                "SELECT last_pid FROM bookmark_subs WHERE pixiv_user_id=31",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            42
        );
    }

    #[test]
    fn failed_import_rolls_back_and_retry_keeps_legacy_cursor_and_history() {
        let (_dir, device, src) = fixture();
        src.execute_batch(
            "ALTER TABLE bookmark_subs RENAME COLUMN last_pid TO last_bid;
            ALTER TABLE bookmark_subs DROP COLUMN restrict;
            CREATE TABLE sub_downloads(broken INTEGER);",
        )
        .unwrap();
        let mut store = Tasks::open(&device).unwrap();
        assert!(store.import_legacy(A).is_err());
        assert_eq!(
            store
                .0
                .query_row("SELECT count(*) FROM download_queue", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        src.execute_batch("DROP TABLE sub_downloads;
            CREATE TABLE sub_downloads(pixiv_id,source_id,source,title,status,message,updated);
            INSERT INTO sub_downloads VALUES(42,31,'author','title','failed','offline','2025-01-02');").unwrap();
        assert!(store.import_legacy(A).unwrap());
        assert_eq!(
            store.pending_confirmation(A).unwrap(),
            vec![
                LegacyTask::Subscription(31),
                LegacyTask::Subscription(32),
                LegacyTask::Download(42),
                LegacyTask::Download(43)
            ]
        );

        store.confirm(A, &WHO, LegacyTask::Download(42)).unwrap();
        assert!(store.0.query_row("SELECT last_pid=42 AND restrict='public' FROM bookmark_subs WHERE pixiv_user_id=31",[],|r|r.get::<_,bool>(0)).unwrap());
        assert!(store.0.query_row("SELECT attempts=3 AND last_error='offline' AND source_id=31 AND user_id=100
            FROM download_queue JOIN sub_downloads USING(owner,pixiv_id) JOIN owners o ON owner=o.id",[],|r|r.get::<_,bool>(0)).unwrap());
    }

    #[test]
    fn refuses_unrelated_or_newer_database() {
        let (_dir, device, _src) = fixture();
        let db = Connection::open(device.tasks()).unwrap();
        db.execute_batch("CREATE TABLE unrelated(id);").unwrap();
        assert!(Tasks::open(&device).is_err());
        db.execute_batch("PRAGMA application_id=1347966035; PRAGMA user_version=2;")
            .unwrap();
        assert!(Tasks::open(&device).is_err());
    }
}
