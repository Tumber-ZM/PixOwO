use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[test]
fn portable_share_resolves_files_and_skips_escaped_rows() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let dir = root.join(".pixowo");
    std::fs::create_dir(&dir).unwrap();
    let file = root.join("item.jpg");
    std::fs::write(&file, b"sample").unwrap();
    let conn = rusqlite::Connection::open(dir.join("library.db")).unwrap();
    conn.execute_batch(crate::db::schema::SCHEMA_SQL).unwrap();
    conn.execute_batch(
        "INSERT INTO artworks(id,pixiv_id) VALUES(1,44),(2,55);
        INSERT INTO images(artwork_id,page,path) VALUES(1,0,'item.jpg'),(2,0,'../other.jpg');",
    )
    .unwrap();
    let lib = super::library::Library::load(
        &conn,
        root.to_owned(),
        dir.join("thumbnails"),
        &false.into(),
    )
    .unwrap();
    assert_eq!(lib.works.len(), 1);
    assert_eq!(lib.media(0, Some(0)).unwrap().0, file);
}

#[test]
fn tickets_expire_rotate_and_cannot_be_replayed() {
    let mut a = Activity::default();
    let code = a.ticket().unwrap();
    assert_eq!(code.len(), 32);
    assert_eq!(a.ticket().unwrap(), code);
    assert!(!a.redeem("invalid"));
    assert!(a.redeem(&code));
    assert!(!a.redeem(&code));
    let next = a.ticket().unwrap();
    assert_ne!(code, next);
    a.ticket.as_mut().unwrap().0 -= Duration::from_secs(121);
    assert!(!a.redeem(&next));
    assert_ne!(a.ticket().unwrap(), next);
}

#[test]
fn attempts_are_per_device() {
    let mut a = Activity::default();
    let ip = Ipv4Addr::LOCALHOST;
    for _ in 0..8 {
        assert!(!a.login(ip, false))
    }
    assert!(!a.login(ip, true));
    assert!(a.login(Ipv4Addr::new(192, 168, 1, 2), true));
    a.failures.get_mut(&ip).unwrap().0 -= Duration::from_secs(61);
    assert!(a.login(ip, true));
    a.peers.insert(ip, Instant::now() - Duration::from_secs(66));
    assert_eq!(a.active(), 0);
}

#[test]
fn selection_and_fallback() {
    let mut adapters = vec![network::Adapter {
        id: "tun".into(),
        name: "TUN".into(),
        ip: Ipv4Addr::new(10, 0, 0, 1),
        auto: false,
        metric: 1,
    }];
    assert!(network::choose(&adapters, "").is_none());
    adapters.push(network::Adapter {
        id: "wifi".into(),
        name: "Wi-Fi".into(),
        ip: Ipv4Addr::new(192, 168, 0, 2),
        auto: true,
        metric: 20,
    });
    assert_eq!(network::choose(&adapters, "").unwrap().id, "wifi");
    assert_eq!(network::choose(&adapters, "tun").unwrap().id, "tun");
    assert!(network::choose(&adapters, "missing").is_none());
    assert!(
        network::adapters()
            .iter()
            .all(|a| a.ip.is_private() || network::tailscale(a.ip))
    );
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let first = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = first.local_addr().unwrap().port();
            if port < 65535 {
                let second = network::bind(Ipv4Addr::LOCALHOST, port).await.unwrap();
                assert!(second.local_addr().unwrap().port() > port);
            }
        });
}

async fn fetch(host: &str, route: &str, extra: &str) -> String {
    let mut sock = TcpStream::connect(host).await.unwrap();
    sock.write_all(format!("{route} HTTP/1.1\r\nHost: {host}\r\n{extra}\r\n").as_bytes())
        .await
        .unwrap();
    let mut response = String::new();
    sock.read_to_string(&mut response).await.unwrap();
    response
}

