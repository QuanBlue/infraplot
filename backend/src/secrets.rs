//! Server credentials. Values are encrypted with a key outside the database, never logged,
//! and shown only after a fresh code from the user's authenticator app.

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{ClientIp, User, confirm_code},
    crypto::Cipher,
    error::{ApiError, ApiResult, Body, text},
    servers::require_visible,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/secrets", get(list).post(create))
        .route("/servers/{id}/secret-log", get(log))
        .route("/secrets/{id}", patch(change).delete(remove))
        .route("/secrets/{id}/reveal", post(reveal))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum SecretKind {
    Password,
    SshKey,
    Other,
}

/// Everything except the value.
#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SecretInfo {
    id: Uuid,
    kind: SecretKind,
    label: String,
    username: String,
    version: i32,
    updated_at: DateTime<Utc>,
}

fn context(id: Uuid) -> String {
    format!("secret:{id}")
}

/// Credentials are for accounts with a second factor, whatever the general policy says.
fn require_two_factor(user: &User) -> ApiResult<()> {
    if user.two_factor { Ok(()) } else { Err(ApiError::TwoFactorSetupRequired) }
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Path(server): Path<Uuid>,
) -> ApiResult<Json<Vec<SecretInfo>>> {
    let mut db = state.db.acquire().await?;
    let project_id = require_visible(&mut db, &user, server).await?;
    if !user.can_view_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    let secrets = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT id, kind, label, username, version, updated_at FROM secrets
         WHERE server_id = $1) rec",
    )
    .bind(server)
    .fetch_all(&mut *db)
    .await?;
    let mut secrets: Vec<SecretInfo> = state.cipher.decode_all("secrets", secrets)?;
    secrets.sort_by_key(|r| r.label.to_lowercase());
    Ok(Json(secrets))
}

