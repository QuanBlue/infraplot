//! Read-only analysis of recorded policies. Only review decisions are writable.
mod analysis;
use crate::{
    AppState, audit,
    auth::{Permission, User},
    cloud_network::{ProjectSecurityGroup, SgRule},
    crypto::Cipher,
    error::{ApiError, ApiResult, Body, text},
    firewall::{self, FirewallRow},
    security::safe_spreadsheet_cell,
};
use analysis::{Span, Traffic};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use chrono::{NaiveDate, Utc};
use rust_xlsxwriter::{Color, Format};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::collections::{HashMap, HashSet, hash_map::Entry};
use ts_rs::TS;
use uuid::Uuid;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/rule-review", get(list))
        .route("/rule-review/export", get(export))
        .route("/rule-review/{key}", post(accept).delete(undo))
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
struct RuleAcceptance {
    reason: String,
    accepted_by: String,
    accepted_at: chrono::DateTime<Utc>,
    expires: Option<NaiveDate>,
}
#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
struct RuleFinding {
    key: String,
    kind: String,
    severity: String,
    detail: String,
    project_id: Option<Uuid>,
    project: String,
    record_id: Uuid,
    record: String,
    sg: bool,
    rule: String,
    status: String,
    servers: Vec<String>,
    editable: bool,
    accepted: Option<RuleAcceptance>,
    #[serde(skip)]
    #[ts(skip)]
    identity: String,
}
struct Rule {
    id: Uuid,
    sg: bool,
    label: String,
    desc: String,
    direction: String,
    action: String,
    proto: String,
    status: String,
    traffic: Traffic,
    nat: (String, String),
    servers: Vec<String>,
    editable: bool,
}
/// Only rules that agree on all of this can make each other redundant.
type Scope<'a> = (Option<Uuid>, &'a str, &'a str, &'a str, &'a (String, String));
impl Rule {
    fn scope(&self) -> Scope<'_> {
        (self.sg.then_some(self.id), &self.direction, &self.action, &self.proto, &self.nat)
    }
    /// The normalized content. An accepted exception stops matching once this changes.
    fn identity(&self) -> String {
        format!("{:?}/{:?}", self.scope(), self.traffic)
    }
}
#[derive(Default)]
struct Inventory {
    name: String,
    groups: HashMap<String, Uuid>,
    attached: HashMap<Uuid, Vec<String>>,
    addresses: Vec<(Span, String)>,
    rules: Vec<Rule>,
}
impl Inventory {
    /// Compares rules inside one project only. `pid` is None for shared firewall records.
    fn review(&self, pid: Option<Uuid>, cipher: &Cipher, out: &mut Vec<RuleFinding>) {
        let mut first: HashMap<(Scope, &Traffic), &Rule> = HashMap::new();
        let mut buckets: HashMap<Scope, Vec<&Rule>> = HashMap::new();
        for r in self.rules.iter().filter(|r| r.status == "active") {
            if let Entry::Vacant(slot) = first.entry((r.scope(), &r.traffic)) {
                slot.insert(r);
                if r.traffic.valid() {
                    buckets.entry(r.scope()).or_default().push(r)
                }
            }
        }
        let mut seen = HashSet::new();
        for r in &self.rules {
            let content = r.identity();
            let mut add = |kind: &str, severity: &str, detail: String| {
                let identity = json!([pid, r.id, kind, content]).to_string();
                let key = hex::encode(cipher.index("rule_exceptions", "identity_key", &identity));
                if !seen.insert(key.clone()) {
                    return;
                }
                out.push(RuleFinding {
                    key,
                    identity,
                    kind: kind.into(),
                    severity: severity.into(),
                    detail,
                    project_id: pid,
                    project: self.name.clone(),
                    record_id: r.id,
                    record: r.label.clone(),
                    sg: r.sg,
                    rule: r.desc.clone(),
                    status: r.status.clone(),
                    servers: r.servers.clone(),
                    editable: r.editable,
                    accepted: None,
                })
            };
            if r.status == UNATTACHED {
                add("unused", "info", String::new());
                continue;
            }
            let t = &r.traffic;
            if !t.unknown.is_empty() {
                add("unknown", "info", t.unknown.join(", "))
            }
            if !t.missing.is_empty() {
                // A shared record has no project whose groups could be looked up.
                add("missing", if pid.is_some() { "medium" } else { "info" }, t.missing.join(", "))
            }
            if let Some((kind, severity, detail)) = t.exposure(&r.direction, &r.action, &r.proto) {
                add(kind, severity, detail)
            }
            if r.status != "active" {
                continue;
            }
            let original = first[&(r.scope(), t)];
            if !std::ptr::eq(original, r) {
                add("duplicate", "low", format!("{} · {}", original.label, original.desc))
            } else if t.valid()
                && let Some(wider) = buckets[&r.scope()]
                    .iter()
                    .find(|other| !std::ptr::eq(**other, r) && other.traffic.covers(t))
            {
                add("covered", "low", format!("{} · {}", wider.label, wider.desc))
            }
        }
    }
}
/// Marks the one entry that stands for a whole SG without servers.
const UNATTACHED: &str = "empty";