#[test]
fn read_only_browser() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("图库");
    std::fs::create_dir(&root).unwrap();
    let first = root.join("1.jpg");
    let second = root.join("2.webm");
    std::fs::write(&first, "picture").unwrap();
    std::fs::write(&second, "video").unwrap();
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE artworks(id INTEGER,pixiv_id INTEGER,title TEXT,author_name TEXT);
        CREATE TABLE images(id INTEGER,artwork_id INTEGER,page INTEGER,path TEXT);
        CREATE TABLE artwork_tags(artwork_id INTEGER,tag_id INTEGER);
        CREATE TABLE tags(id INTEGER,name TEXT,translated_name TEXT);
        INSERT INTO artworks VALUES(1,999,'Sky','Joe'),(2,100,'Private','Ann');
        INSERT INTO tags VALUES(1,'blue','蓝色'); INSERT INTO artwork_tags VALUES(1,1);",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO images VALUES(2,1,1,?1),(1,1,0,?2),(3,2,0,?3)",
        rusqlite::params![
            second.to_str(),
            first.to_str(),
            tmp.path().join("secret.jpg").to_str()
        ],
    )
    .unwrap();
    let hidden = root.join("nested/.PiXoWo/raw");
    std::fs::create_dir_all(&hidden).unwrap();
    let internal = hidden.join("secret.jpg");
    std::fs::write(&internal, "private").unwrap();
    conn.execute("INSERT INTO images VALUES(5,2,1,?1)", [internal.to_str()]).unwrap();
    let other = tmp.path().join("第二个目录");
    std::fs::create_dir(&other).unwrap();
    let copy = other.join("1.jpg");
    std::fs::write(&copy, "alternative").unwrap();
    conn.execute("INSERT INTO images VALUES(4,1,0,?1)", [copy.to_str()])
        .unwrap();
    assert!(
        Library::load(
            &conn,
            root.clone(),
            tmp.path().to_owned(),
            &AtomicBool::new(true)
        )
        .is_err()
    );
    let second_root = Library::load(
        &conn,
        other.clone(),
        tmp.path().to_owned(),
        &Default::default(),
    )
    .unwrap();
    assert_eq!(second_root.works.len(), 1);
    std::fs::rename(&other, tmp.path().join("已离线")).unwrap();
    let lib = Library::load(&conn, root, tmp.path().to_owned(), &Default::default()).unwrap();
    assert_eq!(lib.works.len(), 1);
    assert!(lib.media(0, None).is_none());
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let host = listener.local_addr().unwrap().to_string();
            let share = Arc::new(Share {
                library: Arc::new(lib),
                host: host.clone(),
                password: Some(Arc::new(Zeroizing::new("密码".as_bytes().to_vec()))),
                token: "abc".into(),
                activity: Mutex::default(),
            });
            let server = share.clone();
            let task = tokio::spawn(async move {
                let mut tasks = JoinSet::new();
                loop {
                    serve(&listener, &server, &mut tasks).await
                }
            });
            let service = Remote::default();
            service.control.lock().await.running = Some(Running {
                task,
                current: Arc::new(Mutex::new(Some(share.clone()))),
            });
            service.start_saved(false).await.unwrap();
            assert_eq!(summary(&service).await.url, Some(format!("http://{host}/")));
            assert!(share.activity.lock().unwrap().ticket.is_none());
            assert!(fetch(&host, "GET /", "").await.contains("PixOwO"));
            assert!(
                fetch(&host, "GET /api/works", "")
                    .await
                    .contains("401 Unauthorized")
            );
            assert!(
                fetch(&host, "GET /media/0/0", "")
                    .await
                    .contains("401 Unauthorized")
            );
            let login = format!("Origin: http://{host}\r\nX-Password: %E5%AF%86%E7%A0%81\r\n");
            assert!(
                fetch(&host, "POST /login", "X-Password: bad\r\n")
                    .await
                    .contains("403 Forbidden")
            );
            assert!(
                fetch(&host, "POST /login", &login)
                    .await
                    .contains("Set-Cookie: pixowo_session=abc")
            );
            assert!(
                fetch(&host, "POST /login", &login)
                    .await
                    .contains("204 No Content")
            );
            let ticket = share.ticket().unwrap();
            let qr = format!("Origin: http://{host}\r\nX-Ticket: {ticket}\r\n");
            assert!(
                fetch(&host, "POST /login", &qr)
                    .await
                    .contains("Set-Cookie: pixowo_session=abc")
            );
            assert!(
                fetch(&host, "POST /login", &qr)
                    .await
                    .contains("403 Forbidden")
            );
            assert_ne!(ticket, share.ticket().unwrap());
            let auth = "Cookie: pixowo_session=abc\r\n";
            assert!(
                fetch(&host, "GET /api/heartbeat", auth)
                    .await
                    .contains("204 No Content")
            );
            assert_eq!(share.activity.lock().unwrap().active(), 1);
            assert!(
                fetch(&host, "GET /credits", auth)
                    .await
                    .contains("404 Not Found")
            );
            let list = fetch(&host, "GET /api/works?q=%E8%93%9D%E8%89%B2", auth).await;
            assert!(list.contains("Sky") && !list.contains("Private") && !list.contains("图库"));
            assert!(
                fetch(&host, "GET /api/works/0", auth)
                    .await
                    .contains("image/jpeg\",\"video/webm")
            );
            assert!(
                fetch(&host, "GET /media/0/0", auth)
                    .await
                    .ends_with("picture")
            );
            let partial = fetch(
                &host,
                "GET /media/0/1",
                &format!("{auth}Range: bytes=1-3\r\n"),
            )
            .await;
            assert!(partial.contains("206 Partial Content") && partial.ends_with("ide"));
            assert!(
                fetch(&host, "GET /media/1/0", auth)
                    .await
                    .contains("404 Not Found")
            );
            assert!(
                fetch(&host, "DELETE /media/0/0", auth)
                    .await
                    .contains("405 Method Not Allowed")
            );
            service.stop(false).await;
            service.stop(false).await;
            assert!(!summary(&service).await.running);
            assert!(TcpStream::connect(&host).await.is_err());
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let host = listener.local_addr().unwrap().to_string();
            let free = Arc::new(Share {
                host: host.clone(),
                library: share.library.clone(),
                password: None,
                token: "unused".into(),
                activity: Mutex::default(),
            });
            let task =
                tokio::spawn(async move { serve(&listener, &free, &mut JoinSet::new()).await });
            assert!(fetch(&host, "GET /api/works", "").await.contains("Sky"));
            assert!(
                fetch(&host, "GET /media/0/0", "")
                    .await
                    .ends_with("picture")
            );
            task.abort();
        });
}

#[test]
fn cancel_start_and_shutdown_prevent_late_restore() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let service = Remote::default();
            let cancel = Arc::new(AtomicBool::new(false));
            service.control.lock().await.starting = Some(cancel.clone());
            service.start_saved(false).await.unwrap();
            assert!(summary(&service).await.starting);
            service.stop(false).await;
            assert!(cancel.load(Ordering::Acquire));
            service.start_saved(true).await.unwrap();
            assert_eq!(summary(&service).await, RemoteSummary::default());
            service.stop(true).await;
            service.start_saved(false).await.unwrap();
            assert_eq!(summary(&service).await, RemoteSummary::default());
        });
}

#[test]
fn unconfirmed_access_fails_before_loading() {
    assert!(Config::default().validate().is_err());
}

#[test]
fn switch_invalidates_saved_share_even_on_return_to_same_folder(){
    let original=Config{root:"A".into(),startup:true,open_confirmed:true,..Config::default()};
    assert!(original.clone().restrict_to(None).startup);
    let switched=original.restrict_to(Some(uuid::Uuid::from_u128(7)));
    assert!(!switched.startup && !switched.open_confirmed && switched.root.is_empty());
}
