//! Only an explicit settings change may replace a different installation.
use crate::error::{AppError, AppResult};

pub fn command_line(exe: &std::path::Path) -> String {
    format!("\"{}\"", exe.display())
}

type Entry = Option<String>;

fn commit(
    old: Entry,
    next: Entry,
    mut replace: impl FnMut(&Entry, &Entry) -> AppResult<()>,
    persist: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
    if old == next {
        return persist();
    }
    replace(&old, &next)?;
    if let Err(e) = persist() {
        if let Err(rollback) = replace(&next, &old) {
            return Err(AppError::internal(format!(
                "{}。恢复登录启动项失败，请检查 Windows 启动项（{}）",
                e.message, rollback.message
            )));
        }
        return Err(e);
    }
    Ok(())
}

#[cfg(windows)]
mod registry {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::*,
    };
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }
    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe {
                RegCloseKey(self.0);
            }
        }
    }
    fn check(code: u32) -> AppResult<()> {
        if code == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(AppError::internal(format!(
                "无法访问 Windows 登录启动项（错误 {code}）"
            )))
        }
    }
    fn open(write: bool) -> AppResult<Key> {
        let mut key = std::ptr::null_mut();
        let rights = KEY_QUERY_VALUE | if write { KEY_SET_VALUE } else { 0 };
        check(unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                wide(r"Software\Microsoft\Windows\CurrentVersion\Run").as_ptr(),
                0,
                rights,
                &mut key,
            )
        })?;
        Ok(Key(key))
    }
    fn read(key: &Key) -> AppResult<Entry> {
        let mut data = vec![0u16; 32768];
        let mut size = (data.len() * 2) as u32;
        let mut kind = 0;
        let code = unsafe {
            RegQueryValueExW(
                key.0,
                wide("PixOwO").as_ptr(),
                std::ptr::null_mut(),
                &mut kind,
                data.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if code == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        check(code)?;
        let data = &data[..size as usize / 2];
        if kind != REG_SZ
            || size % 2 != 0
            || data.last() != Some(&0)
            || data[..data.len() - 1].contains(&0)
        {
            return Err(AppError::invalid("已有同名启动项格式异常，未修改"));
        }
        String::from_utf16(&data[..data.len() - 1])
            .map(Some)
            .map_err(|_| AppError::invalid("无法读取已有启动项"))
    }
    pub fn get() -> AppResult<Entry> {
        read(&open(false)?)
    }
    pub fn replace(expected: &Entry, next: &Entry) -> AppResult<()> {
        let key = open(true)?;
        if &read(&key)? != expected {
            return Err(AppError::invalid("启动项已被修改，请重新保存"));
        }
        let name = wide("PixOwO");
        match next {
            Some(s) => {
                let data = wide(s);
                check(unsafe {
                    RegSetValueExW(
                        key.0,
                        name.as_ptr(),
                        0,
                        REG_SZ,
                        data.as_ptr().cast(),
                        (data.len() * 2) as u32,
                    )
                })
            }
            None => check(unsafe { RegDeleteValueW(key.0, name.as_ptr()) }),
        }
    }
}

fn owned(old: &Entry, current: &str, previous: Option<&str>) -> bool {
    old.as_deref()
        .is_some_and(|s| s == current || (Some(s) == previous && missing_exe(s)))
}
fn missing_exe(command: &str) -> bool {
    command
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .is_some_and(|p| {
            !p.contains('"') && matches!(std::path::Path::new(p).try_exists(), Ok(false))
        })
}
#[cfg(windows)]
pub fn conflict() -> AppResult<Entry> {
    let old = registry::get()?;
    Ok(old.filter(|s| {
        Some(s)
            != std::env::current_exe()
                .ok()
                .map(|p| command_line(&p))
                .as_ref()
    }))
}

pub fn save(
    enabled: bool,
    previous: Option<&str>,
    confirmed: Entry,
    persist: impl FnOnce(Entry) -> AppResult<()>,
) -> AppResult<()> {
    #[cfg(windows)]
    {
        let current = command_line(&std::env::current_exe()?);
        let old = registry::get()?;
        if old.is_some() && !owned(&old, &current, previous) {
            if !enabled {
                return persist(None);
            }
            if old != confirmed {
                return Err(AppError::invalid("已有其他 PixOwO 启动项，请重新确认"));
            }
        }
        let next = enabled.then_some(current);
        commit(old, next.clone(), registry::replace, || persist(next))
    }
    #[cfg(not(windows))]
    {
        let _ = (enabled, previous, confirmed);
        persist(None)
    }
}

pub fn repair(
    previous: Option<&str>,
    persist: impl FnOnce(Entry) -> AppResult<()>,
) -> AppResult<()> {
    #[cfg(all(windows, not(test)))]
    {
        if cfg!(debug_assertions) {
            return Ok(());
        }
        let current = command_line(&std::env::current_exe()?);
        let old = registry::get()?;
        if old.as_deref() == Some(current.as_str()) {
            return Ok(());
        }
        if !owned(&old, &current, previous) {
            return Err(AppError::invalid(
                "登录启动项缺失或指向其他版本，请在通用设置中关闭并重新开启登录自启",
            ));
        }
        commit(old, Some(current.clone()), registry::replace, || {
            persist(Some(current))
        })
    }
    #[cfg(any(not(windows), test))]
    {
        let _ = (previous, persist);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ownership_and_quotes() {
        let cmd = command_line(std::path::Path::new(r"D:\画集 目录\PixOwO.exe"));
        assert_eq!(cmd, r#""D:\画集 目录\PixOwO.exe""#);
        assert!(!owned(&Some(cmd.clone()), "other", None));
        assert!(owned(&Some(cmd.clone()), &cmd, None));
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("test.exe");
        let old = command_line(&p);
        assert!(owned(&Some(old.clone()), &cmd, Some(&old)));
        std::fs::write(&p, []).unwrap();
        assert!(!owned(&Some(old.clone()), &cmd, Some(&old)));
    }
    #[test]
    fn unchanged_and_rollback() {
        commit(None, None, |_, _| panic!(), || Ok(())).unwrap();
        let mut entry = Some("old".into());
        let result = commit(
            entry.clone(),
            Some("new".into()),
            |from, to| {
                assert_eq!(from, &entry);
                entry = to.clone();
                Ok(())
            },
            || Err(AppError::invalid("disk")),
        );
        assert!(result.is_err());
        assert_eq!(entry.as_deref(), Some("old"));
        assert!(
            commit(
                None,
                Some("new".into()),
                |_, _| Err(AppError::invalid("denied")),
                || panic!()
            )
            .is_err()
        );
    }
}
