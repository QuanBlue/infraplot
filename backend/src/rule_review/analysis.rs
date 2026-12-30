//! Turns free-text ports and addresses into comparable ranges, then judges exposure.
use std::{collections::HashMap, net::IpAddr};
use uuid::Uuid;

/// At least this many ports open to everyone is reported as a wide range.
const WIDE: u32 = 1024;

// The one list of sensitive ports: service, port, transport, severity.
// critical: commonly runs without a login, or sends it in clear text.
// high:     remote access, databases and control planes that do ask for a login.
// medium:   often an admin page, but just as often an ordinary web app.
const SERVICES: &[(&str, u16, Transport, &str)] = &[
    ("Telnet", 23, Tcp, "critical"),
    ("Docker API", 2375, Tcp, "critical"),
    ("Kubelet read-only", 10255, Tcp, "critical"),
    ("etcd", 2379, Tcp, "critical"),
    ("ZooKeeper", 2181, Tcp, "critical"),
    ("Kafka", 9092, Tcp, "critical"),
    ("Redis", 6379, Tcp, "critical"),
    ("Memcached", 11211, Both, "critical"),
    ("Elasticsearch", 9200, Tcp, "critical"),
    ("Elasticsearch", 9300, Tcp, "critical"),
    ("SSH", 22, Tcp, "high"),
    ("RDP", 3389, Both, "high"),
    ("VNC", 5900, Tcp, "high"),
    ("WinRM", 5985, Tcp, "high"),
    ("WinRM", 5986, Tcp, "high"),
    ("NetBIOS", 139, Tcp, "high"),
    ("SMB", 445, Tcp, "high"),
    ("SQL Server", 1433, Tcp, "high"),
    ("Oracle", 1521, Tcp, "high"),
    ("MySQL", 3306, Tcp, "high"),
    ("PostgreSQL", 5432, Tcp, "high"),
    ("MongoDB", 27017, Tcp, "high"),
    ("Cassandra", 9042, Tcp, "high"),
    ("RabbitMQ", 5672, Tcp, "high"),
    ("RabbitMQ admin", 15672, Tcp, "high"),
    ("Docker API (TLS)", 2376, Tcp, "high"),
    ("Kubernetes API", 6443, Tcp, "high"),
    ("Kubelet", 10250, Tcp, "high"),
    ("Kibana", 5601, Tcp, "high"),
    ("Prometheus", 9090, Tcp, "high"),
    ("Proxmox", 8006, Tcp, "high"),
    ("Webmin", 10000, Tcp, "high"),
    ("Grafana", 3000, Tcp, "medium"),
    ("Admin UI", 8080, Tcp, "medium"),
    ("Admin UI", 8443, Tcp, "medium"),
];
use Transport::{Both, Tcp};
#[derive(PartialEq)]
enum Transport {
    Tcp,
    Both,
}

const WORLD4: Span = Span::V4(0, u32::MAX as u128);
const WORLD6: Span = Span::V6(0, u128::MAX);

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(super) enum Span {
    V4(u128, u128),
    V6(u128, u128),
    Group(Uuid),
}
impl Span {
    /// One IP, a CIDR (host bits are ignored) or a "first-last" range.
    pub fn network(s: &str) -> Option<Self> {
        let number = |s: &str| {
            Some(match s.trim().parse::<IpAddr>().ok()? {
                IpAddr::V4(a) => (u128::from(u32::from(a)), 32),
                IpAddr::V6(a) => (u128::from(a), 128),
            })
        };
        let build = |bits, a, b| if bits == 32 { Self::V4(a, b) } else { Self::V6(a, b) };
        if let Some((a, b)) = s.split_once('-') {
            let ((a, bits), (b, other)) = (number(a)?, number(b)?);
            return (bits == other && a <= b).then(|| build(bits, a, b));
        }
        let (ip, prefix) = s.split_once('/').map_or((s, None), |(ip, n)| (ip, Some(n)));
        let (v, bits) = number(ip)?;
        let n = prefix.map_or(Some(bits), |n| n.trim().parse::<u32>().ok())?;
        if n > bits {
            return None;
        }
        let mask = if n == bits { 0 } else { u128::MAX >> (128 - bits + n) };
        Some(build(bits, v & !mask, v | mask))
    }
    pub fn contains(&self, inner: &Self) -> bool {
        match (self, inner) {
            (Self::V4(a, b), Self::V4(c, d)) | (Self::V6(a, b), Self::V6(c, d)) => a <= c && b >= d,
            _ => self == inner,
        }
    }
    /// Extends this range when the next one, in sorted order, overlaps or touches it.
    fn absorb(&mut self, next: &Self) -> bool {
        match (self, next) {
            (Self::V4(_, b), Self::V4(c, d)) | (Self::V6(_, b), Self::V6(c, d))
                if *c <= b.saturating_add(1) =>
            {
                *b = (*b).max(*d);
                true
            }
            (a, b) => a == b,
        }
    }
}

