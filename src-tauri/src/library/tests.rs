use super::*;
use crate::db::{access::open_probe, schema::SCHEMA_SQL};
use serde_json::json;

fn setup() -> (tempfile::TempDir, DevicePaths) {
    let tmp = tempfile::tempdir().unwrap();
    let device = DevicePaths(tmp.path().join("device"));
    fs::create_dir(&device.0).unwrap();
    (tmp, device)
}

fn make(root: &Path, n: u128) -> Uuid {
    let id = Uuid::from_u128(n);
    let dir = root.join(".pixowo");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("library.json"),
        json!({"format":"pixowo-library","format_version":1,"library_id":id,"name":"测试"})
            .to_string(),
    )
    .unwrap();
    let db = rusqlite::Connection::open(dir.join("library.db")).unwrap();
    db.execute_batch(SCHEMA_SQL).unwrap();
    id
}

#[test]
fn missing_empty_unmanaged_and_legacy_are_read_only() {
    let (tmp, d) = setup();
    let root = tmp.path().join("images");
    assert_eq!(probe::inspect(&root, None), Probe::Offline);
    assert!(open_probe(&root.join("library.db")).is_err());
    assert!(!root.exists());
    fs::create_dir(&root).unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::Empty);
    fs::write(root.join("p.jpg"), b"image").unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::Unmanaged);
    fs::write(d.legacy_db(), b"legacy").unwrap();
    assert_eq!(probe::inspect_current(&d, &root), Probe::Legacy);
    assert!(!root.join(".pixowo").exists());
    assert_eq!(fs::read(d.legacy_db()).unwrap(), b"legacy");
    assert!(Registry::load(&d).unwrap().libraries.is_empty());
    assert!(!d.registry().exists());
}

#[test]
fn valid_wal_mode_no_side_files_or_writes() {
    let (tmp, _) = setup();
    let root = tmp.path().join("作品 # 100% & abc");
    let id = make(&root, 1);
    let dir = root.join(".pixowo");
    let path = dir.join("library.db");
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("PRAGMA journal_mode=WAL;")
        .unwrap();
    let bytes = fs::read(&path).unwrap();
    let Probe::Ready(ctx) = probe::inspect(&root, Some(id)) else {
        panic!("probe failed: {:?}", probe::inspect(&root, None))
    };
    let db = open_probe(&ctx.database()).unwrap();
    assert!(db.execute_batch("DELETE FROM images").is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
}

#[test]
fn incomplete_and_corrupt_databases_are_never_created_or_repaired() {
    let (tmp, d) = setup();
    let root = tmp.path().join("a");
    make(&root, 1);
    let dir = root.join(".pixowo");
    let db = dir.join("library.db");
    fs::remove_file(&db).unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::MissingDatabase);
    for suffix in ["-wal", "-shm", "-journal"] {
        let side = dir.join(format!("library.db{suffix}"));
        fs::write(&side, "pending").unwrap();
        assert_eq!(probe::inspect(&root, None), Probe::PendingJournal);
        assert_eq!(fs::read(&side).unwrap(), b"pending");
        fs::remove_file(side).unwrap();
    }
    assert!(!db.exists());
    fs::write(&db, b"corrupt").unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::InvalidDatabase);
    assert!(Registry::register(&d, &root).is_err());
    assert_eq!(fs::read(&db).unwrap(), b"corrupt");
    assert!(!d.registry().exists());
}

#[test]
fn manifest_must_be_valid_and_cannot_redirect_database() {
    let (tmp, _) = setup();
    let root = tmp.path().join("a");
    make(&root, 1);
    let file = root.join(".pixowo/library.json");
    let mut json = read_json(&file).unwrap();
    json["database"] = json!("../other.db");
    fs::write(&file, json.to_string()).unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::InvalidManifest);
    fs::write(&file, r#"{"format_version":2}"#).unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::UnsupportedVersion);
    fs::write(&file, "{").unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::InvalidManifest);
    fs::remove_file(file).unwrap();
    assert_eq!(probe::inspect(&root, None), Probe::MissingManifest);
}