fn check_value(value: &str) -> ApiResult<()> {
    if value.is_empty() {
        return Err(ApiError::invalid("value", "Không được để trống."));
    }
    if value.len() > 20_000 {
        return Err(ApiError::invalid("value", "Nội dung quá dài."));
    }
    Ok(())
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewSecret {
    kind: SecretKind,
    label: String,
    username: String,
    value: String,
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Path(server): Path<Uuid>,
    Body(input): Body<NewSecret>,
) -> ApiResult<StatusCode> {
    let label = text("label", &input.label, 1, 200)?;
    let username = text("username", &input.username, 0, 200)?;
    check_value(&input.value)?;
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    let project_id = require_visible(&mut tx, &user, server).await?;
    if !user.can_edit_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    require_two_factor(&user)?;
    sqlx::query(
        "INSERT INTO secrets (id, server_id, kind, label, username, value)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(server)
    .bind(input.kind)
    .bind(state.cipher.encrypt_text(&format!("secrets.label:{id}"), &label)?)
    .bind(state.cipher.encrypt_text(&format!("secrets.username:{id}"), &username)?)
    .bind(state.cipher.encrypt(&context(id), input.value.as_bytes())?)
    .execute(&mut *tx)
    .await?;
    let detail = json!({ "server_id": server, "label": label, "username": username });
    audit::record(&state.cipher, &mut tx, Some(&user), "create", "secret", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::CREATED)
}

/// Loads the server of a secret and checks that the user may see it.
async fn server_of(state: &AppState, user: &User, id: Uuid) -> ApiResult<(Uuid, Uuid, String)> {
    let mut db = state.db.acquire().await?;
    let (server, label): (Uuid, String) =
        sqlx::query_as("SELECT server_id, label FROM secrets WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *db)
            .await?;
    let project_id = require_visible(&mut db, user, server).await?;
    Ok((server, project_id, state.cipher.decrypt_text(&format!("secrets.label:{id}"), &label)?))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SecretUpdate {
    label: String,
    username: String,
    /// Keeps the current value when missing.
    value: Option<String>,
    version: i32,
}

async fn change(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<SecretUpdate>,
) -> ApiResult<StatusCode> {
    let (server, project_id, _) = server_of(&state, &user, id).await?;
    if !user.can_edit_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    require_two_factor(&user)?;
    let label = text("label", &input.label, 1, 200)?;
    let username = text("username", &input.username, 0, 200)?;
    let sealed = match &input.value {
        Some(value) => {
            check_value(value)?;
            Some(state.cipher.encrypt(&context(id), value.as_bytes())?)
        }
        None => None,
    };
    let mut tx = state.db.begin().await?;
    let updated = sqlx::query(
        "UPDATE secrets SET label = $3, username = $4, value = coalesce($5, value),
                version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $2",
    )
    .bind(id)
    .bind(input.version)
    .bind(state.cipher.encrypt_text(&format!("secrets.label:{id}"), &label)?)
    .bind(state.cipher.encrypt_text(&format!("secrets.username:{id}"), &username)?)
    .bind(sealed)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::Stale);
    }
    let detail = json!({
        "server_id": server, "label": label, "username": username,
        "value_changed": input.value.is_some(),
    });
    audit::record(&state.cipher, &mut tx, Some(&user), "update", "secret", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Version {
    version: i32,
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(Version { version }): Query<Version>,
) -> ApiResult<StatusCode> {
    let (server, project_id, label) = server_of(&state, &user, id).await?;
    if !user.can_edit_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    require_two_factor(&user)?;
    let mut tx = state.db.begin().await?;
    let deleted = sqlx::query("DELETE FROM secrets WHERE id = $1 AND version = $2")
        .bind(id)
        .bind(version)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::Stale);
    }
    let detail = json!({ "server_id": server, "label": label });
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "secret", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Code {
    code: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct RevealedSecret {
    value: String,
}

async fn reveal(
    user: User,
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Path(id): Path<Uuid>,
    Body(input): Body<Code>,
) -> ApiResult<Json<RevealedSecret>> {
    let (server, project_id, label) = server_of(&state, &user, id).await?;
    if !user.can_view_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    require_two_factor(&user)?;
    confirm_code(&state, &user, &input.code).await?;

    let mut tx = state.db.begin().await?;
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT value FROM secrets WHERE id = $1 FOR SHARE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let value = state.cipher.decrypt(&context(id), &sealed)?;
    // Committed before the value leaves the server: no viewing without a trace.
    let log_id: i64 =
        sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('secret_access_log','id'))")
            .fetch_one(&mut *tx)
            .await?;
    sqlx::query(
        "INSERT INTO secret_access_log (id,secret_id, server_id, label, user_id, user_email, ip)
         OVERRIDING SYSTEM VALUE VALUES ($7,$1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(server)
    .bind(state.cipher.encrypt_text(&format!("secret_access_log.label:{log_id}"), &label)?)
    .bind(user.id)
    .bind(
        state
            .cipher
            .encrypt_text(&format!("secret_access_log.user_email:{log_id}"), &user.email)?,
    )
    .bind(state.cipher.encrypt_text(&format!("secret_access_log.ip:{log_id}"), &ip)?)
    .bind(log_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let value = String::from_utf8(value).map_err(ApiError::internal)?;
    Ok(Json(RevealedSecret { value }))
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SecretAccess {
    #[ts(type = "number")]
    id: i64,
    at: DateTime<Utc>,
    label: String,
    user_email: String,
    ip: String,
}

async fn log(
    user: User,
    State(state): State<AppState>,
    Path(server): Path<Uuid>,
) -> ApiResult<Json<Vec<SecretAccess>>> {
    let mut db = state.db.acquire().await?;
    let project_id = require_visible(&mut db, &user, server).await?;
    if !user.can_edit_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    let entries = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT id, at, label, user_email, ip FROM secret_access_log
         WHERE server_id = $1 ORDER BY id DESC LIMIT 200) rec",
    )
    .bind(server)
    .fetch_all(&mut *db)
    .await?;
    let entries: Vec<SecretAccess> = state.cipher.decode_all("secret_access_log", entries)?;
    Ok(Json(entries))
}

/// Encrypts everything again with a new key. Returns how many values were changed.
/// The server must be stopped, because it only knows the old key.
pub async fn rotate_key(db: &PgPool, old: &Cipher, new: &Cipher) -> ApiResult<usize> {
    crate::crypto_migrate::migrate(db, old, Some(new)).await
}
