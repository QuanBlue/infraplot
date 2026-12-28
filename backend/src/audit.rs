use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    auth::{Permission, User},
    error::ApiResult,
};

const PAGE_SIZE: i64 = 50;

pub fn routes() -> Router<AppState> {
    Router::new().route("/audit", get(list)).route("/changes", get(server_changes))
}

/// Who performed an action. `None` means the command line.
pub type Actor<'a> = Option<&'a User>;

/// Call inside the same transaction as the change, so neither can exist without the other.
pub async fn record(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    actor: Actor<'_>,
    action: &str,
    entity: &str,
    entity_id: impl ToString,
    detail: Value,
) -> ApiResult<()> {
    let id: i64 = sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('audit_log','id'))")
        .fetch_one(&mut *db)
        .await?;
    sqlx::query(
        "INSERT INTO audit_log (id, actor_id, actor_email, action, entity, entity_id, detail)
         OVERRIDING SYSTEM VALUE VALUES ($7,$1, $2, $3, $4, $5, $6)",
    )
    .bind(actor.map(|user| user.id))
    .bind(cipher.encrypt_text(
        &format!("audit_log.actor_email:{id}"),
        actor.map_or("system", |user| &user.email),
    )?)
    .bind(action)
    .bind(entity)
    .bind(entity_id.to_string())
    .bind(cipher.encrypt_json(&format!("audit_log.detail:{id}"), &detail)?)
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AuditEntry {
    #[ts(type = "number")]
    id: i64,
    at: DateTime<Utc>,
    actor_id: Option<Uuid>,
    actor_email: String,
    action: String,
    entity: String,
    entity_id: String,
    #[ts(type = "Record<string, unknown>")]
    detail: Value,
}

#[derive(Deserialize)]
struct Page {
    /// Return entries older than this id.
    before: Option<i64>,
    /// Only the history of one record.
    entity: Option<String>,
    entity_id: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AuditPage {
    entries: Vec<AuditEntry>,
    #[ts(type = "number | null")]
    next: Option<i64>,
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Query(page): Query<Page>,
) -> ApiResult<Json<AuditPage>> {
    user.require_super_admin()?;
    let mut entries: Vec<AuditEntry> = sqlx::query_as(
        "SELECT * FROM audit_log WHERE ($1::bigint IS NULL OR id < $1)
            AND ($3::text IS NULL OR entity = $3) AND ($4::text IS NULL OR entity_id = $4)
         ORDER BY id DESC LIMIT $2",
    )
    .bind(page.before)
    .bind(PAGE_SIZE + 1)
    .bind(page.entity)
    .bind(page.entity_id)
    .fetch_all(&state.db)
    .await?;
    let more = entries.len() as i64 > PAGE_SIZE;
    entries.truncate(PAGE_SIZE as usize);
    decrypt(&state.cipher, &mut entries)?;
    let next = if more { entries.last().map(|entry| entry.id) } else { None };
    Ok(Json(AuditPage { entries, next }))
}

#[derive(Deserialize)]
struct Changes {
    server_id: Option<Uuid>,
}

/// Recent changes to servers, for the people who maintain them.
async fn server_changes(
    user: User,
    State(state): State<AppState>,
    Query(Changes { server_id }): Query<Changes>,
) -> ApiResult<Json<Vec<AuditEntry>>> {
    user.require(Permission::ServersEdit)?;
    // Someone who may edit servers through a group still only sees their own projects.
    let mut entries: Vec<AuditEntry> = sqlx::query_as(
        "SELECT a.* FROM audit_log a
         WHERE a.entity = 'server' AND ($1::text IS NULL OR a.entity_id = $1)
           AND ($2 OR a.entity_id IN (
                SELECT s.id::text FROM servers s JOIN project_members m USING (project_id)
                WHERE m.user_id = $3))
         ORDER BY a.id DESC LIMIT $4",
    )
    .bind(server_id.map(|id| id.to_string()))
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(PAGE_SIZE)
    .fetch_all(&state.db)
    .await?;
    decrypt(&state.cipher, &mut entries)?;
    Ok(Json(entries))
}

fn decrypt(cipher: &crate::crypto::Cipher, entries: &mut [AuditEntry]) -> ApiResult<()> {
    for e in entries {
        e.actor_email =
            cipher.decrypt_text(&format!("audit_log.actor_email:{}", e.id), &e.actor_email)?;
        e.detail = cipher.decrypt_json(&format!("audit_log.detail:{}", e.id), &e.detail)?;
    }
    Ok(())
}
