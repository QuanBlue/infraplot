//! The certificate on the server behind a proxy. DNS leads to the proxy, so the server is reached at
//! its own address while the handshake still asks for the domain. Nothing else is sent to it.
use super::{Certificate, connect, web};
use crate::{
    alerts::allowed_address,
    error::{ApiError, ApiResult, text},
    ipam,
};
use rustls::pki_types::ServerName;
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};

/// The address belongs to the proxy itself, so its certificate would be the wrong one again.
const PROXY: i16 = 17;

pub(super) type Reading = (i16, Option<Certificate>);

/// https://www.cloudflare.com/ips
fn is_cloudflare(ip: IpAddr) -> bool {
    const V4: [([u8; 4], u32); 15] = [
        ([173, 245, 48, 0], 20),
        ([103, 21, 244, 0], 22),
        ([103, 22, 200, 0], 22),
        ([103, 31, 4, 0], 22),
        ([141, 101, 64, 0], 18),
        ([108, 162, 192, 0], 18),
        ([190, 93, 240, 0], 20),
        ([188, 114, 96, 0], 20),
        ([197, 234, 240, 0], 22),
        ([198, 41, 128, 0], 17),
        ([162, 158, 0, 0], 15),
        ([104, 16, 0, 0], 13),
        ([104, 24, 0, 0], 14),
        ([172, 64, 0, 0], 13),
        ([131, 0, 72, 0], 22),
    ];
    match ip.to_canonical() {
        IpAddr::V4(ip) => V4
            .iter()
            .any(|(net, bits)| (u32::from(ip) ^ u32::from_be_bytes(*net)).leading_zeros() >= *bits),
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            matches!(
                (a, b),
                (0x2400, 0xcb00)
                    | (0x2606, 0x4700)
                    | (0x2803, 0xf800)
                    | (0x2405, 0xb500 | 0x8100)
                    | (0x2c0f, 0xf248)
                    | (0x2a06, 0x98c0..=0x98c7)
            )
        }
    }
}

/// "host", "host:port", "[v6]:port" or a bare IPv6 address.
fn split(value: &str) -> Option<(String, Option<u16>)> {
    if let Ok(ip) = value.parse::<IpAddr>() {
        return Some((ip.to_canonical().to_string(), None));
    }
    if let Ok(address) = value.parse::<SocketAddr>() {
        return Some((address.ip().to_canonical().to_string(), Some(address.port())));
    }
    let (host, port) = match value.rsplit_once(':') {
        Some((host, port)) => (host, Some(port.parse().ok()?)),
        None => (value, None),
    };
    Some((ipam::check_hostname("origin", host, false).ok()?, port))
}

/// Checks an address someone typed. Empty means none.
pub(super) fn clean(value: &str) -> ApiResult<Option<String>> {
    let value = text("origin", value, 0, 260)?;
    if value.is_empty() {
        return Ok(None);
    }
    let (host, port) = split(&value).filter(|(_, port)| *port != Some(0)).ok_or_else(|| {
        ApiError::invalid(
            "origin",
            "Địa chỉ gốc phải là IP hoặc tên máy, có thể kèm cổng (vd: 10.20.0.5 hoặc 10.20.0.5:8443).",
        )
    })?;
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_cloudflare(ip) {
            return Err(ApiError::invalid(
                "origin",
                "Đây là IP của Cloudflare. Hãy nhập IP của server phía sau.",
            ));
        }
        if !allowed_address(ip) {
            return Err(ApiError::invalid(
                "origin",
                "InfraPlot không được kết nối tới địa chỉ này.",
            ));
        }
    }
    Ok(Some(match port {
        Some(port) if host.contains(':') => format!("[{host}]:{port}"),
        Some(port) => format!("{host}:{port}"),
        None => host,
    }))
}

/// Where the certificate is read: the typed address, or else the record's target if it is an IP
/// address. A target name is not followed on its own, because it often leads to another proxy.
pub(super) fn place(typed: Option<&str>, target: &str, port: Option<i32>) -> Option<(String, u16)> {
    let (host, own) = match typed {
        Some(typed) => split(typed)?,
        None => (target.trim().parse::<IpAddr>().ok()?.to_canonical().to_string(), None),
    };
    // A site watched on port 80 still has its certificate on the standard port.
    let port = port.and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 80);
    Some((host, own.or(port).unwrap_or(443)))
}

/// Reads the certificate for `name` at the origin. Its issuer may be unknown: the origin CA of
/// Cloudflare is, and so are most self-signed ones.
pub(super) async fn read(name: &str, (host, port): (String, u16)) -> Reading {
    let work = async {
        let Ok(name) = ServerName::try_from(name.to_owned()) else { return (7, None) };
        match web::resolve(&host, port).await {
            Ok(addresses) if addresses.iter().any(|a| is_cloudflare(a.ip())) => (PROXY, None),
            Ok(addresses) => connect(&addresses, name).await,
            Err(reason) => (reason, None),
        }
    };
    match tokio::time::timeout(Duration::from_secs(8), work).await.unwrap_or((6, None)) {
        // The certificate of another site says nothing about this one.
        (3, _) => (3, None),
        (reason @ (1 | 2), cert) => (reason, cert),
        (_, Some(cert)) => (0, Some(cert)),
        failed => failed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        for (typed, saved) in [
            ("", None),
            (" 10.0.0.5 ", Some("10.0.0.5")),
            ("10.0.0.5:8443", Some("10.0.0.5:8443")),
            ("LB.example.com:444", Some("lb.example.com:444")),
            ("2001:db8::5", Some("2001:db8::5")),
            ("[2001:db8::5]:8443", Some("[2001:db8::5]:8443")),
        ] {
            assert_eq!(clean(typed).unwrap().as_deref(), saved, "{typed}");
        }
        for typed in [
            "https://10.0.0.5",
            "10.0.0.5:0",
            "10.0.0.5:99999",
            "server",
            "127.0.0.1",
            "169.254.169.254",
            "104.16.1.1",
            "[2606:4700::1]:443",
        ] {
            assert!(clean(typed).is_err(), "{typed}");
        }
        let at = |typed, target, port| place(typed, target, port).map(|(h, p)| format!("{h} {p}"));
        assert_eq!(at(None, "10.0.0.5", None).as_deref(), Some("10.0.0.5 443"));
        assert_eq!(at(None, "10.0.0.5", Some(8443)).as_deref(), Some("10.0.0.5 8443"));
        assert_eq!(at(None, "10.0.0.5", Some(80)).as_deref(), Some("10.0.0.5 443"));
        assert_eq!(
            at(Some("[2001:db8::5]:444"), "10.0.0.5", None).as_deref(),
            Some("2001:db8::5 444")
        );
        assert_eq!(at(None, "other.example.com", None), None);
    }

    #[test]
    fn proxy_ranges() {
        for ip in ["104.16.0.0", "104.27.255.255", "162.159.1.1", "131.0.75.255", "2a06:98c7::1"] {
            assert!(is_cloudflare(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["104.15.255.255", "104.28.0.0", "10.0.0.1", "131.0.76.0", "2a06:98c8::1"] {
            assert!(!is_cloudflare(ip.parse().unwrap()), "{ip}");
        }
    }
}
