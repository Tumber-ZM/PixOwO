use std::{collections::HashMap, fs};
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use rusqlite::Connection;
use tokio::sync::{OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock};

use crate::error::{AppError, AppResult};

/// Only for a quiescent database with no journal, WAL or SHM. Ordinary
/// read-only SQLite can still create side files for WAL databases.
pub(crate) fn open_probe(path: &Path) -> rusqlite::Result<Connection> {
    use rusqlite::OpenFlags;
    let mut uri = tauri::Url::from_file_path(path)
        .map_err(|_| rusqlite::Error::InvalidPath(path.to_owned()))?;
    uri.set_query(Some("immutable=1"));
    let db = Connection::open_with_flags(
        uri.as_str(),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;")?;
    Ok(db)
}

type AccessRegistry = HashMap<PathBuf, Weak<RwLock<()>>>;
static ACCESS: LazyLock<Mutex<AccessRegistry>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn access(path: &Path) -> AppResult<Arc<RwLock<()>>> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent)?;
    let key = parent.canonicalize()?.join(
        path.file_name()
            .ok_or_else(|| AppError::invalid("数据库路径无效"))?,
    );
    let mut locks = ACCESS
        .lock()
        .map_err(|_| AppError::internal("数据库访问锁已损坏"))?;
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(RwLock::new(()));
    locks.insert(key, Arc::downgrade(&lock));
    Ok(lock)
}

pub struct LibraryConnection {
    connection: Connection,
    _lease: Option<fs::File>,
    _access: OwnedRwLockReadGuard<()>,
}

impl LibraryConnection {
    pub(super) fn open(path: &Path) -> AppResult<Self> {
        let lease = crate::library::runtime::connection_lease(path)?;
        let access = access(path)?
            .try_read_owned()
            .map_err(|_| AppError::new("DB_BUSY", "资料库正在导入，请稍后再试"))?;
        Ok(Self {
            connection: super::open_connection(path)?,
            _lease: lease,
            _access: access,
        })
    }
}

impl Deref for LibraryConnection {
    type Target = Connection;

    fn deref(&self) -> &Self::Target {
        &self.connection
    }
}

impl DerefMut for LibraryConnection {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.connection
    }
}

/// 导入期间独占资料库，连接持有者（包括跨网络请求的长任务）结束之后才能导入。
pub struct ExclusiveLibrary<'a> {
    path: &'a Path,
    _lease: Option<fs::File>,
    _access: OwnedRwLockWriteGuard<()>,
}

impl<'a> ExclusiveLibrary<'a> {
    pub fn acquire(path: &'a Path) -> AppResult<Self> {
        let lease = crate::library::runtime::connection_lease(path)?;
        let access = access(path)?
            .try_write_owned()
            .map_err(|_| AppError::new("DB_BUSY", "资料库正在使用，请等当前任务结束后重试导入"))?;
        Ok(Self {
            path,
            _lease: lease,
            _access: access,
        })
    }

    pub fn open(&self) -> AppResult<Connection> {
        super::open_connection(self.path)
    }

    pub fn init(&self) -> AppResult<Connection> {
        let connection = self.open()?;
        super::init_connection(&connection, self.path)?;
        Ok(connection)
    }
}
