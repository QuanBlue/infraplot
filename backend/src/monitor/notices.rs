//! Turns recorded events into messages, each event in exactly one. Delivery lives in `mail`.
use crate::{AppState, error::ApiResult};
use chrono::{DateTime, Duration, Utc};
use sqlx::{PgConnection, PgPool};
use std::collections::HashSet;
use uuid::Uuid;

/// This many outages starting together point at a shared cause, such as InfraPlot's own network.
const MANY: usize = 5;
/// Wait this long before announcing an outage, so that a shared one can be recognised.
const SETTLE: Duration = Duration::minutes(2);
/// Longest wait for the other members of a shared outage or recovery.
const HOLD: Duration = Duration::minutes(15);

pub(crate) const DOWN: i16 = 1;
pub(crate) const RECOVERED: i16 = 2;

/// Machine-readable code, Vietnamese and English wording of a heartbeat reason. The HTTP status is
/// part of the wording where it says more than the reason alone.
pub(crate) fn reason(code: i16, status: Option<i16>) -> (&'static str, String, String) {
    let (key, vi, en) = match code {
        1 => ("expired", "Chứng chỉ đã hết hạn", "certificate has expired"),
        2 => ("not_yet_valid", "Chứng chỉ chưa có hiệu lực", "certificate is not valid yet"),
        3 => (
            "hostname_mismatch",
            "Chứng chỉ không khớp tên miền",
            "certificate does not match the domain",
        ),
        4 => (
            "untrusted_issuer",
            "Chứng chỉ do CA không được tin cậy cấp",
            "certificate issuer is not trusted",
        ),
        5 => ("connection_failed", "Không kết nối được tới máy chủ", "could not connect"),
        6 => ("timeout", "Máy chủ không phản hồi kịp thời gian chờ", "no answer in time"),
        7 => (
            "dns_failure",
            "Không tìm được địa chỉ của tên miền (lỗi DNS)",
            "the domain name could not be resolved",
        ),
        9 => (
            "blocked_address",
            "Tên miền trỏ tới địa chỉ InfraPlot không được phép kiểm tra",
            "the domain points to an address InfraPlot may not check",
        ),
        10 => (
            "unexpected_status",
            "Trang web trả về mã ngoài khoảng chấp nhận",
            "the website answered with an unexpected status",
        ),
        11 => (
            "keyword_missing",
            "Trang web không có nội dung cần tìm",
            "the expected text is not on the page",
        ),
        12 => {
            ("login_rejected", "Trang web từ chối đăng nhập thử", "the test sign-in was rejected")
        }
        13 => (
            "too_many_redirects",
            "Trang web chuyển hướng quá nhiều lần",
            "the website redirected too many times",
        ),
        14 => (
            "http_failure",
            "Trang web trả lời sai giao thức HTTP hoặc ngắt giữa chừng",
            "the HTTP answer was invalid or cut short",
        ),
        15 => (
            "login_stopped",
            "Đã dừng kiểm tra đăng nhập sau 3 lần bị từ chối. Hãy nhập mật khẩu mới hoặc cho chạy lại",
            "sign-in check stopped after 3 rejections, enter a new password or resume it",
        ),
        16 => (
            "login_moved",
            "Trang đăng nhập chuyển sang địa chỉ khác nên InfraPlot không gửi mật khẩu",
            "the sign-in moved to another address, so the password was not sent",
        ),
        _ => ("tls_failure", "Lỗi khi bắt tay TLS", "TLS handshake failed"),
    };
    match status {
        Some(n) => (key, format!("{vi} (HTTP {n})"), format!("{en} (HTTP {n})")),
        None => (key, vi.into(), en.into()),
    }
}

/// An outage began at some moment between the last good check and the first failed one.
#[derive(sqlx::FromRow)]
struct Outage {
    id: Uuid,
    domain_id: Uuid,
    since: DateTime<Utc>,
    occurred_at: DateTime<Utc>,
    /// Seconds between checks, at most an hour: daily checks say too little about the moment.
    spacing: i32,
    /// Failing, but not yet often enough to count as down.
    undecided: bool,
}
impl Outage {
    fn together(&self, other: &Self) -> bool {
        let start = |o: &Self| o.since - Duration::seconds(o.spacing.into());
        start(self) <= other.since && start(other) <= self.since
    }
}