#[derive(Default, Debug, PartialEq, Eq, Hash)]
pub(super) struct Traffic {
    pub from: Vec<Span>,
    pub to: Vec<Span>,
    ports: Vec<(u16, u16)>,
    pub unknown: Vec<String>,
    pub missing: Vec<String>,
}
impl Traffic {
    /// `groups` maps every lower-case way to write a recorded SG to its id. `sg` is set for
    /// Security Group rules, where a plain word can only be the name of another group.
    pub fn parse(
        source: &str,
        dest: &str,
        port: &str,
        groups: &HashMap<String, Uuid>,
        sg: bool,
    ) -> Self {
        let mut t = Self::default();
        t.from = t.addresses(source, groups, sg);
        t.to = t.addresses(dest, groups, sg);
        t.parse_ports(port);
        t.unknown.sort();
        t.missing.sort();
        t
    }
    pub fn unreadable(raw: String) -> Self {
        Self { unknown: vec![raw], ..Self::default() }
    }
    fn addresses(&mut self, raw: &str, groups: &HashMap<String, Uuid>, sg: bool) -> Vec<Span> {
        let raw = raw.trim().to_lowercase();
        if raw.is_empty() {
            return vec![WORLD4, WORLD6];
        }
        // The whole value first: a group name may contain a comma.
        if let Some(id) = groups.get(&raw) {
            return vec![Span::Group(*id)];
        }
        let mut spans = vec![];
        for s in tokens(&raw) {
            // The firewall form saves "web-01 (10.0.0.1)", "vpc-a (10.0.0.0/16)" and "VIP 10.0.0.9".
            let labelled = s
                .strip_suffix(')')
                .and_then(|s| s.rsplit_once('('))
                .map(|(_, inner)| inner)
                .or_else(|| s.strip_prefix("vip "));
            if matches!(s, "any" | "all" | "*") {
                spans.extend([WORLD4, WORLD6])
            } else if let Some(ip) = Span::network(s) {
                spans.push(ip)
            } else if let Some(id) = groups.get(s) {
                spans.push(Span::Group(*id))
            } else if let Some(ip) = labelled.and_then(Span::network) {
                spans.push(ip)
            } else if s.starts_with("sg-")
                || s.contains("(sg-")
                || Uuid::parse_str(labelled.unwrap_or(s)).is_ok()
                || (sg
                    && !s.starts_with("pl-")
                    && !s.contains(['/', ':', '.'])
                    && s.chars().any(char::is_alphabetic))
            {
                self.missing.push(s.into())
            } else {
                self.unknown.push(s.into())
            }
        }
        if raw.chars().all(|c| c == ',' || c.is_whitespace()) {
            self.unknown.push(raw)
        }
        merge(spans, Span::absorb)
    }
    fn parse_ports(&mut self, raw: &str) {
        let raw = raw.trim().to_lowercase();
        if raw.is_empty() {
            self.ports = vec![(1, u16::MAX)];
            return;
        }
        let mut ports = vec![];
        for token in tokens(&raw) {
            if matches!(token, "any" | "all" | "*") {
                ports.push((1, u16::MAX));
                continue;
            }
            let (a, b) = token.split_once('-').unwrap_or((token, token));
            match (a.trim().parse::<u16>(), b.trim().parse::<u16>()) {
                (Ok(a), Ok(b)) if a <= b && (a > 0 || b == u16::MAX) => ports.push((a.max(1), b)),
                _ => self.unknown.push(token.into()),
            }
        }
        if ports.is_empty() && self.unknown.is_empty() {
            self.unknown.push(raw)
        }
        self.ports = merge(ports, |last, next| {
            let touches = next.0 <= last.1.saturating_add(1);
            if touches {
                last.1 = last.1.max(next.1)
            }
            touches
        });
    }
    /// Every part was understood and every group is recorded.
    pub fn valid(&self) -> bool {
        self.unknown.is_empty() && self.missing.is_empty()
    }
    /// Ranges are merged, so one outer range must hold each inner range.
    pub fn covers(&self, inner: &Self) -> bool {
        let within = |outer: &[Span], inner: &[Span]| {
            inner.iter().all(|s| outer.iter().any(|o| o.contains(s)))
        };
        inner.ports.iter().all(|(c, d)| self.ports.iter().any(|(a, b)| a <= c && b >= d))
            && within(&self.from, &inner.from)
            && within(&self.to, &inner.to)
    }
    /// At most one exposure per rule: the wide range, or the sensitive ports it opens.
    pub fn exposure(
        &self,
        direction: &str,
        action: &str,
        proto: &str,
    ) -> Option<(&'static str, &'static str, String)> {
        if direction != "inbound"
            || action != "allow"
            || !self.from.iter().any(|s| *s == WORLD4 || *s == WORLD6)
            || !matches!(proto, "tcp" | "udp" | "any" | "tcp/udp")
        {
            return None;
        }
        let hits: Vec<_> = SERVICES
            .iter()
            .filter(|(_, port, transport, _)| {
                (proto != "udp" || *transport == Both)
                    && self.ports.iter().any(|(a, b)| a <= port && port <= b)
            })
            .collect();
        let count: u32 = self.ports.iter().map(|(a, b)| u32::from(b - a) + 1).sum();
        if count >= WIDE {
            // Opening a critical port among many others is no safer than opening it alone.
            let critical = hits.iter().any(|hit| hit.3 == "critical");
            return Some(("wide", if critical { "critical" } else { "high" }, count.to_string()));
        }
        let severity = ["critical", "high", "medium"]
            .into_iter()
            .find(|level| hits.iter().any(|hit| hit.3 == *level))?;
        let names: Vec<_> =
            hits.iter().map(|(name, port, ..)| format!("{name} ({port})")).collect();
        Some(("sensitive", severity, names.join(", ")))
    }
}

