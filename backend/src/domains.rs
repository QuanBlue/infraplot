//! Domains, SSL certificates, software/cloud licenses, and an encrypted certificate file vault.

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::get,
};
use chrono::{DateTime, NaiveDate, Utc};
use rust_xlsxwriter::{Color, Format, Workbook};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    crud::{self, Edit, Table},
    error::{ApiError, ApiResult, Body, text},
    ipam, monitor,
    monitor::web::Scheme,
    security::safe_spreadsheet_cell,
    table,
};

const MAX_CERT_BYTES: usize = 5 * 1024 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/domains", get(list).post(create))
        .route("/domains/export", get(export_xlsx))
        .route("/domains/{id}", patch_delete())
        .route("/domains/{id}/monitor", get(monitor::details).put(monitor::settings::configure))
        .route("/domains/{id}/monitor/test", axum::routing::post(monitor::settings::test))
        .route("/domains/{id}/monitor/resume", axum::routing::post(monitor::settings::resume))
        .route("/domains/{id}/check", axum::routing::post(monitor::check_now))
        .route("/domains/{id}/files", get(list_files))
}

pub fn file_upload_routes() -> Router<AppState> {
    Router::new()
        .route("/domains/{id}/files", axum::routing::post(upload_file))
        .route("/domain-files/{id}", get(download_file).delete(delete_file))
        .layer(DefaultBodyLimit::max(MAX_CERT_BYTES))
}

fn patch_delete() -> axum::routing::MethodRouter<AppState> {
    axum::routing::patch(update).delete(remove)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum DomainKind {
    Domain,
    Ssl,
    License,
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct DomainRow {
    pub id: Uuid,
    pub kind: DomainKind,
    pub name: String,
    pub project_id: Option<Uuid>,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub server_id: Option<Uuid>,
    pub server: Option<String>,
    #[serde(default)]
    pub record_type: String,
    #[serde(default)]
    pub proxied: bool,
    #[serde(default)]
    pub zero_trust: bool,
    #[serde(default)]
    pub port: Option<i32>,
    #[serde(default)]
    pub path: String,
    pub target: String,
    pub provider: String,
    pub expires_on: Option<NaiveDate>,
    pub auto_renew: bool,
    #[ts(type = "number | null")]
    pub cost: Option<i64>,
    pub currency: String,
    pub note: String,
    pub file_count: i32,
    #[ts(optional = nullable)]
    pub monitoring: Option<bool>,
    #[ts(optional = nullable)]
    pub paused: Option<bool>,
    #[ts(optional = nullable)]
    pub healthy: Option<bool>,
    #[ts(optional = nullable)]
    pub failing_since: Option<DateTime<Utc>>,
    #[ts(optional = nullable)]
    pub failure_reason: Option<i16>,
    #[ts(optional = nullable)]
    pub failure_status: Option<i16>,
    #[ts(optional = nullable)]
    pub check_type: Option<monitor::CheckType>,
    /// Share of good checks in the last 24 hours, only in the list.
    #[ts(optional = nullable)]
    pub uptime: Option<f64>,
    #[ts(optional = nullable)]
    pub live_until: Option<NaiveDate>,
    #[ts(optional = nullable)]
    pub file_until: Option<NaiveDate>,
    /// Which certificate counts and its last day: `live`, `file`, or `stale` for an old live reading.
    /// Behind a proxy it is `origin`, `file` or `origin_stale`, never the one of the proxy.
    #[ts(optional = nullable)]
    pub cert_source: Option<String>,
    #[ts(optional = nullable)]
    pub cert_until: Option<NaiveDate>,

    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub protocol: Scheme,
}

impl DomainRow {
    fn redact_files(&mut self, user: &User) {
        if !user.can_access_domain_files(self.project_id) {
            self.file_count = 0;
            self.file_until = None;
            if self.cert_source.as_deref() == Some("file") {
                self.cert_source = None;
                self.cert_until = None;
            }
        }
    }
}

fn default_currency() -> String {
    "VND".into()
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct DomainInput {
    pub kind: DomainKind,
    pub name: String,
    pub project_id: Option<Uuid>,
    pub server_id: Option<Uuid>,
    #[serde(default)]
    pub record_type: String,
    #[serde(default)]
    pub proxied: bool,
    #[serde(default)]
    pub zero_trust: bool,
    #[ts(optional = nullable)]
    pub protocol: Option<Scheme>,
    #[serde(default)]
    pub port: Option<i32>,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub provider: String,
    pub expires_on: Option<NaiveDate>,
    #[serde(default)]
    pub auto_renew: bool,
    #[ts(type = "number | null")]
    pub cost: Option<i64>,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    pub note: String,
}

const TABLE: Table = table!(
    "domain",
    "domains",
    "kind, name, project_id, server_id, record_type, proxied, zero_trust, protocol, port, path, target, provider, expires_on, auto_renew, cost, currency, note",
    "",
    ("name", "Tên miền / chứng chỉ này đã tồn tại.")
);

fn is_cloudflare(provider: &str) -> bool {
    provider.to_ascii_lowercase().contains("cloudflare")
}

fn split_host_port(raw: &str) -> (&str, Option<&str>) {
    if let Some((host, port)) = raw.rsplit_once(':')
        && !host.is_empty()
        && !host.contains(':')
        && !port.is_empty()
        && port.bytes().all(|b| b.is_ascii_digit())
    {
        return (host, Some(port));
    }
    (raw, None)
}

fn clean_path(raw: &str) -> ApiResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "/" {
        return Ok(String::new());
    }
    let normalized =
        if trimmed.starts_with('/') { trimmed.to_string() } else { format!("/{trimmed}") };
    if normalized.chars().count() > 200
        || normalized.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '?' | '#'))
    {
        return Err(ApiError::invalid("path", "Subpath không hợp lệ (vd: /cms, /api/v1)."));
    }
    Ok(normalized)
}

