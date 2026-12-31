//! Project findings, remediation tasks and scanner imports.
use std::collections::{HashMap, HashSet};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::User,
    crud::{self, Table},
    crypto::Cipher,
    error::{ApiError, ApiResult, Body, text},
    reports::{self, FileFormat},
    table,
    vuln_parsers::{ImportFormat, ParsedFinding, parse_findings},
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/vulnerabilities", get(list).post(create))
        .route("/vulnerabilities/{id}", get(detail).patch(update).delete(remove))
        .route("/vulnerabilities/{id}/transition", post(transition))
        .route("/vulnerabilities/{id}/comments", post(comment))
        .route("/vulnerabilities/bulk", post(bulk))
        .route("/vulnerabilities/export", get(export))
        .route("/vulnerabilities/template", get(template))
        .route("/settings/vulnerability-sla", get(get_sla).put(put_sla))
}

pub fn import_upload_routes() -> Router<AppState> {
    Router::new()
        .route("/vulnerabilities/import/preview", post(preview))
        .route("/vulnerabilities/import/commit", post(commit))
        .layer(DefaultBodyLimit::max(15 * 1024 * 1024))
}

const TABLE: Table = table!(
    "vulnerability", "vulnerabilities",
    "title, severity, cvss_score, cvss_vector, cve, cwe, owasp, rule_id, source, assessment,
     affected_target, description, poc, impact, remediation, assignee_user_id, assignee_contact_id,
     due_date, fingerprint_bidx, updated_at",
    @insert_only ", project_id, seq, reporter_user_id",
    "",
    ("seq", "Mã lỗ hổng đã tồn tại.")
);

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilitySlaSettings {
    pub critical_days: i32,
    pub high_days: i32,
    pub medium_days: i32,
    pub low_days: i32,
    pub info_days: i32,
    pub warn_days: i32,
}

async fn get_sla(
    _: User,
    State(state): State<AppState>,
) -> ApiResult<Json<VulnerabilitySlaSettings>> {
    Ok(Json(
        sqlx::query_as("SELECT * FROM vulnerability_sla_settings WHERE id=1")
            .fetch_one(&state.db)
            .await?,
    ))
}

async fn put_sla(
    user: User,
    State(state): State<AppState>,
    Body(s): Body<VulnerabilitySlaSettings>,
) -> ApiResult<Json<VulnerabilitySlaSettings>> {
    user.require_super_admin()?;
    for (field, days, max) in [
        ("critical_days", s.critical_days, 365),
        ("high_days", s.high_days, 365),
        ("medium_days", s.medium_days, 365),
        ("low_days", s.low_days, 365),
        ("info_days", s.info_days, 365),
        ("warn_days", s.warn_days, 60),
    ] {
        if !(1..=max).contains(&days) {
            return Err(ApiError::invalid(field, format!("Số ngày phải từ 1 đến {max}.")));
        }
    }
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE vulnerability_sla_settings SET critical_days=$1, high_days=$2, medium_days=$3,
                 low_days=$4, info_days=$5, warn_days=$6, updated_at=now() WHERE id=1",
    )
    .bind(s.critical_days)
    .bind(s.high_days)
    .bind(s.medium_days)
    .bind(s.low_days)
    .bind(s.info_days)
    .bind(s.warn_days)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "vulnerability_sla_settings",
        1,
        json!(s),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(s))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum VulnerabilityStatus {
    Open,
    InProgress,
    Fixed,
    Verified,
    AcceptedRisk,
    FalsePositive,
    Reopened,
}

impl VulnerabilityStatus {
    fn active(self) -> bool {
        matches!(self, Self::Open | Self::InProgress | Self::Reopened)
    }

    fn closed(self) -> bool {
        matches!(self, Self::Verified | Self::AcceptedRisk | Self::FalsePositive)
    }
}

#[derive(Clone, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
#[serde(default)]
pub struct VulnerabilityFields {
    pub title: String,
    pub severity: String,
    pub cvss_score: Option<f32>,
    pub cvss_vector: String,
    pub cve: String,
    pub cwe: String,
    pub owasp: String,
    pub rule_id: String,
    pub source: String,
    pub assessment: String,
    pub affected_target: String,
    pub description: String,
    pub poc: String,
    pub impact: String,
    pub remediation: String,
    pub assignee_user_id: Option<Uuid>,
    pub assignee_contact_id: Option<Uuid>,
    pub due_date: Option<NaiveDate>,
}

impl VulnerabilityFields {
    fn clean(&mut self) -> ApiResult<()> {
        self.title = text("title", &self.title, 1, 2000)?;
        if self.severity.is_empty() {
            self.severity = "medium".into();
        }
        if !matches!(self.severity.as_str(), "critical" | "high" | "medium" | "low" | "info") {
            return Err(ApiError::invalid("severity", "Mức độ không hợp lệ."));
        }
        if self.source.is_empty() {
            self.source = "manual".into();
        }
        if !matches!(
            self.source.as_str(),
            "manual" | "excel" | "csv" | "sarif" | "nuclei" | "nessus" | "burp" | "openvas"
        ) {
            return Err(ApiError::invalid("source", "Nguồn không hợp lệ."));
        }
        if self.cvss_score.is_some_and(|score| !(0.0..=10.0).contains(&score)) {
            return Err(ApiError::invalid("cvss_score", "Điểm CVSS từ 0 đến 10."));
        }
        if self.assignee_user_id.is_some() && self.assignee_contact_id.is_some() {
            return Err(ApiError::invalid("assignee_user_id", "Chỉ chọn một người phụ trách."));
        }
        self.assessment = self.assessment.trim().to_owned();
        Ok(())
    }
}

