//! Firewall & NAT Matrix with Excel Firewall Change Request export.

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::{get, patch},
};
use chrono::{DateTime, Utc};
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
    ipam,
    security::safe_spreadsheet_cell,
    table,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/firewall", get(list).post(create))
        .route("/firewall/export", get(export_xlsx))
        .route("/firewall/{id}", patch(update).delete(remove))
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct FirewallRow {
    pub id: Uuid,
    pub project_id: Option<Uuid>,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub direction: String,
    pub action: String,
    pub source: String,
    pub destination: String,
    pub port: String,
    pub protocol: String,
    pub nat_public: String,
    pub nat_private: String,
    #[ts(type = "\"draft\" | \"pending\" | \"active\" | \"closed\"")]
    pub status: String,
    pub ticket: String,
    pub requester: String,
    pub note: String,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct FirewallInput {
    pub project_id: Option<Uuid>,
    pub direction: String,
    pub action: String,
    pub source: String,
    pub destination: String,
    pub port: String,
    pub protocol: String,
    #[serde(default)]
    pub nat_public: String,
    #[serde(default)]
    pub nat_private: String,
    pub status: String,
    #[serde(default)]
    pub ticket: String,
    #[serde(default)]
    pub requester: String,
    #[serde(default)]
    pub note: String,
}

const TABLE: Table = table!(
    "firewall_rule",
    "firewall_rules",
    "project_id, direction, action, source, destination, port, protocol, nat_public, nat_private,
     status, ticket, requester, note",
    "",
    ("id", "Luật firewall đã tồn tại.")
);

fn clean(input: &mut FirewallInput) -> ApiResult<()> {
    if !matches!(input.direction.as_str(), "inbound" | "outbound" | "internal") {
        return Err(ApiError::invalid("direction", "Chiều không hợp lệ."));
    }
    if !matches!(input.action.as_str(), "allow" | "deny") {
        return Err(ApiError::invalid("action", "Hành động không hợp lệ."));
    }
    if !matches!(input.protocol.as_str(), "tcp" | "udp" | "tcp/udp" | "icmp" | "any") {
        return Err(ApiError::invalid("protocol", "Giao thức không hợp lệ."));
    }
    if !matches!(input.status.as_str(), "draft" | "pending" | "active" | "closed") {
        return Err(ApiError::invalid("status", "Trạng thái không hợp lệ."));
    }
    input.source = text("source", &input.source, 1, 300)?;
    input.destination = text("destination", &input.destination, 1, 300)?;
    input.port = ipam::check_ports("port", &text("port", &input.port, 0, 120)?)?;
    input.nat_public = text("nat_public", &input.nat_public, 0, 120)?;
    if !input.nat_public.is_empty() {
        input.nat_public = ipam::parse_ip("nat_public", &input.nat_public)?.to_string();
    }
    input.nat_private = text("nat_private", &input.nat_private, 0, 120)?;
    if !input.nat_private.is_empty() {
        input.nat_private = ipam::parse_ip("nat_private", &input.nat_private)?.to_string();
    }
    input.ticket = text("ticket", &input.ticket, 0, 100)?;
    input.requester = text("requester", &input.requester, 0, 150)?;
    input.note = text("note", &input.note, 0, 2000)?;
    Ok(())
}

pub(crate) fn can_edit(user: &User, project_id: Option<Uuid>) -> bool {
    match project_id {
        Some(pid) => user.can_edit_project_servers(pid) || user.can(Permission::NetworksEdit),
        None => user.can(Permission::NetworksEdit) || user.can(Permission::ServersEdit),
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

async fn lock_for_edit(db: &mut PgConnection, user: &User, id: Uuid) -> ApiResult<Option<Uuid>> {
    let project_id =
        sqlx::query_scalar("SELECT project_id FROM firewall_rules WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *db)
            .await?;
    require_edit(db, user, project_id).await?;
    Ok(project_id)
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<FirewallRow>>> {
    let rows = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT * FROM firewall_rows
         WHERE $1 OR project_id IS NULL OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)
         ORDER BY created_at DESC) rec",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let rows: Vec<FirewallRow> = state.cipher.decode_all("firewall_rules", rows)?;
    Ok(Json(rows))
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(mut input): Body<FirewallInput>,
) -> ApiResult<(StatusCode, Json<FirewallRow>)> {
    let mut tx = state.db.begin().await?;
    require_edit(&mut tx, &user, input.project_id).await?;
    clean(&mut input)?;
    let id = Uuid::now_v7();
    let row = crud::insert(&state.cipher, &mut tx, &TABLE, id, &input).await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "create", "firewall_rule", id, row).await?;
    let saved = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT * FROM firewall_rows WHERE id = $1) rec",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let saved: FirewallRow = state.cipher.decode("firewall_rules", saved)?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(saved)))
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<Edit<FirewallInput>>,
) -> ApiResult<Json<FirewallRow>> {
    let mut tx = state.db.begin().await?;
    let current = lock_for_edit(&mut tx, &user, id).await?;
    if current != input.data.project_id {
        require_edit(&mut tx, &user, input.data.project_id).await?;
    }
    clean(&mut input.data)?;
    let before = crud::lock(&state.cipher, &mut tx, &TABLE, id, input.version).await?;
    let after = crud::update(&state.cipher, &mut tx, &TABLE, id, &input.data).await?;
    sqlx::query("UPDATE firewall_rules SET updated_at = now() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "firewall_rule",
        id,
        json!({ "before": before, "after": after }),
    )
    .await?;
    let saved = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT * FROM firewall_rows WHERE id = $1) rec",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let saved: FirewallRow = state.cipher.decode("firewall_rules", saved)?;
    tx.commit().await?;
    Ok(Json(saved))
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    lock_for_edit(&mut tx, &user, id).await?;
    sqlx::query("DELETE FROM firewall_rules WHERE id = $1").bind(id).execute(&mut *tx).await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "firewall_rule", id, json!({}))
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ExportQuery {
    project_id: Option<Uuid>,
    status: Option<String>,
}