fn clean_input(input: &mut DomainInput) -> ApiResult<()> {
    input.name = text("name", &input.name, 1, 200)?;
    input.provider = text("provider", &input.provider, 0, 200)?;
    if input.kind == DomainKind::Domain {
        let mut address = input.name.as_str();
        let url = if let Some((scheme, rest)) =
            address.split_once("://").filter(|(scheme, _)| !scheme.contains('/'))
        {
            input.protocol = Some(match scheme.to_ascii_lowercase().as_str() {
                "http" => Scheme::Http,
                "https" => Scheme::Https,
                _ => return Err(ApiError::InvalidDomain),
            });
            address = rest;
            true
        } else {
            false
        };
        if (url || input.path.trim().is_empty())
            && let Some((host_port, rest)) = address.split_once('/')
            && !host_port.is_empty()
        {
            if !url || !rest.is_empty() {
                input.path = format!("/{rest}");
            }
            address = host_port;
        }
        if url || input.port.is_none() {
            let (host, maybe_port) = split_host_port(address);
            if let Some(port_str) = maybe_port {
                let parsed: i32 = port_str.parse().map_err(|_| {
                    ApiError::invalid("port", "Cổng phải nằm trong khoảng 1–65535.")
                })?;
                input.port = Some(parsed);
                address = host;
            }
        }
        if let Some(port) = input.port
            && !(1..=65535).contains(&port)
        {
            return Err(ApiError::invalid("port", "Cổng phải nằm trong khoảng 1–65535."));
        }
        input.path = clean_path(&input.path)?;
        input.name =
            ipam::check_hostname("name", address, true).map_err(|_| ApiError::InvalidDomain)?;
        input.record_type = input.record_type.trim().to_ascii_uppercase();
        if !is_cloudflare(&input.provider) {
            input.zero_trust = false;
        }
    } else {
        input.protocol = Some(Scheme::Https);
        input.record_type.clear();
        input.proxied = false;
        input.zero_trust = false;
        input.port = None;
        input.path.clear();
    }
    input.target = match input.record_type.as_str() {
        "" | "A" | "AAAA" | "CNAME" => {
            let target = text("target", &input.target, 0, 200)?;
            if !target.is_empty()
                && ipam::parse_ip("target", &target).is_err()
                && ipam::check_hostname("target", &target, false).is_err()
            {
                return Err(ApiError::invalid(
                    "target",
                    "Trỏ tới phải là địa chỉ IP hoặc tên miền hợp lệ.",
                ));
            }
            target
        }
        "TXT" | "MX" | "SRV" | "NS" | "CAA" | "PTR" => text("target", &input.target, 0, 500)?,
        _ => return Err(ApiError::invalid("record_type", "Loại bản ghi DNS không hợp lệ.")),
    };
    input.note = text("note", &input.note, 0, 5000)?;
    if input.cost.is_some_and(|c| c < 0) {
        return Err(ApiError::invalid("cost", "Chi phí không được âm."));
    }
    let currency = input.currency.trim().to_ascii_uppercase();
    input.currency = if currency.is_empty() {
        default_currency()
    } else if currency.len() <= 10 && currency.chars().all(|c| c.is_ascii_uppercase()) {
        currency
    } else {
        return Err(ApiError::invalid("currency", "Đơn vị tiền tệ không hợp lệ."));
    };
    Ok(())
}