// Stable across assessment waves, title edits to a scanner rule and key rotations.
// Separate namespaces prevent a free-form title from colliding with a rule ID.
pub(crate) fn fingerprint(rule: &str, title: &str, target: &str) -> String {
    let (kind, key) =
        if rule.trim().is_empty() { ("title", title.trim()) } else { ("rule", rule.trim()) };
    json!([kind, key, target.trim()]).to_string()
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilityRow {
    pub id: Uuid,
    pub seq: i32,
    #[serde(default)]
    pub code: String,
    pub project_id: Uuid,
    pub project: String,
    pub project_name: String,
    #[serde(flatten)]
    pub fields: VulnerabilityFields,
    pub status: VulnerabilityStatus,
    pub assignee_user_name: Option<String>,
    pub assignee_contact_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub assignee_account: Option<String>,
    pub reporter_user_id: Option<Uuid>,
    pub reporter_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reporter_account: Option<String>,
    pub accepted_until: Option<NaiveDate>,
    pub fixed_at: Option<DateTime<Utc>>,
    pub verified_at: Option<DateTime<Utc>>,
    pub verified_by: Option<Uuid>,
    pub verified_by_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub verified_by_account: Option<String>,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub asset_count: i32,
    pub comment_count: i32,
    pub attachment_count: i32,
    pub is_assigned_to_me: bool,
    #[serde(default)]
    pub can_edit: bool,
    #[serde(default)]
    pub can_verify: bool,
    #[serde(default)]
    pub can_transition_fix: bool,
}

#[derive(Default, Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields)]
pub struct VulnerabilityQuery {
    pub project_id: Option<Uuid>,
    pub severity: Option<String>,
    pub status: Option<VulnerabilityStatus>,
    pub mine: Option<bool>,
    pub overdue: Option<bool>,
    pub assessment: Option<String>,
    pub source: Option<String>,
    pub q: Option<String>,
    pub format: Option<FileFormat>,
}

pub(crate) async fn user_contact_ids(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
) -> ApiResult<Vec<Uuid>> {
    let mut ids = Vec::new();
    if user.email.trim().is_empty() {
        return Ok(ids);
    }
    let matches: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id,email FROM contacts WHERE email_bidx=$1")
            .bind(cipher.index("contacts", "email", &user.email))
            .fetch_all(db)
            .await?;
    for (id, email) in matches {
        let email = cipher.decrypt_text(&format!("contacts.email:{id}"), &email).inspect_err(|_| {
            tracing::error!(table = "contacts", record_id = %id, "cannot decrypt contact for assignment lookup");
        })?;
        if email.to_lowercase() == user.email.to_lowercase() {
            ids.push(id);
        }
    }
    Ok(ids)
}

async fn visible_rows(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
    id: Option<Uuid>,
    f: &VulnerabilityQuery,
) -> ApiResult<Vec<VulnerabilityRow>> {
    let contacts = user_contact_ids(db, cipher, user).await?;
    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(v) || jsonb_build_object('is_assigned_to_me', mine.assigned)
         FROM vulnerability_rows v
         CROSS JOIN LATERAL (SELECT coalesce(v.assignee_user_id=$1 OR v.assignee_contact_id=ANY($2),false) AS assigned) mine
         WHERE ($3 OR mine.assigned OR v.project_id IN (SELECT project_id FROM project_members WHERE user_id=$1)
              OR EXISTS (SELECT 1 FROM vulnerability_watchers w WHERE w.vulnerability_id=v.id
                         AND (w.user_id=$1 OR w.contact_id=ANY($2))))
           AND ($4::uuid IS NULL OR v.id=$4) AND ($5::uuid IS NULL OR v.project_id=$5)
           AND ($6::text IS NULL OR v.severity=$6) AND ($7::text IS NULL OR v.status=$7)
           AND ($8::text IS NULL OR v.source=$8) AND (NOT $9 OR mine.assigned)
           AND (NOT $10 OR (v.status IN ('open','in_progress','reopened') AND v.due_date < current_date))
         ORDER BY v.created_at DESC, v.seq DESC")
        .bind(user.id).bind(&contacts).bind(user.can_view_all_vulnerabilities())
        .bind(id).bind(f.project_id).bind(&f.severity).bind(f.status).bind(&f.source)
        .bind(f.mine.unwrap_or(false)).bind(f.overdue.unwrap_or(false)).fetch_all(&mut *db).await?;
    let mut rows: Vec<VulnerabilityRow> = cipher.decode_all("vulnerabilities", raw)?;
    let contact_accounts = crate::directory::contact_accounts(
        db,
        cipher,
        rows.iter().filter_map(|row| row.fields.assignee_contact_id).collect(),
    )
    .await?;
    let user_accounts = crate::directory::user_accounts(
        db,
        rows.iter()
            .flat_map(|row| [row.fields.assignee_user_id, row.reporter_user_id, row.verified_by])
            .flatten()
            .collect(),
    )
    .await?;
    let q = crate::audit::fold(f.q.as_deref().unwrap_or_default().trim());
    rows.retain_mut(|r| {
        r.code = format!("{}-V-{:03}", r.project, r.seq);
        r.can_edit = user.can_manage_project_vulnerabilities(r.project_id);
        r.can_verify = r.can_edit;
        r.can_transition_fix = r.can_edit || (r.is_assigned_to_me && r.status.active());
        let data = &r.fields;
        r.assignee_account = data
            .assignee_user_id
            .and_then(|id| user_accounts.get(&id))
            .or_else(|| data.assignee_contact_id.and_then(|id| contact_accounts.get(&id)))
            .cloned();
        r.reporter_account = r.reporter_user_id.and_then(|id| user_accounts.get(&id)).cloned();
        r.verified_by_account = r.verified_by.and_then(|id| user_accounts.get(&id)).cloned();
        if let Some(a) = &f.assessment
            && data.assessment.to_lowercase() != a.trim().to_lowercase()
        {
            return false;
        }
        q.is_empty()
            || [
                &r.code,
                &r.project,
                &r.project_name,
                &data.title,
                &data.affected_target,
                &data.cve,
                &data.cwe,
                &data.owasp,
                &data.rule_id,
                &data.assessment,
                &data.description,
                &data.poc,
                &data.impact,
                &data.remediation,
                r.assignee_user_name.as_deref().unwrap_or_default(),
                r.assignee_contact_name.as_deref().unwrap_or_default(),
                r.assignee_account.as_deref().unwrap_or_default(),
            ]
            .iter()
            .any(|value: &&str| crate::audit::fold(value).contains(&q))
    });
    Ok(rows)
}

async fn find(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
    id: Uuid,
    lock: bool,
) -> ApiResult<VulnerabilityRow> {
    if lock {
        sqlx::query("SELECT id FROM vulnerabilities WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *db)
            .await?;
    }
    visible_rows(db, cipher, user, Some(id), &VulnerabilityQuery::default())
        .await?
        .pop()
        .ok_or(ApiError::NotFound)
}

pub(crate) async fn check_attachment_access(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
    id: Uuid,
    edit: bool,
) -> ApiResult<()> {
    let row = find(db, cipher, user, id, edit).await?;
    if edit && !(row.can_edit || row.is_assigned_to_me) {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Query(query): Query<VulnerabilityQuery>,
) -> ApiResult<Json<Vec<VulnerabilityRow>>> {
    let mut db = state.db.acquire().await?;
    Ok(Json(visible_rows(&mut db, &state.cipher, &user, None, &query).await?))
}

pub(crate) async fn report_rows(
    state: &AppState,
    user: &User,
    query: &VulnerabilityQuery,
) -> ApiResult<Vec<Map<String, Value>>> {
    let mut db = state.db.acquire().await?;
    let rows = visible_rows(&mut db, &state.cipher, user, None, query).await?;
    rows.into_iter().map(|r| serde_json::from_value(json!(r)).map_err(ApiError::internal)).collect()
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields = nullable)]
pub struct VulnerabilityAssetInput {
    pub server_id: Option<Uuid>,
    pub domain_id: Option<Uuid>,
    pub cloud_service_id: Option<Uuid>,
    pub ip_address_id: Option<Uuid>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilityAssetLink {
    pub id: Uuid,
    #[serde(flatten)]
    pub asset: VulnerabilityAssetInput,
    pub name: String,
}

#[derive(Clone, Copy, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields = nullable)]
pub struct VulnerabilityWatcherInput {
    pub user_id: Option<Uuid>,
    pub contact_id: Option<Uuid>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilityWatcher {
    pub id: Uuid,
    #[serde(flatten)]
    pub watcher: VulnerabilityWatcherInput,
    #[ts(optional)]
    pub account: Option<String>,
    pub name: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilityActivity {
    pub id: Uuid,
    pub vulnerability_id: Uuid,
    pub kind: String,
    pub actor_id: Option<Uuid>,
    pub actor_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub actor_account: Option<String>,
    pub body: String,
    #[ts(type = "Record<string, unknown>")]
    pub meta: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilityDetail {
    #[serde(flatten)]
    pub row: VulnerabilityRow,
    pub assets: Vec<VulnerabilityAssetLink>,
    pub watchers: Vec<VulnerabilityWatcher>,
    pub activities: Vec<VulnerabilityActivity>,
}

async fn detail(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<VulnerabilityDetail>> {
    let mut tx = state.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let row = find(&mut tx, &state.cipher, &user, id, false).await?;
    let mut assets = Vec::new();
    let links = sqlx::query_as(
        "SELECT a.id, a.server_id, a.domain_id, a.cloud_service_id, a.ip_address_id,
                coalesce(s.name,d.name,c.name,host(i.address))
         FROM vulnerability_assets a
         LEFT JOIN servers s ON s.id=a.server_id LEFT JOIN domains d ON d.id=a.domain_id
         LEFT JOIN project_services c ON c.id=a.cloud_service_id
         LEFT JOIN ip_addresses i ON i.id=a.ip_address_id
         WHERE a.vulnerability_id=$1 ORDER BY a.id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    for (id, server_id, domain_id, cloud_service_id, ip_address_id, name) in links {
        let asset =
            VulnerabilityAssetInput { server_id, domain_id, cloud_service_id, ip_address_id };
        let name: String = name;
        let name = if let Some(s) = server_id {
            state.cipher.decrypt_text(&format!("servers.name:{s}"), &name)?
        } else if let Some(d) = domain_id {
            state.cipher.decrypt_text(&format!("domains.name:{d}"), &name)?
        } else if let Some(c) = cloud_service_id {
            state.cipher.decrypt_text(&format!("project_services.name:{c}"), &name)?
        } else {
            name
        };
        assets.push(VulnerabilityAssetLink { id, asset, name });
    }
    let mut watchers = Vec::new();
    let people = sqlx::query_as(
        "SELECT w.id,w.user_id,w.contact_id,coalesce(u.name,c.name)
         FROM vulnerability_watchers w LEFT JOIN users u ON u.id=w.user_id
         LEFT JOIN contacts c ON c.id=w.contact_id WHERE w.vulnerability_id=$1 ORDER BY w.id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let contact_accounts = crate::directory::contact_accounts(
        &mut tx,
        &state.cipher,
        people.iter().filter_map(|(_, _, contact_id, _)| *contact_id).collect(),
    )
    .await?;
    let activities_raw = sqlx::query_scalar("SELECT to_jsonb(a) FROM vulnerability_activities a WHERE vulnerability_id=$1 ORDER BY created_at,id")
        .bind(id).fetch_all(&mut *tx).await?;
    let mut activities: Vec<VulnerabilityActivity> =
        state.cipher.decode_all("vulnerability_activities", activities_raw)?;
    let user_accounts = crate::directory::user_accounts(
        &mut tx,
        people
            .iter()
            .filter_map(|(_, user_id, _, _)| *user_id)
            .chain(activities.iter().filter_map(|event| event.actor_id))
            .collect(),
    )
    .await?;
    for event in &mut activities {
        event.actor_account = event.actor_id.and_then(|id| user_accounts.get(&id)).cloned();
    }
    for (id, user_id, contact_id, name) in people {
        let watcher = VulnerabilityWatcherInput { user_id, contact_id };
        let name: String = name;
        let ctx = match (user_id, contact_id) {
            (Some(u), _) => format!("users.name:{u}"),
            (_, Some(c)) => format!("contacts.name:{c}"),
            _ => return Err(ApiError::internal("invalid watcher")),
        };
        watchers.push(VulnerabilityWatcher {
            id,
            watcher,
            account: user_id
                .and_then(|id| user_accounts.get(&id))
                .or_else(|| contact_id.and_then(|id| contact_accounts.get(&id)))
                .cloned(),
            name: state.cipher.decrypt_text(&ctx, &name)?,
        });
    }
    tx.commit().await?;
    Ok(Json(VulnerabilityDetail { row, assets, watchers, activities }))
}

async fn replace_links(
    db: &mut PgConnection,
    project: Uuid,
    id: Uuid,
    assets: Option<&[VulnerabilityAssetInput]>,
    watchers: Option<&[VulnerabilityWatcherInput]>,
) -> ApiResult<()> {
    if let Some(assets) = assets {
        sqlx::query("DELETE FROM vulnerability_assets WHERE vulnerability_id=$1")
            .bind(id)
            .execute(&mut *db)
            .await?;
        for a in assets {
            let linked = [a.server_id, a.domain_id, a.cloud_service_id, a.ip_address_id];
            if linked.iter().flatten().count() != 1 {
                return Err(ApiError::invalid(
                    "assets",
                    "Mỗi liên kết phải có đúng một tài nguyên.",
                ));
            }
            // An IP inherits the server's project or, for reserved addresses, the most specific prefix.
            let saved = sqlx::query(
                "INSERT INTO vulnerability_assets (id,vulnerability_id,server_id,domain_id,cloud_service_id,ip_address_id)
                 SELECT $1,$2,$3,$4,$5,$6 WHERE
                    EXISTS (SELECT 1 FROM servers WHERE id=$3 AND project_id=$7)
                 OR EXISTS (SELECT 1 FROM domains d LEFT JOIN servers s ON s.id=d.server_id
                            WHERE d.id=$4 AND coalesce(d.project_id,s.project_id,$7)=$7)
                 OR EXISTS (SELECT 1 FROM project_services WHERE id=$5 AND project_id=$7)
                 OR EXISTS (SELECT 1 FROM ip_addresses i LEFT JOIN servers s ON s.id=i.server_id
                            WHERE i.id=$6 AND coalesce(s.project_id,
                              (SELECT x.project_id FROM prefixes x WHERE x.network_id=i.network_id
                               AND i.address <<= x.cidr ORDER BY masklen(x.cidr) DESC LIMIT 1),$7)=$7)
                 ON CONFLICT DO NOTHING")
                .bind(Uuid::now_v7()).bind(id).bind(a.server_id).bind(a.domain_id)
                .bind(a.cloud_service_id).bind(a.ip_address_id).bind(project).execute(&mut *db).await?;
            if saved.rows_affected() != 1 {
                return Err(ApiError::invalid(
                    "assets",
                    "Tài nguyên không thuộc dự án hoặc đã được liên kết.",
                ));
            }
        }
    }
    if let Some(watchers) = watchers {
        sqlx::query("DELETE FROM vulnerability_watchers WHERE vulnerability_id=$1")
            .bind(id)
            .execute(&mut *db)
            .await?;
        for w in watchers {
            if w.user_id.is_some() == w.contact_id.is_some() {
                return Err(ApiError::invalid("watchers", "Hãy chọn một tài khoản hoặc liên hệ."));
            }
            sqlx::query(
                "INSERT INTO vulnerability_watchers (id,vulnerability_id,user_id,contact_id)
                         VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
            )
            .bind(Uuid::now_v7())
            .bind(id)
            .bind(w.user_id)
            .bind(w.contact_id)
            .execute(&mut *db)
            .await?;
        }
    }
    Ok(())
}

async fn activity(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
    id: Uuid,
    kind: &str,
    body: &str,
    meta: Value,
) -> ApiResult<()> {
    let event = Uuid::now_v7();
    sqlx::query("INSERT INTO vulnerability_activities (id,vulnerability_id,kind,actor_id,actor_name,body,meta)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)")
        .bind(event).bind(id).bind(kind).bind(user.id)
        .bind(cipher.encrypt_text(&format!("vulnerability_activities.actor_name:{event}"),&user.name)?)
        .bind(cipher.encrypt_text(&format!("vulnerability_activities.body:{event}"),body)?)
        .bind(cipher.encrypt_json(&format!("vulnerability_activities.meta:{event}"),&meta)?)
        .execute(db).await?;
    Ok(())
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields)]
pub struct VulnerabilityInput {
    pub project_id: Uuid,
    #[serde(flatten)]
    pub fields: VulnerabilityFields,
    pub assets: Option<Vec<VulnerabilityAssetInput>>,
    pub watchers: Option<Vec<VulnerabilityWatcherInput>>,
}

fn require_manager(user: &User, project: Uuid) -> ApiResult<()> {
    if user.can_manage_project_vulnerabilities(project) { Ok(()) } else { Err(ApiError::Forbidden) }
}

async fn lock_project(db: &mut PgConnection, user: &User, project: Uuid) -> ApiResult<()> {
    require_manager(user, project)?;
    sqlx::query("SELECT id FROM projects WHERE id=$1 AND deleted_at IS NULL FOR UPDATE")
        .bind(project)
        .fetch_one(db)
        .await?;
    Ok(())
}

// Call only after locking the project, including during a multi-row import.
async fn insert(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
    mut input: VulnerabilityInput,
    imported: bool,
) -> ApiResult<Uuid> {
    input.fields.clean()?;
    let id = Uuid::now_v7();
    let (seq, due): (i32, NaiveDate) = sqlx::query_as(
        "SELECT (SELECT coalesce(max(seq),0)+1 FROM vulnerabilities WHERE project_id=$1),
                current_date + CASE $2 WHEN 'critical' THEN critical_days WHEN 'high' THEN high_days
                     WHEN 'low' THEN low_days WHEN 'info' THEN info_days ELSE medium_days END
         FROM vulnerability_sla_settings WHERE id=1",
    )
    .bind(input.project_id)
    .bind(&input.fields.severity)
    .fetch_one(&mut *db)
    .await?;
    input.fields.due_date.get_or_insert(due);
    let mut data = json!(input.fields);
    data["seq"] = json!(seq);
    data["project_id"] = json!(input.project_id);
    data["reporter_user_id"] = json!(user.id);
    data["updated_at"] = json!(Utc::now());
    crud::insert(cipher, db, &TABLE, id, &data).await?;
    replace_links(db, input.project_id, id, input.assets.as_deref(), input.watchers.as_deref())
        .await?;
    let meta = json!({"action":"create","source":input.fields.source,"seq":seq,"project_id":input.project_id});
    activity(db, cipher, user, id, if imported { "import" } else { "update" }, "", meta.clone())
        .await?;
    audit::record(
        cipher,
        db,
        Some(user),
        if imported { "import" } else { "create" },
        "vulnerability",
        id,
        meta,
    )
    .await?;
    Ok(id)
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<VulnerabilityInput>,
) -> ApiResult<(StatusCode, Json<VulnerabilityRow>)> {
    let mut tx = state.db.begin().await?;
    lock_project(&mut tx, &user, input.project_id).await?;
    let id = insert(&mut tx, &state.cipher, &user, input, false).await?;
    let row = find(&mut tx, &state.cipher, &user, id, false).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

// PATCH distinguishes missing fields (preserve) from explicit null (clear).
mod present {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
        d: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::deserialize(d).map(Some)
    }
}

#[derive(Default, Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields)]
pub struct VulnerabilityChanges {
    pub title: Option<String>,
    pub severity: Option<String>,
    #[serde(default, with = "present")]
    #[ts(as = "_")]
    pub cvss_score: Option<Option<f32>>,
    pub cvss_vector: Option<String>,
    pub cve: Option<String>,
    pub cwe: Option<String>,
    pub owasp: Option<String>,
    pub rule_id: Option<String>,
    pub source: Option<String>,
    pub assessment: Option<String>,
    pub affected_target: Option<String>,
    pub description: Option<String>,
    pub poc: Option<String>,
    pub impact: Option<String>,
    pub remediation: Option<String>,
    #[serde(default, with = "present")]
    #[ts(as = "_")]
    pub assignee_user_id: Option<Option<Uuid>>,
    #[serde(default, with = "present")]
    #[ts(as = "_")]
    pub assignee_contact_id: Option<Option<Uuid>>,
    #[serde(default, with = "present")]
    #[ts(as = "_")]
    pub due_date: Option<Option<NaiveDate>>,
}

impl VulnerabilityChanges {
    fn apply(self, mut fields: VulnerabilityFields) -> VulnerabilityFields {
        if self.assignee_user_id.flatten().is_some() {
            fields.assignee_contact_id = None;
        }
        if self.assignee_contact_id.flatten().is_some() {
            fields.assignee_user_id = None;
        }
        macro_rules! apply_fields {
            ($($field:ident),+) => {
                $(if let Some(value) = self.$field { fields.$field = value; })+
            };
        }
        apply_fields!(
            title,
            severity,
            cvss_score,
            cvss_vector,
            cve,
            cwe,
            owasp,
            rule_id,
            source,
            assessment,
            affected_target,
            description,
            poc,
            impact,
            remediation,
            assignee_user_id,
            assignee_contact_id,
            due_date
        );
        fields
    }
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields)]
pub struct VulnerabilityPatch {
    pub version: i32,
    #[serde(flatten)]
    pub changes: VulnerabilityChanges,
    pub assets: Option<Vec<VulnerabilityAssetInput>>,
    pub watchers: Option<Vec<VulnerabilityWatcherInput>>,
}

async fn save_fields(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
    row: &VulnerabilityRow,
    mut fields: VulnerabilityFields,
    imported: bool,
) -> ApiResult<()> {
    require_manager(user, row.project_id)?;
    fields.clean()?;
    let id = row.id;
    let old = &row.fields;
    let mut data = json!(fields);
    data["updated_at"] = json!(Utc::now());
    crud::update(cipher, db, &TABLE, id, &data).await?;
    let assignee = |f: &VulnerabilityFields| json!({"user_id": f.assignee_user_id, "contact_id": f.assignee_contact_id});
    let mut changes = json!({});
    if assignee(old) != assignee(&fields) {
        changes["assignee"] = json!({"from":assignee(old),"to":assignee(&fields)});
        activity(db, cipher, user, id, "assign_change", "", changes["assignee"].clone()).await?;
    }
    if old.due_date != fields.due_date {
        changes["due_date"] = json!({"from":old.due_date,"to":fields.due_date});
        activity(db, cipher, user, id, "due_date_change", "", changes["due_date"].clone()).await?;
    }
    let before = json!(old);
    let changed: Vec<_> = before
        .as_object()
        .unwrap()
        .iter()
        .filter_map(|(key, value)| (data[key] != *value).then_some(key))
        .collect();
    changes["fields"] = json!(changed);
    let action = if imported { "import" } else { "update" };
    if imported
        || changed.is_empty()
        || changed
            .iter()
            .any(|k| !matches!(k.as_str(), "assignee_user_id" | "assignee_contact_id" | "due_date"))
    {
        activity(db, cipher, user, id, action, "", json!({"fields":changed})).await?;
    }
    audit::record(cipher, db, Some(user), action, "vulnerability", id, changes).await
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<VulnerabilityPatch>,
) -> ApiResult<Json<VulnerabilityRow>> {
    let mut tx = state.db.begin().await?;
    let row = find(&mut tx, &state.cipher, &user, id, true).await?;
    require_manager(&user, row.project_id)?;
    if row.version != input.version {
        return Err(ApiError::Stale);
    }
    let data = input.changes.apply(row.fields.clone());
    save_fields(&mut tx, &state.cipher, &user, &row, data, false).await?;
    replace_links(&mut tx, row.project_id, id, input.assets.as_deref(), input.watchers.as_deref())
        .await?;
    let saved = find(&mut tx, &state.cipher, &user, id, false).await?;
    tx.commit().await?;
    Ok(Json(saved))
}

#[derive(Default, Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields)]
pub struct VulnerabilityVersion {
    pub version: Option<i32>,
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(q): Query<VulnerabilityVersion>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let row = find(&mut tx, &state.cipher, &user, id, true).await?;
    require_manager(&user, row.project_id)?;
    if q.version.is_some_and(|v| v != row.version) {
        return Err(ApiError::Stale);
    }
    sqlx::query(TABLE.delete).bind(id).execute(&mut *tx).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "vulnerability",
        id,
        json!({"code":row.code,"title":row.fields.title}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields = nullable)]
pub struct VulnerabilityTransition {
    pub status: VulnerabilityStatus,
    pub note: Option<String>,
    pub accepted_until: Option<NaiveDate>,
    pub version: Option<i32>,
}

async fn change_status(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: &User,
    row: &VulnerabilityRow,
    input: &VulnerabilityTransition,
) -> ApiResult<()> {
    use VulnerabilityStatus::*;
    let from = row.status;
    let to = input.status;
    let allowed = row.is_assigned_to_me
        && match to {
            InProgress => matches!(from, Open | Reopened),
            Fixed => from.active(),
            _ => false,
        };
    if !row.can_edit && !allowed {
        return Err(ApiError::Forbidden);
    }
    if input.version.is_some_and(|v| v != row.version) {
        return Err(ApiError::Stale);
    }
    let mandatory = matches!(to, Fixed | AcceptedRisk | FalsePositive | Reopened);
    let note =
        text("note", input.note.as_deref().unwrap_or_default(), usize::from(mandatory), 32767)?;
    sqlx::query(
        "UPDATE vulnerabilities SET status=$2, version=version+1, updated_at=now(),
            fixed_at=CASE WHEN $2='fixed' THEN now() WHEN $2='verified' THEN fixed_at END,
            verified_at=CASE WHEN $2='verified' THEN now() END,
            verified_by=CASE WHEN $2='verified' THEN $3::uuid END,
            accepted_until=CASE WHEN $2='accepted_risk' THEN $4::date END
         WHERE id=$1",
    )
    .bind(row.id)
    .bind(to)
    .bind(user.id)
    .bind(input.accepted_until)
    .execute(&mut *db)
    .await?;
    let kind = if to == Reopened { "reopen" } else { "status_change" };
    let meta = json!({"from":from,"to":to});
    activity(db, cipher, user, row.id, kind, &note, meta.clone()).await?;
    audit::record(cipher, db, Some(user), kind, "vulnerability", row.id, meta).await
}

async fn transition(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<VulnerabilityTransition>,
) -> ApiResult<Json<VulnerabilityRow>> {
    let mut tx = state.db.begin().await?;
    let row = find(&mut tx, &state.cipher, &user, id, true).await?;
    change_status(&mut tx, &state.cipher, &user, &row, &input).await?;
    let saved = find(&mut tx, &state.cipher, &user, id, false).await?;
    tx.commit().await?;
    Ok(Json(saved))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilityComment {
    pub body: String,
}

async fn comment(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<VulnerabilityComment>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    find(&mut tx, &state.cipher, &user, id, true).await?;
    let body = text("body", &input.body, 1, 32767)?;
    activity(&mut tx, &state.cipher, &user, id, "comment", &body, json!({})).await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "comment", "vulnerability", id, json!({}))
        .await?;
    tx.commit().await?;
    Ok(StatusCode::CREATED)
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum VulnerabilityBulkAction {
    Assign,
    Status,
    DueDate,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields = nullable)]
pub struct VulnerabilityBulk {
    pub ids: Vec<Uuid>,
    pub action: VulnerabilityBulkAction,
    pub assignee_user_id: Option<Uuid>,
    pub assignee_contact_id: Option<Uuid>,
    pub status: Option<VulnerabilityStatus>,
    pub note: Option<String>,
    pub accepted_until: Option<NaiveDate>,
    pub due_date: Option<NaiveDate>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnerabilityBulkResult {
    pub updated: usize,
}

async fn bulk(
    user: User,
    State(state): State<AppState>,
    Body(mut input): Body<VulnerabilityBulk>,
) -> ApiResult<Json<VulnerabilityBulkResult>> {
    input.ids.sort_unstable();
    input.ids.dedup();
    if input.ids.is_empty() {
        return Err(ApiError::invalid("ids", "Hãy chọn lỗ hổng."));
    }
    let mut tx = state.db.begin().await?;
    for &id in &input.ids {
        let row = find(&mut tx, &state.cipher, &user, id, true).await?;
        require_manager(&user, row.project_id)?;
        match input.action {
            VulnerabilityBulkAction::Status => {
                let status = input
                    .status
                    .ok_or_else(|| ApiError::invalid("status", "Hãy chọn trạng thái."))?;
                let change = VulnerabilityTransition {
                    status,
                    note: input.note.clone(),
                    accepted_until: input.accepted_until,
                    version: None,
                };
                change_status(&mut tx, &state.cipher, &user, &row, &change).await?;
            }
            VulnerabilityBulkAction::Assign | VulnerabilityBulkAction::DueDate => {
                let mut data = row.fields.clone();
                if matches!(input.action, VulnerabilityBulkAction::Assign) {
                    data.assignee_user_id = input.assignee_user_id;
                    data.assignee_contact_id = input.assignee_contact_id;
                } else {
                    data.due_date = input.due_date;
                }
                save_fields(&mut tx, &state.cipher, &user, &row, data, false).await?;
            }
        }
    }
    tx.commit().await?;
    Ok(Json(VulnerabilityBulkResult { updated: input.ids.len() }))
}

async fn export(
    user: User,
    State(state): State<AppState>,
    Query(query): Query<VulnerabilityQuery>,
) -> ApiResult<impl IntoResponse> {
    let rows = report_rows(&state, &user, &query).await?;
    reports::vulnerability_export(&state, &user, query.format.unwrap_or(FileFormat::Xlsx), rows)
        .await
}

fn template_bytes() -> ApiResult<Vec<u8>> {
    let columns = [
        ("Tiêu đề", "Thiếu tiêu đề bảo mật"),
        ("Mức độ", "medium"),
        ("CVSS Score", "5.3"),
        ("CVSS Vector", ""),
        ("CVE", ""),
        ("CWE", "CWE-693"),
        ("OWASP", "A05"),
        ("Rule ID", "header-check"),
        ("Đợt đánh giá", "Đợt 1"),
        ("Affected target", "https://example.org"),
        ("Mô tả", "Thiếu tiêu đề bảo mật trong phản hồi."),
        ("PoC", ""),
        ("Tác động", ""),
        ("Hướng dẫn khắc phục", "Bổ sung tiêu đề bảo mật."),
        ("Assignee", ""),
        ("Hạn xử lý", ""),
    ];
    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_name("Lỗ hổng")?.set_freeze_panes(1, 0)?;
    let header = Format::new().set_bold();
    for (i, (title, example)) in columns.iter().enumerate() {
        sheet.write_string_with_format(0, i as u16, *title, &header)?;
        sheet.write_string(1, i as u16, *example)?;
    }
    sheet.autofit();
    Ok(book.save_to_buffer()?)
}

async fn template(_: User) -> ApiResult<impl IntoResponse> {
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
            (header::CONTENT_DISPOSITION, "attachment; filename=vulnerabilities-template.xlsx"),
        ],
        template_bytes()?,
    ))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields)]
pub struct VulnImportQuery {
    pub project_id: Uuid,
    pub filename: Option<String>,
    pub format: Option<ImportFormat>,
    pub assessment: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnImportPreview {
    pub detected_format: ImportFormat,
    pub warnings: Vec<String>,
    pub items: Vec<VulnImportPreviewItem>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
#[serde(rename_all = "snake_case")]
pub enum VulnImportClassification {
    New,
    DuplicateOpen,
    ReopenCandidate,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnImportPreviewItem {
    pub row_number: usize,
    #[serde(flatten)]
    pub fields: VulnerabilityFields,
    pub assignee_hint: String,
    pub assignee_name: Option<String>,
    pub classification: VulnImportClassification,
    pub existing_id: Option<Uuid>,
    pub existing_code: Option<String>,
    pub existing_status: Option<VulnerabilityStatus>,
    pub existing_version: Option<i32>,
}

fn parsed_fields(f: ParsedFinding) -> VulnerabilityFields {
    VulnerabilityFields {
        title: f.title,
        severity: f.severity,
        cvss_score: f.cvss_score,
        cvss_vector: f.cvss_vector,
        cve: f.cve,
        cwe: f.cwe,
        owasp: f.owasp,
        rule_id: f.rule_id,
        source: f.source,
        assessment: f.assessment,
        affected_target: f.affected_target,
        description: f.description,
        poc: f.poc,
        impact: f.impact,
        remediation: f.remediation,
        due_date: f.due_date.and_then(|d| d.parse().ok()),
        ..Default::default()
    }
}

type HintMatches = HashMap<String, (u8, Option<(Uuid, bool, String)>)>;

// Prefer an account identifier, then a contact email, then a unique display name.
// Ambiguous names must be resolved by the reviewer.
async fn resolve_hints(
    db: &mut PgConnection,
    cipher: &Cipher,
    hints: &HashSet<String>,
) -> ApiResult<HintMatches> {
    let mut out: HintMatches = HashMap::new();
    if hints.is_empty() {
        return Ok(out);
    }
    let people: Vec<(Uuid, bool, String, String, String)> = sqlx::query_as(
        "SELECT id,true,name,email,username FROM users WHERE active
         UNION ALL SELECT id,false,name,email,'' FROM contacts WHERE active",
    )
    .fetch_all(db)
    .await?;
    for (id, account, name, email, username) in people {
        let table = if account { "users" } else { "contacts" };
        let name = cipher.decrypt_text(&format!("{table}.name:{id}"), &name)?;
        let email = if account {
            email
        } else {
            cipher.decrypt_text(&format!("contacts.email:{id}"), &email)?
        };
        for (key, rank) in [(&email, if account { 3 } else { 2 }), (&username, 3), (&name, 1)] {
            let key = key.trim().to_lowercase();
            if !hints.contains(&key) {
                continue;
            }
            let found = out.entry(key).or_insert((0, None));
            if rank > found.0 {
                *found = (rank, Some((id, account, name.clone())));
            } else if rank == found.0
                && found.1.as_ref().is_some_and(|x| (x.0, x.1) != (id, account))
            {
                found.1 = None;
            }
        }
    }
    Ok(out)
}

async fn preview(
    user: User,
    State(state): State<AppState>,
    Query(q): Query<VulnImportQuery>,
    bytes: Bytes,
) -> ApiResult<Json<VulnImportPreview>> {
    require_manager(&user, q.project_id)?;
    let project: String =
        sqlx::query_scalar("SELECT code FROM projects WHERE id=$1 AND deleted_at IS NULL")
            .bind(q.project_id)
            .fetch_one(&state.db)
            .await?;
    let code = state.cipher.decrypt_text(&format!("projects.code:{}", q.project_id), &project)?;
    let format = q.format.unwrap_or(ImportFormat::Auto);
    let filename = q.filename.unwrap_or_default();
    let parsed = tokio::task::spawn_blocking(move || parse_findings(format, &filename, &bytes))
        .await
        .map_err(ApiError::internal)?
        .map_err(|e| ApiError::invalid("file", e))?;
    let mut db = state.db.acquire().await?;
    let hints = parsed
        .findings
        .iter()
        .map(|f| f.assignee_hint.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let people = resolve_hints(&mut db, &state.cipher, &hints).await?;
    let indexes: Vec<_> = parsed
        .findings
        .iter()
        .map(|f| {
            state.cipher.index(
                "vulnerabilities",
                "fingerprint",
                &fingerprint(&f.rule_id, &f.title, &f.affected_target),
            )
        })
        .collect();
    // If duplicates were intentionally created, prefer active work, then the newest sequence.
    let matches = sqlx::query_as(
        "SELECT DISTINCT ON (fingerprint_bidx) fingerprint_bidx,id,seq,status,version
         FROM vulnerabilities WHERE project_id=$1 AND fingerprint_bidx=ANY($2)
         ORDER BY fingerprint_bidx, status IN ('verified','accepted_risk','false_positive'), seq DESC")
        .bind(q.project_id).bind(&indexes).fetch_all(&mut *db).await?;
    let existing: HashMap<Vec<u8>, (Uuid, i32, VulnerabilityStatus, i32)> = matches
        .into_iter()
        .map(|(idx, id, seq, status, version)| (idx, (id, seq, status, version)))
        .collect();
    let mut items = Vec::with_capacity(parsed.findings.len());
    for (mut finding, idx) in parsed.findings.into_iter().zip(indexes) {
        let row_number = finding.row_number;
        let assignee_hint = std::mem::take(&mut finding.assignee_hint);
        let mut fields = parsed_fields(finding);
        if let Some(a) = &q.assessment {
            fields.assessment = a.clone();
        }
        let mut assignee_name = None;
        if let Some((_, Some((id, account, name)))) =
            people.get(&assignee_hint.trim().to_lowercase())
        {
            if *account {
                fields.assignee_user_id = Some(*id);
            } else {
                fields.assignee_contact_id = Some(*id);
            }
            assignee_name = Some(name.clone());
        }
        let found = existing.get(&idx);
        let classification = match found {
            None => VulnImportClassification::New,
            Some((_, _, s, _)) if s.closed() => VulnImportClassification::ReopenCandidate,
            _ => VulnImportClassification::DuplicateOpen,
        };
        items.push(VulnImportPreviewItem {
            row_number,
            fields,
            assignee_hint,
            assignee_name,
            classification,
            existing_id: found.map(|m| m.0),
            existing_code: found.map(|m| format!("{code}-V-{:03}", m.1)),
            existing_status: found.map(|m| m.2),
            existing_version: found.map(|m| m.3),
        });
    }
    Ok(Json(VulnImportPreview {
        detected_format: parsed.detected_format,
        warnings: parsed.warnings,
        items,
    }))
}

#[derive(Clone, Copy, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
#[serde(rename_all = "snake_case")]
pub enum VulnImportAction {
    Create,
    Skip,
    Update,
    Reopen,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields = nullable)]
pub struct VulnImportItem {
    pub action: VulnImportAction,
    pub existing_id: Option<Uuid>,
    pub existing_version: Option<i32>,
    pub note: Option<String>,
    #[serde(flatten)]
    pub changes: VulnerabilityChanges,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields = nullable)]
pub struct VulnImportCommit {
    pub project_id: Uuid,
    pub assessment: Option<String>,
    pub default_assignee_user_id: Option<Uuid>,
    pub default_assignee_contact_id: Option<Uuid>,
    pub items: Vec<VulnImportItem>,
}

#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VulnImportSummary {
    pub created: usize,
    pub skipped: usize,
    pub updated: usize,
    pub reopened: usize,
}

async fn commit(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<VulnImportCommit>,
) -> ApiResult<Json<VulnImportSummary>> {
    let mut tx = state.db.begin().await?;
    lock_project(&mut tx, &user, input.project_id).await?;
    if input.default_assignee_user_id.is_some() && input.default_assignee_contact_id.is_some() {
        return Err(ApiError::invalid("default_assignee_user_id", "Chỉ chọn một người phụ trách."));
    }
    let mut summary = VulnImportSummary::default();
    for item in input.items {
        let mut changes = item.changes;
        if matches!(item.action, VulnImportAction::Skip) {
            summary.skipped += 1;
            continue;
        }
        if let Some(a) = &input.assessment {
            changes.assessment = Some(a.clone());
        }
        if changes.assignee_user_id.flatten().is_none()
            && changes.assignee_contact_id.flatten().is_none()
        {
            changes.assignee_user_id = input.default_assignee_user_id.map(Some);
            changes.assignee_contact_id = input.default_assignee_contact_id.map(Some);
        }
        if matches!(item.action, VulnImportAction::Create) {
            let data = VulnerabilityInput {
                project_id: input.project_id,
                fields: changes.apply(Default::default()),
                assets: None,
                watchers: None,
            };
            insert(&mut tx, &state.cipher, &user, data, true).await?;
            summary.created += 1;
            continue;
        }
        let id = item
            .existing_id
            .ok_or_else(|| ApiError::invalid("existing_id", "Hãy chọn lỗ hổng cần cập nhật."))?;
        let row = find(&mut tx, &state.cipher, &user, id, true).await?;
        if row.project_id != input.project_id {
            return Err(ApiError::Forbidden);
        }
        if item.existing_version.is_some_and(|v| v != row.version) {
            return Err(ApiError::Stale);
        }
        if changes.due_date == Some(None) {
            changes.due_date = None;
        }
        let fields = changes.apply(row.fields.clone());
        save_fields(&mut tx, &state.cipher, &user, &row, fields, true).await?;
        if matches!(item.action, VulnImportAction::Reopen) {
            let status = VulnerabilityTransition {
                status: VulnerabilityStatus::Reopened,
                note: Some(item.note.unwrap_or_else(|| "Phát hiện lại khi nhập báo cáo.".into())),
                accepted_until: None,
                version: None,
            };
            change_status(&mut tx, &state.cipher, &user, &row, &status).await?;
            summary.reopened += 1;
        } else {
            summary.updated += 1;
        }
    }
    tx.commit().await?;
    Ok(Json(summary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TwoFactorPolicy;
    use crate::common::{App, id};
    use axum::http::StatusCode;
    use sqlx::PgPool;

    #[test]
    fn template_round_trip() {
        let output =
            parse_findings(ImportFormat::Auto, "template.xlsx", &template_bytes().unwrap())
                .unwrap();
        assert_eq!(output.findings.len(), 1);
        let f = &output.findings[0];
        assert_eq!(f.rule_id, "header-check");
        assert_eq!(f.assessment, "Đợt 1");
        assert_eq!(f.severity, "medium");
        assert!(!f.remediation.is_empty());
    }

    #[sqlx::test]
    async fn assignment_visibility_workflow_and_issues(db: PgPool) {
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let project = app.project(&admin, "SEC").await;
        let (uid, dev) = app.account(&admin, "dev@example.com", "user").await;
        let (wid, watcher) = app.account(&admin, "peer@example.com", "user").await;
        let contact = app.call(&admin,"POST","/contacts",json!({"kind":"person","name":"Dev","email":"Dev@example.com","phone":"","department":"","active":true})).await.expect(StatusCode::CREATED);
        let domain = app
            .call(
                &admin,
                "POST",
                "/domains",
                json!({"kind":"domain","name":"example.org","project_id":id(&project)}),
            )
            .await
            .expect(StatusCode::CREATED);
        let row = app.call(&admin,"POST","/vulnerabilities",json!({
            "project_id":id(&project),"title":"Missing header","assignee_contact_id":id(&contact),
            "due_date":"2001-01-01","watchers":[{"user_id":wid}],"assets":[{"domain_id":id(&domain)}]
        })).await.expect(StatusCode::CREATED);
        assert_eq!(row["code"], "SEC-V-001");
        let path = format!("/vulnerabilities/{}", id(&row));
        let mine = app
            .get(&dev, "/vulnerabilities?mine=true&overdue=true&q=HEADER")
            .await
            .expect(StatusCode::OK);
        assert_eq!(mine[0]["id"], row["id"]);
        assert_eq!(mine[0]["can_edit"], false);
        assert_eq!(mine[0]["can_transition_fix"], true);
        let issues = app.get(&dev, "/issues").await.expect(StatusCode::OK);
        assert_eq!(issues[0]["issue"], "vuln_overdue");
        assert_eq!(issues[0]["name"], "Missing header");
        assert_eq!(issues[0]["owner"], "Dev");
        assert_eq!(issues[0]["project"], "SEC");
        let detail = app.get(&watcher, &path).await.expect(StatusCode::OK);
        assert_eq!(detail["assets"][0]["name"], "example.org");
        assert_eq!(detail["watchers"][0]["name"], "user");
        app.call(&watcher, "POST", &format!("{path}/comments"), json!({"body":"Please review"}))
            .await
            .expect(StatusCode::CREATED);
        let file = format!(
            "/attachments?vulnerability_id={}&category=fix_evidence&name=proof.txt",
            id(&row)
        );
        app.call(&watcher, "POST", &file, json!("evidence")).await.expect(StatusCode::FORBIDDEN);
        app.call(&dev, "POST", &file, json!("evidence")).await.expect(StatusCode::CREATED);
        let files = app.get(&watcher, &file).await.expect(StatusCode::OK);
        assert_eq!(files[0]["category"], "fix_evidence");
        let action = format!("{path}/transition");
        app.call(&watcher, "POST", &action, json!({"status":"in_progress"}))
            .await
            .expect(StatusCode::FORBIDDEN);
        app.call(&dev, "POST", &action, json!({"status":"in_progress"}))
            .await
            .expect(StatusCode::OK);
        app.call(&dev, "POST", &action, json!({"status":"fixed","note":"  "}))
            .await
            .expect(StatusCode::UNPROCESSABLE_ENTITY);
        app.call(&dev, "POST", &action, json!({"status":"fixed","note":"done"}))
            .await
            .expect(StatusCode::OK);
        app.call(&dev, "POST", &action, json!({"status":"verified"}))
            .await
            .expect(StatusCode::FORBIDDEN);
        assert_eq!(
            app.get(&dev, "/issues").await.expect(StatusCode::OK)[0]["issue"],
            "vuln_pending_retest"
        );
        let verified = app
            .call(&admin, "POST", &action, json!({"status":"verified"}))
            .await
            .expect(StatusCode::OK);
        assert_eq!(verified["verified_by_name"], "Boss");
        app.call(&admin, "PATCH", &path, json!({"version":1,"title":"stale"}))
            .await
            .expect(StatusCode::CONFLICT);
        let changed = app.call(&admin,"PATCH",&path,json!({"version":verified["version"],"assignee_user_id":uid,"due_date":null,"watchers":[]})).await.expect(StatusCode::OK);
        assert!(changed["due_date"].is_null());
        assert!(changed["assignee_contact_id"].is_null());
        assert_eq!(changed["assignee_user_id"], uid);
        app.get(&watcher, &path).await.expect(StatusCode::NOT_FOUND);
        let detail = app.get(&dev, &path).await.expect(StatusCode::OK);
        assert!(!detail.to_string().contains("enc:v1:"));
        assert!(
            detail["activities"].as_array().unwrap().iter().any(|a| a["kind"] == "assign_change")
        );
        let protected:bool=sqlx::query_scalar("SELECT bool_and(v.title LIKE 'enc:v1:%' AND a.body LIKE 'enc:v1:%' AND a.meta->>'_enc' LIKE 'enc:v1:%') FROM vulnerabilities v JOIN vulnerability_activities a ON a.vulnerability_id=v.id").fetch_one(&app.db).await.unwrap();
        assert!(protected);
    }

    #[sqlx::test]
    async fn project_scope_bulk_sla_and_export(db: PgPool) {
        use axum::{body::Body, http::Request};
        use http_body_util::BodyExt;
        use tower::ServiceExt;
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let a = app.project(&admin, "AA").await;
        let b = app.project(&admin, "BB").await;
        let (uid, manager) = app.account(&admin, "manager@example.com", "user").await;
        let members = format!("/projects/{}/members", id(&a));
        app.call(&admin, "PUT", &members, json!({"members":[{"user_id":uid,"role":"app_bo"}]}))
            .await
            .expect(StatusCode::NO_CONTENT);
        let sla = "/settings/vulnerability-sla";
        let mut settings = app.get(&manager, sla).await.expect(StatusCode::OK);
        settings["critical_days"] = json!(1);
        app.call(&manager, "PUT", sla, settings.clone()).await.expect(StatusCode::FORBIDDEN);
        app.call(&admin, "PUT", sla, settings).await.expect(StatusCode::OK);
        let create = async |title: &str| {
            let body = json!({"project_id":id(&a),"severity":"critical","title":title});
            app.call(&manager, "POST", "/vulnerabilities", body).await.expect(StatusCode::CREATED)
        };
        let (one, two) = tokio::join!(create("=unsafe"), create("Other"));
        assert_ne!(one["seq"], two["seq"]);
        let issues = app.get(&manager, "/issues").await.expect(StatusCode::OK);
        assert_eq!(issues[0]["issue"], "vuln_due_soon");
        let hidden = app
            .call(&admin, "POST", "/vulnerabilities", json!({"project_id":id(&b),"title":"Hidden"}))
            .await
            .expect(StatusCode::CREATED);
        let bulk = "/vulnerabilities/bulk";
        let mut change =
            json!({"action":"assign","ids":[id(&one),id(&hidden)],"assignee_user_id":uid});
        app.call(&manager, "POST", bulk, change.clone()).await.expect(StatusCode::NOT_FOUND);
        let mine = app.get(&manager, "/vulnerabilities?mine=true").await.expect(StatusCode::OK);
        assert_eq!(mine, json!([]));
        change["ids"] = json!([id(&one), id(&two)]);
        let updated = app.call(&manager, "POST", bulk, change).await.expect(StatusCode::OK);
        assert_eq!(updated["updated"], 2);
        let request = Request::get("/api/v1/vulnerabilities/export?format=csv&mine=true")
            .header(header::COOKIE, &manager)
            .body(Body::empty())
            .unwrap();
        let response = app.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let csv = std::str::from_utf8(&bytes).unwrap();
        assert!(csv.starts_with('\u{feff}') && csv.contains("'=unsafe") && !csv.contains("Hidden"));
        let change = json!({"action":"status","ids":[id(&one),id(&two)],"status":"accepted_risk",
                            "note":"approved","accepted_until":"2001-01-01"});
        app.call(&manager, "POST", bulk, change).await.expect(StatusCode::OK);
        let issues = app.get(&manager, "/issues").await.expect(StatusCode::OK);
        assert_eq!(issues[0]["issue"], "vuln_risk_expiring");
        assert_eq!(issues[0]["owner"], "user");
        app.call(&manager, "DELETE", &format!("/vulnerabilities/{}", id(&one)), Value::Null)
            .await
            .expect(StatusCode::NO_CONTENT);
    }

    #[sqlx::test]
    async fn import_preview_commit_rotation_and_rollback(db: PgPool) {
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let project = app.project(&admin, "SCAN").await;
        let other = app.project(&admin, "OTHER").await;
        let csv = "title,severity,assignee,affected_target\nFinding,high,boss,example.org\n";
        let url = format!(
            "/api/v1/vulnerabilities/import/preview?project_id={}&filename=test.csv",
            id(&project)
        );
        let preview = async || {
            let request = axum::http::Request::post(&url)
                .header(header::COOKIE, &admin)
                .body(axum::body::Body::from(csv))
                .unwrap();
            app.send(request).await.expect(StatusCode::OK)["items"][0].clone()
        };
        let mut item = preview().await;
        assert_eq!(item["classification"], "new");
        assert_eq!(item["assignee_name"], "Boss");
        item["action"] = json!("create");
        let commit = "/vulnerabilities/import/commit";
        let input = json!({"project_id":id(&project),"items":[item]});
        app.call(&admin, "POST", commit, input).await.expect(StatusCode::OK);
        let dup = preview().await;
        assert_eq!(dup["classification"], "duplicate_open");
        assert_eq!(dup["existing_code"], "SCAN-V-001");
        let path = format!("/vulnerabilities/{}", dup["existing_id"].as_str().unwrap());
        let saved = app.get(&admin, &path).await.expect(StatusCode::OK);
        assert_eq!(saved["severity"], "high");
        assert!(saved["due_date"].is_string());
        app.call(&admin, "POST", &format!("{path}/transition"), json!({"status":"verified"}))
            .await
            .expect(StatusCode::OK);
        let mut closed = preview().await;
        assert_eq!(closed["classification"], "reopen_candidate");
        closed["action"] = json!("reopen");
        let bad = json!({"project_id":id(&other),"items":[{"title":"rollback","action":"create"},closed]});
        app.call(&admin, "POST", commit, bad).await.expect(StatusCode::FORBIDDEN);
        assert_eq!(
            app.get(&admin, "/vulnerabilities")
                .await
                .expect(StatusCode::OK)
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let good = json!({"project_id":id(&project),"items":[closed]});
        let result = app.call(&admin, "POST", commit, good).await.expect(StatusCode::OK);
        assert_eq!(result["reopened"], 1);
        let new = Cipher::from_hex(&"12".repeat(32)).unwrap();
        crate::crypto_migrate::migrate(&app.db, &app.cipher, Some(&new)).await.unwrap();
        let index: Vec<u8> = sqlx::query_scalar("SELECT fingerprint_bidx FROM vulnerabilities")
            .fetch_one(&app.db)
            .await
            .unwrap();
        assert_eq!(
            index,
            new.index("vulnerabilities", "fingerprint", &fingerprint("", "Finding", "example.org"))
        );
    }
}
