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
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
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
    DbAccount,
    SshKey,
    ApiKey,
    Certificate,
    Other,
}

/// List responses never include the value or passphrase.
#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SecretInfo {
    id: Uuid,
    kind: SecretKind,
    label: String,
    username: String,
    db_engine: String,
    database_name: String,
    host: String,
    port: String,
    file_name: String,
    note: String,
    has_passphrase: bool,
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

// Keep the authorized project stable through the actual vault read or write.
// A concurrent move between authorization and this lock fails closed.
async fn lock_server(db: &mut PgConnection, server: Uuid, project_id: Uuid) -> ApiResult<()> {
    sqlx::query("SELECT 1 FROM servers WHERE id = $1 AND project_id = $2 FOR SHARE")
        .bind(server)
        .bind(project_id)
        .fetch_one(db)
        .await?;
    Ok(())
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Path(server): Path<Uuid>,
) -> ApiResult<Json<Vec<SecretInfo>>> {
    let mut db = state.db.begin().await?;
    let project_id = require_visible(&mut db, &user, server).await?;
    if !user.can_view_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    lock_server(&mut db, server, project_id).await?;
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (
            SELECT id, kind, label, username, db_engine, database_name, host, port,
                   file_name, note, passphrase, version, updated_at
            FROM secrets WHERE server_id = $1
         ) rec",
    )
    .bind(server)
    .fetch_all(&mut *db)
    .await?;
    db.commit().await?;
    let mut secrets: Vec<SecretInfo> = Vec::with_capacity(rows.len());
    for row in rows {
        let mut row = state.cipher.open_record("secrets", row)?;
        // Even an empty passphrase has a nonempty ciphertext.
        let passphrase = row["passphrase"].take();
        row["has_passphrase"] = json!(passphrase.as_str().is_some_and(|s| !s.is_empty()));
        secrets.push(serde_json::from_value(row).map_err(ApiError::internal)?);
    }
    secrets.sort_by_key(|r| r.label.to_lowercase());
    Ok(Json(secrets))
}

fn check_value(value: &str) -> ApiResult<()> {
    if value.is_empty() {
        return Err(ApiError::invalid("value", "Không được để trống."));
    }
    if value.len() > 65_536 {
        return Err(ApiError::invalid("value", "Nội dung quá dài."));
    }
    Ok(())
}

// On creation omitted fields default to empty strings. On PATCH they default to
// None so older clients can edit a credential without erasing newer metadata.
#[derive(Deserialize, TS)]
struct SecretDetails<T: TS> {
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    db_engine: T,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    database_name: T,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    host: T,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    port: T,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    file_name: T,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    note: T,
}

impl<T: TS + Into<Option<String>>> SecretDetails<T> {
    fn seal(
        self,
        cipher: &Cipher,
        id: Uuid,
        label: &str,
        username: &str,
        passphrase: Option<&str>,
    ) -> ApiResult<Value> {
        let mut fields = json!({ "label": label, "username": username });
        for (name, value, max) in [
            ("db_engine", self.db_engine, 80),
            ("database_name", self.database_name, 200),
            ("host", self.host, 200),
            ("port", self.port, 20),
            ("file_name", self.file_name, 200),
            ("note", self.note, 500),
        ] {
            if let Some(value) = value.into() {
                fields[name] = Value::String(text(name, &value, 0, max)?);
            }
        }
        if let Some(passphrase) = passphrase {
            // Leading and trailing whitespace may be part of the passphrase.
            if passphrase.chars().count() > 500 {
                return Err(ApiError::invalid("passphrase", "Tối đa 500 ký tự."));
            }
            fields["passphrase"] = json!(passphrase);
        }
        cipher.seal_record("secrets", id, fields)
    }
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewSecret {
    kind: SecretKind,
    label: String,
    username: String,
    #[serde(flatten)]
    details: SecretDetails<String>,
    value: String,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    passphrase: String,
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
    lock_server(&mut tx, server, project_id).await?;
    sqlx::query(
        "INSERT INTO secrets (id, server_id, kind, label, username, db_engine, database_name,
                              host, port, file_name, note, passphrase, value)
         SELECT $1, $2, $3, label, username, db_engine, database_name,
                host, port, file_name, note, passphrase, $5
         FROM jsonb_populate_record(NULL::secrets, $4)",
    )
    .bind(id)
    .bind(server)
    .bind(input.kind)
    .bind(input.details.seal(&state.cipher, id, &label, &username, Some(&input.passphrase))?)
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
    #[ts(optional = nullable)]
    kind: Option<SecretKind>,
    label: String,
    username: String,
    #[serde(flatten)]
    details: SecretDetails<Option<String>>,
    // Keeps the current value when missing.
    #[ts(optional = nullable)]
    value: Option<String>,
    // Omit to keep the current passphrase, or send an empty string to clear it.
    #[ts(optional = nullable)]
    passphrase: Option<String>,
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
    lock_server(&mut tx, server, project_id).await?;
    let updated = sqlx::query(
        "UPDATE secrets s SET kind = coalesce($3, s.kind), label = d.label, username = d.username,
                db_engine = coalesce(d.db_engine, s.db_engine),
                database_name = coalesce(d.database_name, s.database_name),
                host = coalesce(d.host, s.host), port = coalesce(d.port, s.port),
                file_name = coalesce(d.file_name, s.file_name), note = coalesce(d.note, s.note),
                passphrase = coalesce(d.passphrase, s.passphrase), value = coalesce($5, s.value),
                version = s.version + 1, updated_at = now()
         FROM jsonb_populate_record(NULL::secrets, $4) d
         WHERE s.id = $1 AND s.version = $2",
    )
    .bind(id)
    .bind(input.version)
    .bind(input.kind)
    .bind(input.details.seal(&state.cipher, id, &label, &username, input.passphrase.as_deref())?)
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
    lock_server(&mut tx, server, project_id).await?;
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
    passphrase: String,
    file_name: String,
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
    lock_server(&mut tx, server, project_id).await?;
    let (sealed, raw_passphrase, raw_file_name): (Vec<u8>, String, String) =
        sqlx::query_as("SELECT value, passphrase, file_name FROM secrets WHERE id = $1 FOR SHARE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    let value = state.cipher.decrypt(&context(id), &sealed)?;
    let passphrase =
        state.cipher.decrypt_text(&format!("secrets.passphrase:{id}"), &raw_passphrase)?;
    let file_name =
        state.cipher.decrypt_text(&format!("secrets.file_name:{id}"), &raw_file_name)?;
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
    Ok(Json(RevealedSecret { value, passphrase, file_name }))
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
    let mut db = state.db.begin().await?;
    let project_id = require_visible(&mut db, &user, server).await?;
    if !user.can_edit_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    lock_server(&mut db, server, project_id).await?;
    let entries = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT id, at, label, user_email, ip FROM secret_access_log
         WHERE server_id = $1 ORDER BY id DESC LIMIT 200) rec",
    )
    .bind(server)
    .fetch_all(&mut *db)
    .await?;
    db.commit().await?;
    let entries: Vec<SecretAccess> = state.cipher.decode_all("secret_access_log", entries)?;
    Ok(Json(entries))
}

/// Encrypts everything again with a new key. Returns how many values were changed.
/// The server must be stopped, because it only knows the old key.
pub async fn rotate_key(db: &PgPool, old: &Cipher, new: &Cipher) -> ApiResult<usize> {
    crate::crypto_migrate::migrate(db, old, Some(new)).await
}