fn can_edit(user: &User, project_id: Option<Uuid>) -> bool {
    match project_id {
        Some(pid) => user.can_edit_project_servers(pid) || user.can(Permission::ProjectsEdit),
        None => user.can(Permission::ServersEdit) || user.can(Permission::ProjectsEdit),
    }
}

async fn require_edit(
    db: &mut PgConnection,
    user: &User,
    project_id: Option<Uuid>,
) -> ApiResult<()> {
    if !can_edit(user, project_id) {
        return Err(ApiError::Forbidden);
    }
    if let Some(pid) = project_id {
        crate::projects::require_visible(db, user, pid).await?;
    }
    Ok(())
}

pub(crate) async fn lock_for_edit(
    db: &mut PgConnection,
    user: &User,
    id: Uuid,
) -> ApiResult<Option<Uuid>> {
    let project_id = sqlx::query_scalar("SELECT project_id FROM domains WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    require_edit(db, user, project_id).await?;
    Ok(project_id)
}

// Moving or deleting the parent also transfers or deletes all of its files.
// The caller holds the domain lock, which serializes this check with uploads.
async fn require_file_transfer(
    db: &mut PgConnection,
    user: &User,
    id: Uuid,
    project_id: Option<Uuid>,
) -> ApiResult<()> {
    if !user.can_access_domain_files(project_id)
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM domain_files WHERE domain_id = $1)",
        )
        .bind(id)
        .fetch_one(db)
        .await?
    {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

async fn check_server(db: &mut PgConnection, user: &User, input: &DomainInput) -> ApiResult<()> {
    if let Some(id) = input.server_id {
        let project = crate::servers::require_visible(db, user, id).await?;
        if input.project_id.is_some_and(|pid| pid != project) {
            return Err(ApiError::invalid("server_id", "Server phải thuộc dự án này."));
        }
    }
    Ok(())
}

#[tracing::instrument(skip_all, fields(endpoint = "/domains", table = "domains"))]
async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<DomainRow>>> {
    // Hourly totals: 24 rows per monitor instead of up to 1440 heartbeats.
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(rec) || jsonb_build_object('check_type', m.check_type, 'uptime', u.uptime,
                'failing_since', CASE WHEN m.healthy IS FALSE AND NOT m.paused THEN m.failing_since END,
                'failure_reason', coalesce(b.reason, e.reason), 'failure_status', CASE WHEN b.reason IS NULL THEN e.status ELSE b.status END)
         FROM domain_rows rec LEFT JOIN tls_monitors m ON m.id = rec.id AND m.enabled
         LEFT JOIN LATERAL (
             SELECT reason, status FROM tls_heartbeats
             WHERE domain_id = m.id AND m.healthy IS FALSE AND NOT m.paused
             ORDER BY checked_at DESC LIMIT 1
         ) b ON true
         LEFT JOIN LATERAL (
             SELECT reason, status FROM tls_events
             WHERE domain_id = m.id AND m.healthy IS FALSE AND NOT m.paused AND event = 1 AND b.reason IS NULL
             ORDER BY occurred_at DESC LIMIT 1
         ) e ON true
         LEFT JOIN (SELECT domain_id, sum(up)::float8 / sum(checks) AS uptime FROM tls_hours
                    WHERE hour > now() - interval '24 hours' GROUP BY domain_id) u ON u.domain_id = m.id
         WHERE $1 OR rec.project_id IS NULL
            OR rec.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut rows: Vec<DomainRow> = state.cipher.decode_all("domains", rows)?;
    for row in &mut rows {
        row.redact_files(&user);
    }
    rows.sort_by_key(|r| {
        (r.expires_on.is_none(), r.expires_on, r.name.to_lowercase(), r.port, r.path.to_lowercase())
    });
    Ok(Json(rows))
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(mut input): Body<DomainInput>,
) -> ApiResult<(StatusCode, Json<DomainRow>)> {
    let mut tx = state.db.begin().await?;
    require_edit(&mut tx, &user, input.project_id).await?;
    clean_input(&mut input)?;
    input.protocol = Some(input.protocol.unwrap_or_default());
    check_server(&mut tx, &user, &input).await?;
    let id = Uuid::now_v7();
    let row = crud::insert(&state.cipher, &mut tx, &TABLE, id, &input).await?;
    sqlx::query("UPDATE domains SET manual_expiry=expires_on WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "create", "domain", id, row).await?;
    let saved = sqlx::query_scalar("SELECT to_jsonb(rec) FROM domain_rows rec WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let mut saved: DomainRow = state.cipher.decode("domains", saved)?;
    saved.redact_files(&user);
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(saved)))
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<Edit<DomainInput>>,
) -> ApiResult<Json<DomainRow>> {
    let mut tx = state.db.begin().await?;
    let current = lock_for_edit(&mut tx, &user, id).await?;
    if current != input.data.project_id {
        require_edit(&mut tx, &user, input.data.project_id).await?;
        require_file_transfer(&mut tx, &user, id, current).await?;
        require_file_transfer(&mut tx, &user, id, input.data.project_id).await?;
    }
    clean_input(&mut input.data)?;
    check_server(&mut tx, &user, &input.data).await?;
    let before = crud::lock(&state.cipher, &mut tx, &TABLE, id, input.version).await?;
    if input.data.protocol.is_none() {
        input.data.protocol =
            Some(serde_json::from_value(before["protocol"].clone()).map_err(ApiError::internal)?);
    }
    let after = crud::update(&state.cipher, &mut tx, &TABLE, id, &input.data).await?;
    let changed = |fields: &[&str]| fields.iter().any(|f| before[*f] != after[*f]);
    // A stored sign-in was given for one host. For other parts of the address and for a move, the
    // person must be allowed to use it; otherwise it could be sent to a place of their choice.
    if changed(&["name", "kind"])
        || (changed(&["port", "path", "project_id"])
            && !(user.can_access_domain_files(current)
                && user.can_access_domain_files(input.data.project_id)))
    {
        monitor::settings::drop_account(&state, &mut tx, &user, id).await?;
    }
    if changed(&["name", "port", "kind"]) {
        if input.data.kind == DomainKind::License {
            sqlx::query("DELETE FROM tls_monitors WHERE id=$1").bind(id).execute(&mut *tx).await?;
        } else {
            sqlx::query("UPDATE tls_monitors SET live=NULL,live_until=NULL,read_at=NULL,failing_since=NULL,healthy=NULL,failures=0,lease=NULL,next_check=now() WHERE id=$1").bind(id).execute(&mut *tx).await?;
        }
        monitor::forget(&mut tx, id).await?;
    }
    if changed(&["name", "port", "kind", "target", "proxied", "zero_trust"]) {
        monitor::settings::forget_origin(&mut tx, id).await?;
    }
    // The form sends back the certificate's date. Only a date someone typed is a manual one.
    sqlx::query(
        "UPDATE domains SET updated_at=now(),manual_expiry=CASE WHEN kind='ssl' AND $2 AND EXISTS
            (SELECT FROM domain_rows WHERE id=$1 AND cert_until IS NOT NULL)
          THEN manual_expiry ELSE expires_on END WHERE id=$1",
    )
    .bind(id)
    .bind(before["expires_on"] == after["expires_on"])
    .execute(&mut *tx)
    .await?;
    monitor::sync(&mut tx, id).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "domain",
        id,
        json!({ "before": before, "after": after }),
    )
    .await?;
    let saved = sqlx::query_scalar("SELECT to_jsonb(rec) FROM domain_rows rec WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let mut saved: DomainRow = state.cipher.decode("domains", saved)?;
    saved.redact_files(&user);
    tx.commit().await?;
    Ok(Json(saved))
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let project_id = lock_for_edit(&mut tx, &user, id).await?;
    require_file_transfer(&mut tx, &user, id, project_id).await?;
    let name: String = sqlx::query_scalar("DELETE FROM domains WHERE id = $1 RETURNING name")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let name = state.cipher.decrypt_text(&format!("domains.name:{id}"), &name)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "domain",
        id,
        json!({ "name": name }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct DomainFile {
    pub id: Uuid,
    pub domain_id: Uuid,
    pub name: String,
    pub kind: String,
    pub size: i32,
    pub uploaded_by: String,
    #[sqlx(skip)]
    pub certificate: Option<monitor::Certificate>,
    pub created_at: DateTime<Utc>,
}

pub(crate) fn cert_context(id: Uuid) -> String {
    format!("cert-file:{id}")
}

fn detect_file_kind(name: &str) -> &'static str {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "key" | "ppk" => "key",
        "pfx" | "p12" | "jks" | "zip" => "bundle",
        "crt" | "cer" | "pem" | "der" | "ca-bundle" | "csr" => "cert",
        "lic" | "license" | "xml" | "json" => "license",
        _ => "other",
    }
}

async fn require_file_access(
    db: &mut PgConnection,
    user: &User,
    project_id: Option<Uuid>,
) -> ApiResult<()> {
    if let Some(pid) = project_id {
        crate::projects::require_visible(db, user, pid).await?;
    }
    if !user.can_access_domain_files(project_id) {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

async fn lock_for_files(db: &mut PgConnection, user: &User, domain_id: Uuid) -> ApiResult<()> {
    let project_id = sqlx::query_scalar("SELECT project_id FROM domains WHERE id = $1 FOR UPDATE")
        .bind(domain_id)
        .fetch_one(&mut *db)
        .await?;
    require_file_access(db, user, project_id).await
}

async fn list_files(
    user: User,
    State(state): State<AppState>,
    Path(domain_id): Path<Uuid>,
) -> ApiResult<Json<Vec<DomainFile>>> {
    let mut tx = state.db.begin().await?;
    lock_for_files(&mut tx, &user, domain_id).await?;
    let files = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT id, domain_id, name, kind, size, uploaded_by, created_at, certificate
         FROM domain_files WHERE domain_id = $1 ORDER BY created_at DESC) rec",
    )
    .bind(domain_id)
    .fetch_all(&mut *tx)
    .await?;
    let files: Vec<DomainFile> = state.cipher.decode_all("domain_files", files)?;
    tx.commit().await?;
    Ok(Json(files))
}

#[derive(Deserialize)]
struct UploadQuery {
    name: String,
    #[serde(default)]
    kind: Option<String>,
}

async fn upload_file(
    user: User,
    State(state): State<AppState>,
    Path(domain_id): Path<Uuid>,
    Query(query): Query<UploadQuery>,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<DomainFile>)> {
    if body.is_empty() {
        return Err(ApiError::invalid("file", "File rỗng."));
    }
    if body.len() > MAX_CERT_BYTES {
        return Err(ApiError::invalid("file", "File tối đa 5 MB."));
    }
    let name = text("name", &query.name, 1, 200)?;
    let kind = match query.kind.as_deref() {
        Some(k @ ("cert" | "key" | "bundle" | "license" | "other")) => k,
        _ => detect_file_kind(&name),
    };
    let mut tx = state.db.begin().await?;
    lock_for_files(&mut tx, &user, domain_id).await?;
    let id = Uuid::now_v7();
    let sealed = state.cipher.encrypt(&cert_context(id), &body)?;
    let mut file: DomainFile = sqlx::query_as(
        "INSERT INTO domain_files (id, domain_id, name, kind, size, data, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, domain_id, name, kind, size, uploaded_by, created_at",
    )
    .bind(id)
    .bind(domain_id)
    .bind(state.cipher.encrypt_text(&format!("domain_files.name:{id}"), &name)?)
    .bind(kind)
    .bind(body.len() as i32)
    .bind(sealed)
    .bind(state.cipher.encrypt_text(&format!("domain_files.uploaded_by:{id}"), &user.email)?)
    .fetch_one(&mut *tx)
    .await?;
    file.certificate = monitor::attach(&state, &mut tx, domain_id, id, &body).await?;
    file.name = name.clone();
    file.uploaded_by = user.email.clone();
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "upload_cert",
        "domain",
        domain_id,
        json!({ "file_id": id, "name": name, "kind": kind }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(file)))
}