#[test]
fn duplicates_aliases_and_nested_roots_do_not_change_registry() {
    let (tmp, d) = setup();
    let root = tmp.path().join("a");
    make(&root, 1);
    let nested = root.join("nested");
    make(&nested, 2);
    let copy = tmp.path().join("copy");
    make(&copy, 1);
    Registry::register(&d, &root).unwrap();
    let before = fs::read(d.registry()).unwrap();
    for alias in [copy, root.join("nested/..")] {
        assert!(matches!(
            Registry::register(&d, &alias),
            Err(Error::Duplicate)
        ));
    }
    assert!(matches!(
        Registry::register(&d, &nested),
        Err(Error::Overlap)
    ));
    assert_eq!(fs::read(d.registry()).unwrap(), before);
}

#[test]
fn offline_relocation_checks_identity_and_detach_preserves_data() {
    let (tmp, d) = setup();
    let root = tmp.path().join("a");
    let other = tmp.path().join("b");
    let moved = tmp.path().join("moved");
    let id = make(&root, 1);
    make(&other, 2);
    Registry::register(&d, &root).unwrap();
    Registry::register(&d, &other).unwrap();
    Registry::update(&d, |reg| {
        reg.active_library_id = Some(id);
        Ok(())
    })
    .unwrap();
    fs::rename(&root, &moved).unwrap();
    let reg = Registry::load(&d).unwrap();
    assert_eq!(reg.status(id).unwrap(), Probe::Offline);
    assert_eq!(reg.active_library_id, Some(id));
    assert!(matches!(
        Registry::relocate(&d, id, &other),
        Err(Error::Unavailable(Probe::IdentityMismatch))
    ));
    Registry::relocate(&d, id, &moved).unwrap();
    assert!(matches!(
        Registry::load(&d).unwrap().status(id),
        Ok(Probe::Ready(_))
    ));
    Registry::detach(&d, id).unwrap();
    let reg = Registry::load(&d).unwrap();
    assert_eq!(reg.active_library_id, None);
    assert_eq!(reg.libraries.len(), 1);
    assert!(matches!(probe::inspect(&moved, Some(id)), Probe::Ready(_)));
}

#[test]
fn refuse_to_overwrite_unknown_or_broken_registry() {
    let (tmp, d) = setup();
    let root = tmp.path().join("a");
    let id = make(&root, 1);
    for text in [
        "{".to_string(),
        json!({"version":2,"libraries":[]}).to_string(),
        json!({"version":1,"active_library_id":id,"libraries":[]}).to_string(),
    ] {
        fs::write(d.registry(), &text).unwrap();
        assert!(Registry::register(&d, &root).is_err());
        assert_eq!(fs::read_to_string(d.registry()).unwrap(), text);
    }
}

#[test]
fn separate_processes_share_the_device_lock() {
    const CHILD: &str = "PIXOWO_TEST_REGISTRY_CHILD_ROOT";
    if let Some(root) = std::env::var_os(CHILD) {
        let root = PathBuf::from(root);
        let device = DevicePaths(root.parent().unwrap().join("device"));
        Registry::register(&device, &root).unwrap();
        return;
    }
    let (tmp, device) = setup();
    let mut children = Vec::new();
    for n in 1..=3 {
        let root = tmp.path().join(n.to_string());
        make(&root, n);
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "library::registry::tests::separate_processes_share_the_device_lock",
            ])
            .env(CHILD, root)
            .spawn()
            .unwrap();
        children.push(child);
    }
    let statuses: Vec<_> = children.iter_mut().map(|c| c.wait().unwrap()).collect();
    assert!(statuses.iter().all(|s| s.success()));
    let reg = Registry::load(&device).unwrap();
    assert_eq!(reg.entries().count(), 3);
    assert_eq!(reg.active_id(), None);
}

#[test]
fn concurrent_registration_keeps_both_entries() {
    let (tmp, d) = setup();
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    make(&a, 1);
    make(&b, 2);
    std::thread::scope(|scope| {
        scope.spawn(|| Registry::register(&d, &a).unwrap());
        scope.spawn(|| Registry::register(&d, &b).unwrap());
    });
    assert_eq!(Registry::load(&d).unwrap().libraries.len(), 2);
}