/// Splits the outages that can be announced now into messages. The rest wait for a later call.
fn arrange(mut pending: Vec<Outage>, failing: &[Outage], now: DateTime<Utc>) -> Vec<Vec<Outage>> {
    let mut out = vec![];
    pending.sort_by_key(|o| (o.occurred_at, o.id));
    while !pending.is_empty() {
        let first = pending.remove(0);
        let age = now - first.occurred_at;
        let near: Vec<_> = failing.iter().filter(|o| first.together(o)).collect();
        let (mut group, rest): (Vec<_>, Vec<_>) =
            pending.into_iter().partition(|o| first.together(o));
        pending = rest;
        let domains: HashSet<_> = near
            .iter()
            .map(|o| o.domain_id)
            .chain(group.iter().map(|o| o.domain_id))
            .chain([first.domain_id])
            .collect();
        if domains.len() < MANY {
            // Not a shared outage: each one stands alone.
            pending.splice(0..0, group);
            if age >= SETTLE {
                out.push(vec![first]);
            }
        } else if age >= HOLD || (age >= SETTLE && near.iter().all(|o| !o.undecided)) {
            group.insert(0, first);
            out.push(group);
        }
    }
    out
}

async fn announce(
    db: &mut PgConnection,
    kind: i16,
    events: &[Uuid],
    down: Option<Uuid>,
) -> ApiResult<()> {
    let id = if let [only] = events { *only } else { Uuid::now_v7() };
    sqlx::query(
        "INSERT INTO tls_notices(id,kind,down_id,occurred_at)
         SELECT $1,$2,$3,min(occurred_at) FROM tls_events WHERE id=ANY($4) HAVING count(*)>0",
    )
    .bind(id)
    .bind(kind)
    .bind(down)
    .bind(events)
    .execute(&mut *db)
    .await?;
    sqlx::query("UPDATE tls_events SET notice_id=$1 WHERE id=ANY($2)")
        .bind(id)
        .bind(events)
        .execute(db)
        .await?;
    Ok(())
}