/// id, project, name, security groups, inventory IPs, elastic IPs, virtual IP
type ServerLink = (Uuid, Uuid, String, Vec<Uuid>, String, String, String);

async fn scan(db: &mut PgConnection, state: &AppState, user: &User) -> ApiResult<Vec<RuleFinding>> {
    let c = &state.cipher;
    let projects: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, code, name FROM projects WHERE deleted_at IS NULL
         AND ($1 OR id IN (SELECT project_id FROM project_members WHERE user_id = $2))",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&mut *db)
    .await?;
    let mut inventories = HashMap::new();
    let mut ids = vec![];
    for (id, code, name) in projects {
        ids.push(id);
        let name = format!(
            "{} · {}",
            c.decrypt_text(&format!("projects.code:{id}"), &code)?,
            c.decrypt_text(&format!("projects.name:{id}"), &name)?
        );
        inventories.insert(Some(id), Inventory { name, ..Default::default() });
    }
    inventories.insert(None, Inventory::default());
    let servers: Vec<ServerLink> = sqlx::query_as(
        "SELECT id, project_id, name, security_group_ids, ips, elastic_ip, vip_ip FROM server_rows
         WHERE project_id = ANY($1) AND status <> 'retired' ORDER BY id",
    )
    .bind(&ids)
    .fetch_all(&mut *db)
    .await?;
    for (id, pid, name, groups, ips, elastic, vip) in servers {
        let inv = inventories.get_mut(&Some(pid)).unwrap();
        let name = c.decrypt_text(&format!("servers.name:{id}"), &name)?;
        for group in groups {
            inv.attached.entry(group).or_default().push(name.clone())
        }
        let elastic = c.decrypt_text(&format!("servers.elastic_ip:{id}"), &elastic)?;
        let vip = c.decrypt_text(&format!("servers.vip_ip:{id}"), &vip)?;
        for list in [&ips, &elastic, &vip] {
            for ip in list.split(',').filter_map(|s| Span::network(s.trim())) {
                inv.addresses.push((ip, name.clone()))
            }
        }
    }
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(g) FROM project_security_groups g WHERE project_id=ANY($1) ORDER BY id",
    )
    .bind(&ids)
    .fetch_all(&mut *db)
    .await?;
    let groups: Vec<ProjectSecurityGroup> = c.decode_all("project_security_groups", rows)?;
    for g in &groups {
        let inv = inventories.get_mut(&Some(g.project_id)).unwrap();
        for alias in
            [g.id.to_string(), g.name.clone(), g.sg_id.clone(), format!("{} ({})", g.name, g.sg_id)]
        {
            if !alias.is_empty() {
                inv.groups.insert(alias.to_lowercase(), g.id);
            }
        }
    }
    for g in groups {
        let inv = inventories.get_mut(&Some(g.project_id)).unwrap();
        let editable = user.can_edit_project_servers(g.project_id)
            || user.can(Permission::NetworksEdit)
            || user.can(Permission::ProjectsEdit);
        let servers = inv.attached.get(&g.id).cloned().unwrap_or_default();
        let label = format!("{} {}", g.name, g.sg_id).trim_end().to_owned();
        let rule = |desc, direction, proto, status: &str, traffic| Rule {
            id: g.id,
            sg: true,
            label: label.clone(),
            desc,
            direction,
            action: "allow".into(),
            proto,
            status: status.into(),
            traffic,
            nat: Default::default(),
            servers: servers.clone(),
            editable,
        };
        if servers.is_empty() {
            let empty = Traffic::default();
            inv.rules.push(rule(String::new(), String::new(), String::new(), UNATTACHED, empty));
        }
        let rules = match g.rules {
            Value::Array(rules) => rules,
            Value::Null => vec![],
            other => vec![other],
        };
        for raw in rules {
            let Ok(r) = SgRule::deserialize(&raw) else {
                let raw = raw.to_string();
                let traffic = Traffic::unreadable(raw.clone());
                inv.rules.push(rule(raw, String::new(), String::new(), "active", traffic));
                continue;
            };
            let direction = r.direction.trim().to_lowercase();
            let proto = protocol(&r.protocol);
            let addr = some_or(&r.cidr_or_sg, "0.0.0.0/0");
            let port = some_or(&r.port, "all");
            let (src, dst) = if direction == "outbound" { ("any", addr) } else { (addr, "any") };
            let mut traffic = Traffic::parse(src, dst, port, &inv.groups, true);
            if !matches!(proto.as_str(), "tcp" | "udp" | "tcp/udp" | "icmp" | "any") {
                traffic.unknown.push(format!("protocol {proto}"))
            }
            if !matches!(direction.as_str(), "inbound" | "outbound") {
                traffic.unknown.push(format!("direction {direction}"))
            }
            let desc = format!("{direction} {proto} {port} · {addr} {}", r.rule_id);
            inv.rules.push(rule(desc.trim_end().into(), direction, proto, "active", traffic));
        }
    }
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(f) FROM firewall_rows f WHERE status <> 'closed'
         AND (project_id IS NULL OR project_id = ANY($1)) ORDER BY id",
    )
    .bind(&ids)
    .fetch_all(&mut *db)
    .await?;
    let firewall: Vec<FirewallRow> = c.decode_all("firewall_rules", rows)?;
    for f in firewall {
        let inv = inventories.get_mut(&f.project_id).unwrap();
        let traffic = Traffic::parse(&f.source, &f.destination, &f.port, &inv.groups, false);
        let mut servers = vec![];
        let targets = if f.direction == "outbound" { &traffic.from } else { &traffic.to };
        let nat = Span::network(f.nat_private.trim()).filter(|_| f.direction != "outbound");
        for target in targets.iter().chain(&nat) {
            if let Span::Group(id) = target {
                if let Some(names) = inv.attached.get(id) {
                    servers.extend(names.iter().cloned())
                }
            } else {
                servers.extend(
                    inv.addresses
                        .iter()
                        .filter(|(ip, _)| target.contains(ip))
                        .map(|(_, name)| name.clone()),
                )
            }
        }
        servers.sort();
        servers.dedup();
        let port = some_or(&f.port, "all");
        let proto = protocol(&f.protocol);
        // The ticket is what people search for; the id tells untitled records apart.
        let name = if f.ticket.is_empty() { f.id.to_string() } else { f.ticket };
        inv.rules.push(Rule {
            id: f.id,
            sg: false,
            label: format!("Firewall {name}"),
            desc: format!(
                "{} {} {proto} {port} · {} → {}",
                f.direction,
                f.action,
                some_or(&f.source, "any"),
                some_or(&f.destination, "any"),
            ),
            direction: f.direction,
            action: f.action,
            proto,
            status: f.status,
            traffic,
            nat: (f.nat_public, f.nat_private),
            servers,
            editable: firewall::can_edit(user, f.project_id),
        });
    }
    let mut out = vec![];
    for (pid, inv) in inventories {
        inv.review(pid, c, &mut out)
    }
    let rows: Vec<(Vec<u8>, Value)> = sqlx::query_as(
        "SELECT identity_key_bidx, to_jsonb(e) FROM rule_exceptions e
         WHERE (project_id IS NULL OR project_id = ANY($1)) AND (expires IS NULL OR expires > $2)",
    )
    .bind(&ids)
    .bind(Utc::now().date_naive())
    .fetch_all(db)
    .await?;
    let mut accepted = HashMap::new();
    for (idx, row) in rows {
        accepted.insert(hex::encode(idx), c.decode("rule_exceptions", row)?);
    }
    for f in &mut out {
        f.accepted = accepted.remove(&f.key)
    }
    out.sort_by_key(|f| {
        (
            ["critical", "high", "medium", "low", "info"].iter().position(|s| *s == f.severity),
            f.project.clone(),
            f.record_id,
        )
    });
    Ok(out)
}
fn some_or<'a>(value: &'a str, empty: &'a str) -> &'a str {
    if value.trim().is_empty() { empty } else { value.trim() }
}
/// SG rules write "all" where firewall records write "any".
fn protocol(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "all" | "any" | "*" | "" => "any".into(),
        other => other.into(),
    }
}
async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<RuleFinding>>> {
    let mut db = state.db.acquire().await?;
    Ok(Json(scan(&mut db, &state, &user).await?))
}
#[derive(Deserialize)]
struct Decision {
    reason: String,
    expires: Option<NaiveDate>,
}
async fn accept(
    user: User,
    State(state): State<AppState>,
    Path(key): Path<String>,
    Body(input): Body<Decision>,
) -> ApiResult<StatusCode> {
    decide(user, state, key, Some(input)).await
}
async fn undo(
    user: User,
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> ApiResult<StatusCode> {
    decide(user, state, key, None).await
}
async fn decide(
    user: User,
    state: AppState,
    key: String,
    input: Option<Decision>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let f = scan(&mut tx, &state, &user)
        .await?
        .into_iter()
        .find(|f| f.key == key)
        .ok_or(ApiError::NotFound)?;
    if !f.editable {
        return Err(ApiError::Forbidden);
    }
    let c = &state.cipher;
    let idx = c.index("rule_exceptions", "identity_key", &f.identity);
    let mut detail =
        json!({"name": f.record, "kind": f.kind, "rule": f.rule, "project_id": f.project_id});
    let action = if let Some(input) = input {
        let reason = text("reason", &input.reason, 1, 1000)?;
        if input.expires.is_some_and(|d| d <= Utc::now().date_naive()) {
            return Err(ApiError::invalid("expires", "Ngày hết hạn phải sau hôm nay."));
        }
        let id = Uuid::now_v7();
        let seal =
            |field: &str, v: &str| c.encrypt_text(&format!("rule_exceptions.{field}:{id}"), v);
        // Only an expired decision may be replaced.
        let result = sqlx::query(
            "INSERT INTO rule_exceptions (id, project_id, sg_id, firewall_id, identity_key,
                identity_key_bidx, reason, accepted_by, expires)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (identity_key_bidx) DO UPDATE SET id = excluded.id,
                identity_key = excluded.identity_key, reason = excluded.reason,
                accepted_by = excluded.accepted_by, accepted_at = now(), expires = excluded.expires
             WHERE rule_exceptions.expires <= $10",
        )
        .bind(id)
        .bind(f.project_id)
        .bind(f.sg.then_some(f.record_id))
        .bind((!f.sg).then_some(f.record_id))
        .bind(seal("identity_key", &f.identity)?)
        .bind(idx)
        .bind(seal("reason", &reason)?)
        .bind(seal("accepted_by", &user.username)?)
        .bind(input.expires)
        .bind(Utc::now().date_naive())
        .execute(&mut *tx)
        .await?;
        if result.rows_affected() == 0 {
            return Err(ApiError::invalid("key", "Phát hiện này đã được chấp nhận."));
        }
        detail["reason"] = json!(reason);
        detail["expires"] = json!(input.expires);
        "accept"
    } else {
        let old = f.accepted.ok_or(ApiError::NotFound)?;
        detail["reason"] = json!(old.reason);
        let result = sqlx::query("DELETE FROM rule_exceptions WHERE identity_key_bidx=$1")
            .bind(idx)
            .execute(&mut *tx)
            .await?;
        if result.rows_affected() == 0 {
            return Err(ApiError::NotFound);
        }
        "undo"
    };
    audit::record(c, &mut tx, Some(&user), action, "rule_exception", f.record_id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
#[derive(Deserialize)]
struct Filters {
    severity: Option<String>,
    kind: Option<String>,
    project: Option<String>,
    status: Option<String>,
    q: Option<String>,
}
async fn export(
    user: User,
    State(state): State<AppState>,
    Query(filters): Query<Filters>,
) -> ApiResult<impl IntoResponse> {
    let Json(rows) = list(user, State(state)).await?;
    let differs = |filter: &Option<String>, value: &str| {
        filter.as_ref().is_some_and(|f| !f.is_empty() && f != value)
    };
    let search = filters.q.as_deref().unwrap_or_default().trim().to_lowercase();
    let mut book = rust_xlsxwriter::Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_name("Ra_soat_luat_mang")?;
    let head = Format::new()
        .set_bold()
        .set_background_color(Color::RGB(0xF1F5F9))
        .set_font_color(Color::RGB(0x0F172A));
    for (i, title) in [
        "Mức độ",
        "Phát hiện",
        "Chi tiết",
        "Dự án",
        "Security Group / Firewall",
        "Luật",
        "Trạng thái luật",
        "Server ghi nhận",
        "Lý do chấp nhận",
        "Người chấp nhận",
        "Chấp nhận lúc",
        "Hết hạn",
    ]
    .iter()
    .enumerate()
    {
        sheet.write_string_with_format(0, i as u16, *title, &head)?;
        sheet.set_column_width(i as u16, 24)?;
    }
    let mut row = 1;
    for f in rows {
        let project = f.project_id.map_or_else(|| "shared".into(), |p| p.to_string());
        let servers = f.servers.join(", ");
        if differs(&filters.severity, &f.severity)
            || differs(&filters.kind, &f.kind)
            || differs(&filters.project, &project)
            || f.accepted.is_some() != (filters.status.as_deref() == Some("accepted"))
            || ![&f.project, &f.record, &f.rule, &f.detail, &servers]
                .iter()
                .any(|s| s.to_lowercase().contains(&search))
        {
            continue;
        }
        let project = if f.project_id.is_some() { f.project } else { "Chung".into() };
        let mut cells = vec![
            severity_vi(&f.severity).to_owned(),
            kind_vi(&f.kind).to_owned(),
            f.detail,
            project,
            f.record,
            f.rule,
            status_vi(&f.status).to_owned(),
            servers,
        ];
        if let Some(a) = f.accepted {
            cells.extend([
                a.reason,
                a.accepted_by,
                a.accepted_at.to_rfc3339(),
                a.expires.map(|d| d.to_string()).unwrap_or_default(),
            ])
        }
        for (i, v) in cells.iter().enumerate() {
            sheet.write_string(row, i as u16, safe_spreadsheet_cell(v))?;
        }
        row += 1;
    }
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
            (header::CONTENT_DISPOSITION, "attachment; filename=rule-review.xlsx"),
        ],
        book.save_to_buffer()?,
    ))
}
fn severity_vi(severity: &str) -> &str {
    match severity {
        "critical" => "Nghiêm trọng",
        "high" => "Cao",
        "medium" => "Trung bình",
        "low" => "Thấp",
        "info" => "Thông tin",
        other => other,
    }
}
fn kind_vi(kind: &str) -> &str {
    match kind {
        "sensitive" => "Cổng nhạy cảm mở cho mọi địa chỉ",
        "wide" => "Dải cổng rất rộng mở cho mọi địa chỉ (số cổng)",
        "duplicate" => "Trùng với luật khác",
        "covered" => "Đã nằm trong luật rộng hơn",
        "missing" => "Security Group chưa được ghi nhận",
        "unused" => "Security Group chưa gắn server",
        "unknown" => "Giá trị không đọc được",
        other => other,
    }
}
fn status_vi(status: &str) -> &str {
    match status {
        "draft" => "Nháp, chưa áp dụng",
        "pending" => "Chờ duyệt, chưa áp dụng",
        "active" => "Đã mở",
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Thousands of distinct rules in one scope is the worst case: nothing covers anything.
    #[test]
    fn thousands_of_rules_stay_fast() {
        let rules = (0..5000u128).map(|i| {
            let source = format!("10.{}.{}.1", i / 250, i % 250);
            Rule {
                id: Uuid::from_u128(i),
                sg: false,
                label: "Firewall".into(),
                desc: String::new(),
                direction: "inbound".into(),
                action: "allow".into(),
                proto: "tcp".into(),
                status: "active".into(),
                traffic: Traffic::parse(&source, "10.0.0.1", "443", &HashMap::new(), false),
                nat: Default::default(),
                servers: vec![],
                editable: true,
            }
        });
        let inventory = Inventory { rules: rules.collect(), ..Default::default() };
        let cipher = Cipher::from_hex(&"07".repeat(32)).unwrap();
        let (mut out, start) = (vec![], std::time::Instant::now());
        inventory.review(Some(Uuid::nil()), &cipher, &mut out);
        println!("5000 rules in {:?}", start.elapsed());
        assert!(out.is_empty());
        assert!(start.elapsed().as_secs() < 20);
    }
}