/// Saved lists may end with a comma, as in "80, 443,".
fn tokens(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(',').map(str::trim).filter(|s| !s.is_empty())
}

fn merge<T: Ord>(mut items: Vec<T>, absorb: impl Fn(&mut T, &T) -> bool) -> Vec<T> {
    items.sort();
    let mut merged: Vec<T> = vec![];
    for item in items {
        if !merged.last_mut().is_some_and(|last| absorb(last, &item)) {
            merged.push(item)
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    const WEB: Uuid = Uuid::from_u128(1);
    const ODD: Uuid = Uuid::from_u128(2);

    fn groups() -> HashMap<String, Uuid> {
        [("web", WEB), ("sg-1", WEB), ("web (sg-1)", WEB), ("web, api", ODD)]
            .map(|(name, id)| (name.to_owned(), id))
            .into()
    }
    fn sg(source: &str, port: &str) -> Traffic {
        Traffic::parse(source, "any", port, &groups(), true)
    }
    fn fw(source: &str, dest: &str, port: &str) -> Traffic {
        Traffic::parse(source, dest, port, &groups(), false)
    }

    #[test]
    fn ports_are_normalized() {
        let all = vec![(1, 65535)];
        for (raw, want) in [
            ("", all.clone()),
            ("  ", all.clone()),
            ("All", all.clone()),
            ("ANY", all.clone()),
            ("*", all.clone()),
            ("0-65535", all.clone()),
            ("1-65535", all.clone()),
            ("443, any", all),
            ("22", vec![(22, 22)]),
            ("22-22", vec![(22, 22)]),
            (" 22 - 25 ", vec![(22, 25)]),
            ("443,80", vec![(80, 80), (443, 443)]),
            ("80, 443,", vec![(80, 80), (443, 443)]),
            ("80,81,82-90,85", vec![(80, 90)]),
            ("65535", vec![(65535, 65535)]),
        ] {
            let t = sg("10.0.0.1", raw);
            assert_eq!(t.ports, want, "{raw:?}");
            assert!(t.valid(), "{raw:?} {:?}", t.unknown);
        }
        for raw in ["ssh", "0", "90-80", "70000", "22/tcp", "1-2-3", "-1", ",", "22;80"] {
            let t = sg("0.0.0.0/0", raw);
            assert!(!t.unknown.is_empty(), "{raw:?} must be reported");
        }
        // The readable half still counts.
        let mixed = sg("0.0.0.0/0", "22, ssh");
        assert_eq!(
            (mixed.ports.clone(), mixed.unknown.clone()),
            (vec![(22, 22)], vec!["ssh".into()])
        );
        assert!(mixed.exposure("inbound", "allow", "tcp").is_some());
    }

    #[test]
    fn addresses_are_normalized() {
        let v4 = |a: [u8; 4], b: [u8; 4]| {
            Span::V4(u32::from_be_bytes(a).into(), u32::from_be_bytes(b).into())
        };
        let any = vec![WORLD4, WORLD6];
        for (raw, want) in [
            ("", any.clone()),
            ("Any", any.clone()),
            ("*", any.clone()),
            ("::/0, 0.0.0.0/0", any),
            ("0.0.0.0/0", vec![WORLD4]),
            ("Any (0.0.0.0/0)", vec![WORLD4]),
            ("0.0.0.0/1, 128.0.0.0/1", vec![WORLD4]),
            ("::/1,8000::/1", vec![WORLD6]),
            ("10.0.0.1", vec![v4([10, 0, 0, 1], [10, 0, 0, 1])]),
            ("10.0.0.1/32", vec![v4([10, 0, 0, 1], [10, 0, 0, 1])]),
            ("10.0.0.9/24", vec![v4([10, 0, 0, 0], [10, 0, 0, 255])]),
            ("10.0.0.0/25, 10.0.0.128/25", vec![v4([10, 0, 0, 0], [10, 0, 0, 255])]),
            ("10.0.0.5-10.0.0.7", vec![v4([10, 0, 0, 5], [10, 0, 0, 7])]),
            ("web-01 (10.0.0.1)", vec![v4([10, 0, 0, 1], [10, 0, 0, 1])]),
            ("vpc-a (10.0.0.0/24)", vec![v4([10, 0, 0, 0], [10, 0, 0, 255])]),
            ("VIP 10.0.0.1", vec![v4([10, 0, 0, 1], [10, 0, 0, 1])]),
            ("2001:db8::1/128", vec![Span::network("2001:DB8::1").unwrap()]),
            ("WEB", vec![Span::Group(WEB)]),
            ("sg-1", vec![Span::Group(WEB)]),
            ("Web (SG-1)", vec![Span::Group(WEB)]),
            ("web, sg-1", vec![Span::Group(WEB)]),
            ("Web, API", vec![Span::Group(ODD)]),
        ] {
            let t = fw(raw, "10.0.0.1", "443");
            assert_eq!(t.from, want, "{raw:?}");
            assert!(t.valid(), "{raw:?} {t:?}");
        }
        for raw in
            ["10.0.0.1/33", "10.0.0", "10.0.0.9-10.0.0.1", "10.0.0.1-::1", "a.example.com", ","]
        {
            for t in [fw(raw, "any", "443"), sg(raw, "443")] {
                assert!(!t.unknown.is_empty() && t.missing.is_empty(), "{raw:?} {t:?}");
            }
        }
        // A bare word names a group in an SG rule. In a firewall record it may be a zone.
        assert_eq!(sg("old-db", "443").missing, ["old-db"]);
        assert_eq!(fw("DMZ", "any", "443").unknown, ["dmz"]);
        for raw in ["sg-gone", "db (sg-gone)", "7b1c8a52-6a3f-4a53-9a57-0c7a3d3b8d11"] {
            assert_eq!(fw(raw, "any", "443").missing.len(), 1, "{raw}");
            assert_eq!(sg(raw, "443").missing.len(), 1, "{raw}");
        }
        assert_eq!(sg("pl-6da54004", "443").unknown, ["pl-6da54004"]);
    }

    #[test]
    fn exposure_is_reported_once_with_the_right_severity() {
        for (source, port, proto, want) in [
            ("0.0.0.0/0", "22", "tcp", Some(("sensitive", "high", "SSH (22)"))),
            ("", "22", "tcp", Some(("sensitive", "high", "SSH (22)"))),
            ("::/0", "3389", "udp", Some(("sensitive", "high", "RDP (3389)"))),
            ("10.0.0.1, 0.0.0.0/0", "6379", "tcp", Some(("sensitive", "critical", "Redis (6379)"))),
            ("any", "22,23", "tcp", Some(("sensitive", "critical", "Telnet (23), SSH (22)"))),
            ("any", "3306", "any", Some(("sensitive", "high", "MySQL (3306)"))),
            ("any", "8080", "tcp/udp", Some(("sensitive", "medium", "Admin UI (8080)"))),
            ("any", "", "tcp", Some(("wide", "critical", "65535"))),
            ("any", "20-1100", "udp", Some(("wide", "high", "1081"))),
            ("any", "30000-32767", "tcp", Some(("wide", "high", "2768"))),
            ("any", "1-512, 1000-1511", "tcp", Some(("wide", "critical", "1024"))),
            // Not findings.
            ("0.0.0.0/0", "80", "tcp", None),
            ("0.0.0.0/0", "80, 443", "tcp", None),
            ("::/0", "443", "tcp", None),
            ("any", "22", "udp", None),
            ("any", "", "icmp", None),
            ("10.0.0.0/8", "", "tcp", None),
            ("fd00::/8", "22", "tcp", None),
            ("web", "22", "tcp", None),
            ("sg-gone", "22", "tcp", None),
        ] {
            let got = sg(source, port).exposure("inbound", "allow", proto);
            let got =
                got.as_ref().map(|(kind, severity, detail)| (*kind, *severity, detail.as_str()));
            assert_eq!(got, want, "{source:?} {port:?} {proto}");
        }
        let open = sg("any", "all");
        assert_eq!(open.exposure("outbound", "allow", "any"), None);
        assert_eq!(open.exposure("internal", "allow", "any"), None);
        assert_eq!(open.exposure("inbound", "deny", "any"), None);
    }

    #[test]
    fn coverage_needs_every_part_inside() {
        for (wide, narrow, want) in [
            (("0.0.0.0/0", "20-30"), ("10.0.0.1", "22"), true),
            (("any", "all"), ("::1", "22, 443"), true),
            (("10.0.0.0/8, 192.168.0.0/16", "22"), ("192.168.1.0/24", "22"), true),
            (("10.0.0.0/24", "22"), ("10.0.0.0/23", "22"), false),
            (("10.0.0.0/24", "22"), ("10.0.0.1", "22, 80"), false),
            (("0.0.0.0/0", "22"), ("::1", "22"), false),
            // A group's members are not known, so no network range covers it.
            (("0.0.0.0/0", "22"), ("web", "22"), false),
            (("web", "all"), ("web (sg-1)", "22"), true),
        ] {
            assert_eq!(
                sg(wide.0, wide.1).covers(&sg(narrow.0, narrow.1)),
                want,
                "{wide:?} {narrow:?}"
            );
        }
        assert_eq!(sg("10.0.0.1", "22"), sg("10.0.0.1/32", "22-22"));
        assert!(!fw("any", "10.0.0.1", "22").covers(&fw("any", "10.0.0.2", "22")));
    }
}