pub(crate) async fn plan(db: &PgPool) -> ApiResult<()> {
    let mut tx = db.begin().await?;
    // One planner at a time, also across instances.
    sqlx::query("SELECT pg_advisory_xact_lock(4501)").execute(&mut *tx).await?;
    let now: DateTime<Utc> =
        sqlx::query_scalar("SELECT clock_timestamp()").fetch_one(&mut *tx).await?;
    let pending: Vec<Outage> = sqlx::query_as(
        "SELECT e.id,e.domain_id,coalesce(e.since,e.occurred_at) AS since,e.occurred_at,
                least(coalesce(m.interval_seconds,300),3600) AS spacing,false AS undecided
         FROM tls_events e LEFT JOIN tls_monitors m ON m.id=e.domain_id
         WHERE e.event=1 AND e.notice_id IS NULL",
    )
    .fetch_all(&mut *tx)
    .await?;
    if !pending.is_empty() {
        let failing: Vec<Outage> = sqlx::query_as(
            "SELECT m.id,m.id AS domain_id,m.failing_since AS since,m.failing_since AS occurred_at,
                    least(m.interval_seconds,3600) AS spacing,m.healthy IS DISTINCT FROM false AS undecided
             FROM tls_monitors m JOIN domain_rows r ON r.id=m.id
             WHERE m.enabled AND NOT m.paused AND m.failing_since IS NOT NULL",
        )
        .fetch_all(&mut *tx)
        .await?;
        for group in arrange(pending, &failing, now) {
            let ids: Vec<_> = group.iter().map(|o| o.id).collect();
            announce(&mut tx, DOWN, &ids, None).await?;
        }
    }

    // A recovery waits until its outage has been planned, then for the others in the same outage.
    let recovered: Vec<(Uuid, DateTime<Utc>, Option<Uuid>)> = sqlx::query_as(
        "SELECT e.id,e.occurred_at,d.notice_id FROM tls_events e LEFT JOIN tls_events d ON d.id=e.down_id
         WHERE e.event=2 AND e.notice_id IS NULL AND (d.id IS NULL OR d.notice_id IS NOT NULL)
         ORDER BY d.notice_id,e.occurred_at",
    )
    .fetch_all(&mut *tx)
    .await?;
    for group in recovered.chunk_by(|a, b| a.2.is_some() && a.2 == b.2) {
        let (_, oldest, down) = group[0];
        let waiting: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM tls_events d JOIN tls_monitors m ON m.id=d.domain_id
                JOIN domain_rows r ON r.id=m.id
                WHERE d.notice_id=$1 AND m.enabled AND NOT m.paused
                  AND NOT EXISTS(SELECT FROM tls_events u WHERE u.down_id=d.id))",
        )
        .bind(down)
        .fetch_one(&mut *tx)
        .await?;
        if !waiting || now - oldest >= HOLD {
            let ids: Vec<_> = group.iter().map(|r| r.0).collect();
            announce(&mut tx, RECOVERED, &ids, down).await?;
        }
    }

    let changed: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM tls_events WHERE event=3 AND notice_id IS NULL")
            .fetch_all(&mut *tx)
            .await?;
    for id in changed {
        announce(&mut tx, 3, &[id], None).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) struct Item {
    pub domain: Uuid,
    pub project: Option<Uuid>,
    pub kind: String,
    pub name: String,
    pub since: DateTime<Utc>,
    pub occurred_at: DateTime<Utc>,
    pub reason: i16,
    pub status: Option<i16>,
    /// Only the handshake was checked, so the wording may speak of SSL.
    pub tls: bool,
}
impl Item {
    pub fn seconds(&self) -> i64 {
        (self.occurred_at - self.since).num_seconds().max(0)
    }
}
pub(crate) struct Notice {
    pub kind: i16,
    pub down: Option<Uuid>,
    /// How many domains the message covered before leaving any out.
    pub total: i64,
    pub items: Vec<Item>,
}

