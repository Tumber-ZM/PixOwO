use super::*;

#[derive(Clone, serde::Serialize, Debug, PartialEq)]
pub struct Adapter {
    pub id: String,
    pub name: String,
    pub ip: Ipv4Addr,
    pub auto: bool,
    #[serde(skip)]
    pub metric: u32,
}

pub fn choose<'a>(items: &'a [Adapter], id: &str) -> Option<&'a Adapter> {
    items
        .iter()
        .filter(|a| if id.is_empty() { a.auto } else { a.id == id })
        .min_by_key(|a| (a.metric, a.ip))
}

pub fn tailscale(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 100 && (64..128).contains(&b)
}

#[cfg(windows)]
pub fn adapters() -> Vec<Adapter> {
    use windows_sys::Win32::{
        Foundation::ERROR_BUFFER_OVERFLOW,
        NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
        Networking::WinSock::{AF_INET, IpDadStatePreferred, SOCKADDR_IN},
    };
    let mut size = 16384u32;
    for _ in 0..3 {
        // Keep storage aligned for the adapter records and alive while following their pointers.
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let mut ptr = buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: GetAdaptersAddresses writes at most size bytes. All linked records
        // and terminated strings are read only on success, before buf is dropped.
        unsafe {
            let rc = GetAdaptersAddresses(
                AF_INET as u32,
                GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                std::ptr::null(),
                ptr,
                &mut size,
            );
            if rc == ERROR_BUFFER_OVERFLOW {
                continue;
            }
            if rc != 0 {
                return vec![];
            }
            let mut out = Vec::new();
            while let Some(a) = ptr.as_ref() {
                ptr = a.Next;
                if a.OperStatus != IfOperStatusUp || a.AdapterName.is_null() {
                    continue;
                }
                let wide = |p: *const u16| {
                    if p.is_null() {
                        return String::new();
                    }
                    let mut len = 0;
                    while *p.add(len) != 0 {
                        len += 1;
                    }
                    String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
                };
                let name = wide(a.FriendlyName);
                let desc = format!("{} {}", name, wide(a.Description)).to_lowercase();
                let virtual_nic = [
                    "virtual",
                    "vmware",
                    "hyper-v",
                    "vethernet",
                    "tailscale",
                    "clash",
                    "tun",
                    "vpn",
                    "mihomo",
                    "wsl",
                    "zerotier",
                    "wireguard",
                    "docker",
                    "loopback",
                    "虚拟",
                ]
                .iter()
                .any(|s| desc.contains(s));
                let id = std::ffi::CStr::from_ptr(a.AdapterName.cast())
                    .to_string_lossy()
                    .into_owned();
                let mut addr = a.FirstUnicastAddress;
                while let Some(u) = addr.as_ref() {
                    addr = u.Next;
                    if u.DadState != IpDadStatePreferred
                        || u.Address.lpSockaddr.is_null()
                        || u.Address.iSockaddrLength < size_of::<SOCKADDR_IN>() as i32
                    {
                        continue;
                    }
                    let s = &*u.Address.lpSockaddr.cast::<SOCKADDR_IN>();
                    if s.sin_family != AF_INET {
                        continue;
                    }
                    let ip = Ipv4Addr::from(s.sin_addr.S_un.S_addr.to_ne_bytes());
                    if !ip.is_private() && !(tailscale(ip) && desc.contains("tailscale")) {
                        continue;
                    }
                    out.push(Adapter {
                        id: id.clone(),
                        name: name.clone(),
                        ip,
                        auto: ip.is_private() && !virtual_nic && matches!(a.IfType, 6 | 71),
                        metric: a.Ipv4Metric,
                    });
                }
            }
            out.sort_by_key(|a| (!a.auto, a.metric, a.ip));
            out.dedup_by(|a, b| a.id == b.id);
            return out;
        }
    }
    vec![]
}

#[cfg(not(windows))]
pub fn adapters() -> Vec<Adapter> {
    // A UDP connect selects a route without sending a datagram.
    let Some(ip) = std::net::UdpSocket::bind("0.0.0.0:0").ok().and_then(|s| {
        s.connect("192.0.2.1:80").ok()?;
        match s.local_addr().ok()?.ip() {
            std::net::IpAddr::V4(v) if v.is_private() => Some(v),
            _ => None,
        }
    }) else {
        return vec![];
    };
    vec![Adapter {
        id: "default".into(),
        name: "默认网络".into(),
        ip,
        auto: true,
        metric: 0,
    }]
}

pub async fn bind(ip: Ipv4Addr, port: u16) -> AppResult<TcpListener> {
    for n in port..=port.saturating_add(99) {
        match TcpListener::bind((ip, n)).await {
            Ok(l) => return Ok(l),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
                ) =>
            {
                continue;
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err(AppError::invalid("找不到可用端口，请更换起始端口"))
}