async fn download_file(
    user: User,
    State(state): State<AppState>,
    Path(file_id): Path<Uuid>,
) -> ApiResult<impl IntoResponse> {
    let mut tx = state.db.begin().await?;
    let (domain_id, name, data, project_id): (Uuid, String, Vec<u8>, Option<Uuid>) =
        sqlx::query_as(
            "SELECT f.domain_id, f.name, f.data, d.project_id
             FROM domain_files f JOIN domains d ON d.id = f.domain_id
             WHERE f.id = $1 FOR SHARE OF d",
        )
        .bind(file_id)
        .fetch_one(&mut *tx)
        .await?;
    require_file_access(&mut tx, &user, project_id).await?;
    let name = state.cipher.decrypt_text(&format!("domain_files.name:{file_id}"), &name)?;
    let plain = state.cipher.decrypt(&cert_context(file_id), &data)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "download_cert",
        "domain",
        domain_id,
        json!({ "file_id": file_id, "name": name }),
    )
    .await?;
    tx.commit().await?;
    let safe = crate::security::sanitize_filename(&name);
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{safe}\"")),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        plain,
    ))
}

async fn delete_file(
    user: User,
    State(state): State<AppState>,
    Path(file_id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (domain_id, name, project_id): (Uuid, String, Option<Uuid>) = sqlx::query_as(
        "SELECT f.domain_id, f.name, d.project_id
         FROM domain_files f JOIN domains d ON d.id = f.domain_id
         WHERE f.id = $1 FOR UPDATE OF d",
    )
    .bind(file_id)
    .fetch_one(&mut *tx)
    .await?;
    require_file_access(&mut tx, &user, project_id).await?;
    let name = state.cipher.decrypt_text(&format!("domain_files.name:{file_id}"), &name)?;
    sqlx::query("DELETE FROM domain_files WHERE id = $1").bind(file_id).execute(&mut *tx).await?;
    monitor::sync(&mut tx, domain_id).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete_cert",
        "domain",
        domain_id,
        json!({ "file_id": file_id, "name": name }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct DomainExportQuery {
    project_id: Option<Uuid>,
    kind: Option<String>,
}

async fn export_xlsx(
    user: User,
    State(state): State<AppState>,
    Query(query): Query<DomainExportQuery>,
) -> ApiResult<impl IntoResponse> {
    let rows = sqlx::query_scalar("SELECT to_jsonb(rec) FROM domain_rows rec
         WHERE ($1 OR project_id IS NULL OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
           AND ($3::uuid IS NULL OR project_id = $3)
           AND ($4::text IS NULL OR kind = $4)",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(query.project_id)
    .bind(query.kind.as_deref().filter(|k| !k.is_empty() && *k != "all"))
    .fetch_all(&state.db)
    .await?;
    let mut rows: Vec<DomainRow> = state.cipher.decode_all("domains", rows)?;
    for row in &mut rows {
        row.redact_files(&user);
    }
    rows.sort_by_key(|r| {
        (r.expires_on.is_none(), r.expires_on, r.name.to_lowercase(), r.port, r.path.to_lowercase())
    });

    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_name("Domains_SSL_Licenses")?;
    let head = Format::new()
        .set_bold()
        .set_background_color(Color::RGB(0xF1F5F9))
        .set_font_color(Color::RGB(0x0F172A));
    for (c, h) in [
        "STT",
        "Loại",
        "Tên miền / Chứng chỉ / License",
        "Port",
        "Subpath",
        "Dự án",
        "Server",
        "Trỏ tới / Giá trị",
        "Nhà cung cấp / CA",
        "Ngày hết hạn",
        "Tự gia hạn",
        "Chi phí",
        "Tiền tệ",
        "File Cert",
        "Ghi chú",
        "Loại bản ghi",
        "Proxy",
        "Zero Trust",
        "Protocol",
    ]
    .iter()
    .enumerate()
    {
        sheet.write_string_with_format(0, c as u16, *h, &head)?;
    }
    for (i, r) in rows.iter().enumerate() {
        let row = (i + 1) as u32;
        let kind = match r.kind {
            DomainKind::Domain => "Domain",
            DomainKind::Ssl => "SSL",
            DomainKind::License => "License",
        };
        sheet.write_number(row, 0, (i + 1) as f64)?;
        sheet.write_string(row, 1, kind)?;
        sheet.write_string(row, 2, safe_spreadsheet_cell(&r.name))?;
        if let Some(port) = r.port {
            sheet.write_number(row, 3, port as f64)?;
        }
        sheet.write_string(row, 4, safe_spreadsheet_cell(&r.path))?;
        sheet.write_string(row, 5, safe_spreadsheet_cell(r.project.as_deref().unwrap_or("")))?;
        sheet.write_string(row, 6, safe_spreadsheet_cell(r.server.as_deref().unwrap_or("")))?;
        sheet.write_string(row, 7, safe_spreadsheet_cell(&r.target))?;
        sheet.write_string(row, 8, safe_spreadsheet_cell(&r.provider))?;
        sheet.write_string(row, 9, r.expires_on.map(|d| d.to_string()).unwrap_or_default())?;
        sheet.write_string(row, 10, if r.auto_renew { "Có" } else { "Không" })?;
        if let Some(cost) = r.cost {
            sheet.write_number(row, 11, cost as f64)?;
        }
        sheet.write_string(row, 12, safe_spreadsheet_cell(&r.currency))?;
        sheet.write_number(row, 13, r.file_count as f64)?;
        sheet.write_string(row, 14, safe_spreadsheet_cell(&r.note))?;
        if r.kind == DomainKind::Domain {
            sheet.write_string(
                row,
                18,
                if r.protocol == Scheme::Http { "HTTP" } else { "HTTPS" },
            )?;
            sheet.write_string(row, 15, safe_spreadsheet_cell(&r.record_type))?;
            sheet.write_string(row, 16, if r.proxied { "Proxied" } else { "DNS only" })?;
            if is_cloudflare(&r.provider) {
                sheet.write_string(row, 17, if r.zero_trust { "Có" } else { "Không" })?;
            }
        }
    }
    sheet.autofit();
    let bytes = book.save_to_buffer()?;
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
            (header::CONTENT_DISPOSITION, "attachment; filename=\"domains-ssl-licenses.xlsx\""),
        ],
        bytes,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn domain() -> DomainInput {
        serde_json::from_value(json!({ "kind": "domain", "name": "api.example.com" })).unwrap()
    }

    #[test]
    fn legacy_domain_defaults_to_dns_only() {
        let mut input = domain();
        clean_input(&mut input).unwrap();
        assert!(input.record_type.is_empty());
        assert!(!input.proxied);
        assert!(!input.zero_trust);
    }

    #[test]
    fn address_records_normalize_type_and_validate_target() {
        for (record_type, target) in [
            ("", "example.com"),
            ("A", "192.0.2.1"),
            ("AAAA", "2001:db8::1"),
            ("CNAME", "origin.example.com"),
        ] {
            let mut input = domain();
            input.record_type = format!("  {} ", record_type.to_ascii_lowercase());
            input.target = format!(" {target} ");
            clean_input(&mut input).unwrap();
            assert_eq!(input.record_type, record_type);
            assert_eq!(input.target, target);

            input.target = "invalid target".into();
            assert!(matches!(
                clean_input(&mut input),
                Err(ApiError::Invalid { field: "target", .. })
            ));
            input.target = format!("{}com", "abc.".repeat(50));
            assert!(matches!(
                clean_input(&mut input),
                Err(ApiError::Invalid { field: "target", .. })
            ));
        }
    }

    #[test]
    fn text_records_allow_up_to_500_characters() {
        for record_type in ["TXT", "MX", "SRV", "NS", "CAA", "PTR"] {
            let mut input = domain();
            input.record_type = record_type.into();
            input.target = "a b =".repeat(100);
            clean_input(&mut input).unwrap();
            assert_eq!(input.target.chars().count(), 500);
            input.target.push('x');
            assert!(matches!(
                clean_input(&mut input),
                Err(ApiError::Invalid { field: "target", .. })
            ));
        }
    }

    #[test]
    fn unknown_record_type_is_rejected() {
        let mut input = domain();
        input.record_type = "INVALID".into();
        assert!(matches!(
            clean_input(&mut input),
            Err(ApiError::Invalid { field: "record_type", .. })
        ));
    }

    #[test]
    fn only_cloudflare_domains_keep_zero_trust_but_other_providers_can_proxy() {
        let mut input = domain();
        input.provider = "Managed by CloudFlare DNS".into();
        input.proxied = true;
        input.zero_trust = true;
        clean_input(&mut input).unwrap();
        assert!(input.proxied);
        assert!(input.zero_trust);

        input.provider = "Other CDN".into();
        clean_input(&mut input).unwrap();
        assert!(input.proxied);
        assert!(!input.zero_trust);
    }

    #[test]
    fn non_domains_discard_dns_fields() {
        for kind in [DomainKind::Ssl, DomainKind::License] {
            let mut input = domain();
            input.kind = kind;
            input.name = "Example subscription".into();
            input.provider = "Cloudflare".into();
            input.record_type = "TXT".into();
            input.proxied = true;
            input.zero_trust = true;
            input.port = Some(8443);
            input.path = "/admin".into();
            clean_input(&mut input).unwrap();
            assert!(input.record_type.is_empty());
            assert!(!input.proxied);
            assert!(!input.zero_trust);
            assert!(input.port.is_none());
            assert!(input.path.is_empty());
        }
    }

    #[test]
    fn domain_ports_and_paths_are_validated_and_split_from_name() {
        let mut input = domain();
        input.port = Some(8443);
        input.path = "cms/v2".into();
        clean_input(&mut input).unwrap();
        assert_eq!(input.port, Some(8443));
        assert_eq!(input.path, "/cms/v2");

        let mut root_slash = domain();
        root_slash.path = " / ".into();
        clean_input(&mut root_slash).unwrap();
        assert!(root_slash.path.is_empty());

        let mut split = domain();
        split.name = "vinamilk.dmsone.vn:9090/api/v1".into();
        clean_input(&mut split).unwrap();
        assert_eq!(split.name, "vinamilk.dmsone.vn");
        assert_eq!(split.port, Some(9090));
        assert_eq!(split.path, "/api/v1");

        let mut bad_path = domain();
        bad_path.path = "/bad path?x=1".into();
        assert!(matches!(clean_input(&mut bad_path), Err(ApiError::Invalid { field: "path", .. })));

        for bad in [0, -1, 65536] {
            let mut invalid = domain();
            invalid.port = Some(bad);
            assert!(matches!(
                clean_input(&mut invalid),
                Err(ApiError::Invalid { field: "port", .. })
            ));
        }
    }
}