async fn export_xlsx(
    user: User,
    State(state): State<AppState>,
    Query(query): Query<ExportQuery>,
) -> ApiResult<impl IntoResponse> {
    let rows = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT * FROM firewall_rows
         WHERE ($1 OR project_id IS NULL OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
           AND ($3::uuid IS NULL OR project_id = $3)
           AND ($4::text IS NULL OR status = $4)
         ORDER BY created_at DESC) rec",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(query.project_id)
    .bind(query.status.as_deref().filter(|s| !s.is_empty()))
    .fetch_all(&state.db)
    .await?;
    let rows: Vec<FirewallRow> = state.cipher.decode_all("firewall_rules", rows)?;

    let mut rows = rows;
    rows.sort_by_key(|r| r.project.clone().unwrap_or_default());
    let mut book = Workbook::new();
    let sheet = book.add_worksheet();
    sheet.set_name("Firewall_NAT_Matrix")?;

    let head = Format::new()
        .set_bold()
        .set_background_color(Color::RGB(0xF1F5F9))
        .set_font_color(Color::RGB(0x0F172A));
    let headers = [
        "STT",
        "Dự án",
        "Chiều",
        "Hành động",
        "Source (IP / Zone)",
        "Destination (IP / Zone)",
        "Port",
        "Protocol",
        "NAT Public IP",
        "NAT Private IP",
        "Trạng thái",
        "Mã Ticket",
        "Người yêu cầu",
        "Ghi chú / Mục đích",
    ];
    for (col, title) in headers.iter().enumerate() {
        sheet.write_string_with_format(0, col as u16, *title, &head)?;
    }
    fn status_vi(s: &str) -> &str {
        match s {
            "draft" => "Nháp",
            "pending" => "Chờ duyệt",
            "active" => "Đã mở",
            "closed" => "Đã đóng",
            _ => s,
        }
    }
    for (idx, r) in rows.iter().enumerate() {
        let row = (idx + 1) as u32;
        sheet.write_number(row, 0, (idx + 1) as f64)?;
        sheet.write_string(
            row,
            1,
            safe_spreadsheet_cell(r.project.as_deref().unwrap_or("Chung")),
        )?;
        sheet.write_string(row, 2, safe_spreadsheet_cell(&r.direction))?;
        sheet.write_string(row, 3, safe_spreadsheet_cell(&r.action.to_uppercase()))?;
        sheet.write_string(row, 4, safe_spreadsheet_cell(&r.source))?;
        sheet.write_string(row, 5, safe_spreadsheet_cell(&r.destination))?;
        sheet.write_string(row, 6, safe_spreadsheet_cell(&r.port))?;
        sheet.write_string(row, 7, safe_spreadsheet_cell(&r.protocol.to_uppercase()))?;
        sheet.write_string(row, 8, safe_spreadsheet_cell(&r.nat_public))?;
        sheet.write_string(row, 9, safe_spreadsheet_cell(&r.nat_private))?;
        sheet.write_string(row, 10, status_vi(&r.status))?;
        sheet.write_string(row, 11, safe_spreadsheet_cell(&r.ticket))?;
        sheet.write_string(row, 12, safe_spreadsheet_cell(&r.requester))?;
        sheet.write_string(row, 13, safe_spreadsheet_cell(&r.note))?;
    }
    sheet.autofit();
    let bytes = book.save_to_buffer()?;
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
            (header::CONTENT_DISPOSITION, "attachment; filename=\"firewall-nat-matrix.xlsx\""),
        ],
        bytes,
    ))
}