/// What is still worth sending. Nothing after a day, from the trash, or for a stopped monitor.
pub(crate) async fn load(state: &AppState, id: Uuid) -> ApiResult<Option<Notice>> {
    let Some((kind, down, total)) = sqlx::query_as::<_, (i16, Option<Uuid>, i64)>(
        "SELECT kind,down_id,(SELECT count(*) FROM tls_events WHERE notice_id=n.id)
         FROM tls_notices n WHERE id=$1 AND occurred_at>now()-interval '24 hours'",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(None);
    };
    type Raw =
        (Uuid, Option<Uuid>, String, String, DateTime<Utc>, DateTime<Utc>, i16, Option<i16>, bool);
    let rows: Vec<Raw> = sqlx::query_as(
        "SELECT r.id,r.project_id,r.kind,r.name,coalesce(e.since,d.since,e.occurred_at),
                e.occurred_at,coalesce(d.reason,e.reason,0::smallint),coalesce(d.status,e.status),
                m.check_type='tls'
         FROM tls_events e JOIN domain_rows r ON r.id=e.domain_id
         JOIN tls_monitors m ON m.id=r.id LEFT JOIN tls_events d ON d.id=e.down_id
         WHERE e.notice_id=$1 AND m.enabled AND NOT m.paused",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let mut items = rows
        .into_iter()
        .map(|(domain, project, kind, name, since, occurred_at, reason, status, tls)| {
            let name = state.cipher.decrypt_text(&format!("domains.name:{domain}"), &name)?;
            Ok(Item { domain, project, kind, name, since, occurred_at, reason, status, tls })
        })
        .collect::<ApiResult<Vec<_>>>()?;
    items.sort_by(|a, b| a.name.cmp(&b.name));
    Ok((!items.is_empty()).then_some(Notice { kind, down, total, items }))
}

/// Events and messages are kept for 90 days. Delivery records go with their message.
pub(super) async fn prune(db: &PgPool) -> ApiResult<()> {
    sqlx::query("DELETE FROM tls_events WHERE occurred_at<now()-interval '90 days'")
        .execute(db)
        .await?;
    sqlx::query(
        "DELETE FROM tls_notices n WHERE occurred_at<now()-interval '90 days'
         AND NOT EXISTS(SELECT FROM tls_events WHERE notice_id=n.id)",
    )
    .execute(db)
    .await?;
    Ok(())
}

/// Shared by the webhook and mail tests.
#[cfg(test)]
pub(crate) mod fixture {
    use super::*;

    pub async fn domain(state: &AppState, name: &str, project: Option<Uuid>) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query("INSERT INTO domains(id,name,kind,project_id) VALUES($1,$2,'domain',$3)")
            .bind(id)
            .bind(state.cipher.encrypt_text(&format!("domains.name:{id}"), name).unwrap())
            .bind(project)
            .execute(&state.db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO tls_monitors(id,enabled) VALUES($1,true)")
            .bind(id)
            .execute(&state.db)
            .await
            .unwrap();
        id
    }
    /// Records an event `minutes` ago. The outage itself started ten minutes before it was declared.
    pub async fn event(db: &PgPool, domain: Uuid, kind: i16, minutes: i32) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO tls_events(id,domain_id,event,reason,occurred_at,since,down_id)
             VALUES($1,$2,$3,CASE WHEN $3=1 THEN 5 END,now()-$4*interval '1 minute',
               CASE $3 WHEN 1 THEN now()-($4+10)*interval '1 minute' END,
               CASE WHEN $3=2 THEN (SELECT id FROM tls_events WHERE domain_id=$2 AND event=1
                 ORDER BY occurred_at DESC LIMIT 1) END)",
        )
        .bind(id)
        .bind(domain)
        .bind(kind)
        .bind(minutes)
        .execute(db)
        .await
        .unwrap();
        id
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outage(now: DateTime<Utc>, since: i64, down: i64, spacing: i32) -> Outage {
        let id = Uuid::now_v7();
        Outage {
            id,
            domain_id: id,
            since: now - Duration::minutes(since),
            occurred_at: now - Duration::minutes(down),
            spacing,
            undecided: false,
        }
    }
    fn sizes(pending: Vec<Outage>, failing: &[Outage], now: DateTime<Utc>) -> Vec<usize> {
        arrange(pending, failing, now).iter().map(Vec::len).collect()
    }

    #[test]
    fn grouping() {
        let now = Utc::now();
        // Four together stay separate; the fifth makes it one message.
        let some = |n: i64| (0..n).map(|i| outage(now, 14 - i, 4, 300)).collect::<Vec<_>>();
        assert_eq!(sizes(some(4), &[], now), [1, 1, 1, 1]);
        assert_eq!(sizes(some(5), &[], now), [5]);
        // Unrelated moments never merge, however many there are.
        let spread = (0..8).map(|i| outage(now, 10 + i * 10, 3, 300)).collect();
        assert_eq!(sizes(spread, &[], now).len(), 8);
        // A fresh outage waits.
        assert!(sizes(vec![outage(now, 3, 1, 60)], &[], now).is_empty());

        // Others that are failing already announce a shared outage. It waits for them, up to a limit.
        let mut failing = some(6);
        failing[5].undecided = true;
        assert!(sizes(some(1), &failing, now).is_empty());
        failing[5].undecided = false;
        assert_eq!(sizes(some(1), &failing, now), [1]);
        failing[5].undecided = true;
        let late = (0..3).map(|i| outage(now, 20 - i, 16, 300)).collect();
        let failing: Vec<_> =
            (0..5).map(|i| Outage { undecided: true, ..outage(now, 20 - i, 0, 300) }).collect();
        assert_eq!(sizes(late, &failing, now), [3]);
    }
}
