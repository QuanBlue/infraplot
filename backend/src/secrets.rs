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
    auth::{ClientIp, Permission, User, confirm_code},
    crypto::Cipher,
    error::{ApiError, ApiResult, Body, text},
    servers::require_visible,
    two_factor,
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
#[derive(Serialize, sqlx::FromRow, TS)]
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

fn may_see(user: &User) -> ApiResult<()> {
    user.require_any(&[Permission::SecretsView, Permission::SecretsEdit])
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
    may_see(&user)?;
    let mut db = state.db.acquire().await?;
    require_visible(&mut db, &user, server).await?;
    let secrets = sqlx::query_as(
        "SELECT id, kind, label, username, version, updated_at FROM secrets
         WHERE server_id = $1 ORDER BY lower(label)",
    )
    .bind(server)
    .fetch_all(&mut *db)
    .await?;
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
    user.require(Permission::SecretsEdit)?;
    require_two_factor(&user)?;
    let label = text("label", &input.label, 1, 200)?;
    let username = text("username", &input.username, 0, 200)?;
    check_value(&input.value)?;
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    require_visible(&mut tx, &user, server).await?;
    sqlx::query(
        "INSERT INTO secrets (id, server_id, kind, label, username, value)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(server)
    .bind(input.kind)
    .bind(&label)
    .bind(&username)
    .bind(state.cipher.encrypt(&context(id), input.value.as_bytes())?)
    .execute(&mut *tx)
    .await?;
    let detail = json!({ "server_id": server, "label": label, "username": username });
    audit::record(&mut tx, Some(&user), "create", "secret", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::CREATED)
}

/// Loads the server of a secret and checks that the user may see it.
async fn server_of(state: &AppState, user: &User, id: Uuid) -> ApiResult<(Uuid, String)> {
    let mut db = state.db.acquire().await?;
    let (server, label): (Uuid, String) =
        sqlx::query_as("SELECT server_id, label FROM secrets WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *db)
            .await?;
    require_visible(&mut db, user, server).await?;
    Ok((server, label))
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
    user.require(Permission::SecretsEdit)?;
    require_two_factor(&user)?;
    let (server, _) = server_of(&state, &user, id).await?;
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
    .bind(&label)
    .bind(&username)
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
    audit::record(&mut tx, Some(&user), "update", "secret", id, detail).await?;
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
    user.require(Permission::SecretsEdit)?;
    require_two_factor(&user)?;
    let (server, label) = server_of(&state, &user, id).await?;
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
    audit::record(&mut tx, Some(&user), "delete", "secret", id, detail).await?;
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
    user.require(Permission::SecretsView)?;
    require_two_factor(&user)?;
    let (server, label) = server_of(&state, &user, id).await?;
    confirm_code(&state, &user, &input.code).await?;

    let mut tx = state.db.begin().await?;
    let sealed: Vec<u8> = sqlx::query_scalar("SELECT value FROM secrets WHERE id = $1 FOR SHARE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let value = state.cipher.decrypt(&context(id), &sealed)?;
    // Committed before the value leaves the server: no viewing without a trace.
    sqlx::query(
        "INSERT INTO secret_access_log (secret_id, server_id, label, user_id, user_email, ip)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(server)
    .bind(label)
    .bind(user.id)
    .bind(&user.email)
    .bind(ip)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let value = String::from_utf8(value).map_err(ApiError::internal)?;
    Ok(Json(RevealedSecret { value }))
}

#[derive(Serialize, sqlx::FromRow, TS)]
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
    user.require(Permission::SecretsEdit)?;
    let mut db = state.db.acquire().await?;
    require_visible(&mut db, &user, server).await?;
    let entries = sqlx::query_as(
        "SELECT id, at, label, user_email, ip FROM secret_access_log
         WHERE server_id = $1 ORDER BY id DESC LIMIT 200",
    )
    .bind(server)
    .fetch_all(&mut *db)
    .await?;
    Ok(Json(entries))
}

/// Encrypts everything again with a new key. Returns how many values were changed.
/// The server must be stopped, because it only knows the old key.
pub async fn rotate_key(db: &PgPool, old: &Cipher, new: &Cipher) -> ApiResult<usize> {
    let mut tx = db.begin().await?;
    let mut count = 0;
    let secrets: Vec<(Uuid, Vec<u8>)> =
        sqlx::query_as("SELECT id, value FROM secrets FOR UPDATE").fetch_all(&mut *tx).await?;
    for (id, value) in secrets {
        let plain = old.decrypt(&context(id), &value)?;
        sqlx::query("UPDATE secrets SET value = $2 WHERE id = $1")
            .bind(id)
            .bind(new.encrypt(&context(id), &plain)?)
            .execute(&mut *tx)
            .await?;
        count += 1;
    }
    type TotpRow = (Uuid, Option<Vec<u8>>, Option<Vec<u8>>);
    let users: Vec<TotpRow> =
        sqlx::query_as("SELECT id, totp_secret, totp_pending FROM users FOR UPDATE")
            .fetch_all(&mut *tx)
            .await?;
    for (id, secret, pending) in users {
        let context = two_factor::context(id);
        let again = |value: Option<Vec<u8>>| {
            value.map(|v| new.encrypt(&context, &old.decrypt(&context, &v)?)).transpose()
        };
        count += usize::from(secret.is_some()) + usize::from(pending.is_some());
        sqlx::query("UPDATE users SET totp_secret = $2, totp_pending = $3 WHERE id = $1")
            .bind(id)
            .bind(again(secret)?)
            .bind(again(pending)?)
            .execute(&mut *tx)
            .await?;
    }
    audit::record(&mut tx, None, "rotate_key", "system", "", json!({ "values": count })).await?;
    tx.commit().await?;
    Ok(count)
}
