use super::*;
use std::io::{self, SeekFrom};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};

const PAGE: &str = include_str!("index.html");
const JS: &str = include_str!("viewer.js");
async fn headers(
    out: &mut (impl AsyncWrite + Unpin),
    status: &str,
    kind: &str,
    size: u64,
    extra: &str,
) -> io::Result<()> {
    out.write_all(format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {size}\r\nContent-Type: {kind}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCross-Origin-Resource-Policy: same-origin\r\nContent-Security-Policy: default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'\r\n{extra}\r\n").as_bytes()).await
}

async fn send(
    out: &mut (impl AsyncWrite + Unpin),
    status: &str,
    kind: &str,
    data: &str,
) -> io::Result<()> {
    headers(out, status, kind, data.len() as u64, "").await?;
    out.write_all(data.as_bytes()).await
}

async fn request(stream: &mut (impl AsyncRead + Unpin)) -> io::Result<Vec<u8>> {
    let mut buf = vec![0; 8192];
    let mut used = 0;
    while used < buf.len() {
        let n = stream.read(&mut buf[used..]).await?;
        if n == 0 {
            break;
        }
        let start = used.saturating_sub(3);
        used += n;
        if buf[start..used].windows(4).any(|w| w == b"\r\n\r\n") {
            buf.truncate(used);
            return Ok(buf);
        }
    }
    Err(io::ErrorKind::InvalidData.into())
}

pub(super) async fn handle(
    io: &mut (impl AsyncRead + AsyncWrite + Unpin),
    share: &Arc<Share>,
    peer: Ipv4Addr,
) -> io::Result<()> {
    let raw = timeout(Duration::from_secs(8), request(io))
        .await
        .map_err(|_| io::ErrorKind::TimedOut)??;
    let mut slots = [httparse::EMPTY_HEADER; 48];
    let mut req = httparse::Request::new(&mut slots);
    if !matches!(req.parse(&raw),Ok(httparse::Status::Complete(n)) if n==raw.len()) {
        return send(io, "400 Bad Request", "text/plain", "").await;
    }
    let header = |key: &str| {
        req.headers
            .iter()
            .find(|h| h.name.eq_ignore_ascii_case(key))
            .and_then(|h| std::str::from_utf8(h.value).ok())
    };
    if header("host") != Some(share.host.as_str())
        || header("transfer-encoding").is_some()
        || header("sec-fetch-site").is_some_and(|s| s != "same-origin" && s != "none")
    {
        return send(io, "403 Forbidden", "text/plain", "").await;
    }
    let target = req.path.unwrap_or("");
    let cookie = "pixowo_session";
    if req.method == Some("POST") && target == "/login" {
        if header("origin") != Some(format!("http://{}", share.host).as_str()) {
            return send(io, "403 Forbidden", "text/plain", "").await;
        }
        let matches = header("x-password")
            .filter(|s| s.len() <= 1536)
            .is_some_and(|encoded| {
                let Ok(url) = reqwest::Url::parse(&format!("http://localhost/?p={encoded}")) else {
                    return false;
                };
                let Some((_, value)) = url.query_pairs().next() else {
                    return false;
                };
                share
                    .password
                    .as_ref()
                    .is_some_and(|secret| secret.as_slice() == value.as_bytes())
            });
        let ok = {
            let mut activity = share.activity.lock().unwrap();
            if let Some(ticket) = header("x-ticket") {
                share.password.is_some() && activity.redeem(ticket)
            } else {
                activity.login(peer, matches)
            }
        };
        if !ok {
            return send(io, "403 Forbidden", "text/plain", "").await;
        }
        return headers(
            io,
            "204 No Content",
            "text/plain",
            0,
            &format!(
                "Set-Cookie: {cookie}={}; Path=/; HttpOnly; SameSite=Strict\r\n",
                share.token
            ),
        )
        .await;
    }
    if req.method != Some("GET") {
        return send(io, "405 Method Not Allowed", "text/plain", "").await;
    }
    match target {
        "/" => return send(io, "200 OK", "text/html; charset=utf-8", PAGE).await,
        "/viewer.js" => return send(io, "200 OK", "text/javascript; charset=utf-8", JS).await,

        _ => (),
    }
    let valid = header("cookie").is_some_and(|v| {
        v.split(';')
            .any(|part| part.trim().split_once('=') == Some((cookie, share.token.as_str())))
    });
    if share.password.is_some() && !valid {
        return send(io, "401 Unauthorized", "text/plain", "").await;
    }
    {
        let mut activity = share.activity.lock().unwrap();
        activity.active();
        activity.peers.insert(peer, Instant::now());
    }
    if target == "/api/heartbeat" {
        return headers(io, "204 No Content", "text/plain", 0, "").await;
    }
    let (path, _) = target.split_once('?').unwrap_or((target, ""));
    let parts: Vec<_> = path.split('/').collect();
    let json = match parts.as_slice() {
        ["", "api", "works"] => {
            let url = reqwest::Url::parse(&format!("http://localhost{target}"))
                .map_err(|_| io::ErrorKind::InvalidInput)?;
            let mut page = 0;
            let mut query = String::new();
            for (k, v) in url.query_pairs() {
                match k.as_ref() {
                    "page" => page = v.parse().unwrap_or(0),
                    "q" => query = v.chars().take(100).collect(),
                    _ => (),
                }
            }
            let s = share.clone();
            Some(tokio::task::spawn_blocking(move || s.library.list(page, &query)).await?)
        }
        ["", "api", "works", key] => key.parse().ok().and_then(|k| share.library.detail(k)),
        ["", "media", key, p] => {
            let page = if *p == "cover" {
                None
            } else {
                Some(p.parse().unwrap_or(usize::MAX))
            };
            let key = key.parse().unwrap_or(usize::MAX);
            let s = share.clone();
            if let Some((path, kind)) =
                tokio::task::spawn_blocking(move || s.library.media(key, page)).await?
            {
                if let Ok(mut file) = tokio::fs::File::open(path).await {
                    let size = file.metadata().await?.len();
                    let (status, len, extra) = if let Some(range) = header("range") {
                        let ranges = http_range::HttpRange::parse(range, size).unwrap_or_default();
                        if ranges.len() != 1 || ranges[0].length == 0 {
                            return headers(
                                io,
                                "416 Range Not Satisfiable",
                                "text/plain",
                                0,
                                &format!("Content-Range: bytes */{size}\r\n"),
                            )
                            .await;
                        }
                        let r = ranges[0];
                        file.seek(SeekFrom::Start(r.start)).await?;
                        (
                            "206 Partial Content",
                            r.length,
                            format!(
                                "Content-Range: bytes {}-{}/{size}\r\n",
                                r.start,
                                r.start + r.length - 1
                            ),
                        )
                    } else {
                        ("200 OK", size, String::new())
                    };
                    headers(
                        io,
                        status,
                        kind,
                        len,
                        &format!("Accept-Ranges: bytes\r\n{extra}"),
                    )
                    .await?;
                    tokio::io::copy(&mut file.take(len), io).await?;
                    return Ok(());
                }
            }
            None
        }
        _ => None,
    };
    match json {
        Some(data) => send(io, "200 OK", "application/json", &data.to_string()).await,
        None => send(io, "404 Not Found", "text/plain", "").await,
    }
}
