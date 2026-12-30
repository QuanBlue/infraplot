//! Personal read-only API tokens.

use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    routing::{delete, get},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{PendingUser, User, confirm_password},
    error::{ApiError, ApiResult, Body, text},
    ipam::Range,
    security::random_bytes,
};

const PREFIX: &str = "ipt_";
const REQUESTS_PER_MINUTE: u32 = 300;

pub fn routes() -> Router<AppState> {
    Router::new().route("/tokens", get(list).post(create)).route("/tokens/{id}", delete(revoke))
}

pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")
}

pub async fn authenticate(
    state: &AppState,
    token: &str,
    method: &Method,
    ip: &str,
) -> ApiResult<PendingUser> {
    #[derive(sqlx::FromRow)]
    struct Row {
        token_id: Uuid,
        allowed_ips: Vec<String>,
        #[sqlx(flatten)]
        user: User,
    }
    let token_hash = Sha256::digest(token.as_bytes()).to_vec();
    let mut row: Row = sqlx::query_as(
        "SELECT t.id AS token_id, t.allowed_ips::text[] AS allowed_ips, u.id, u.username,
                u.email, u.name, u.role, u.must_change_password, u.totp_secret IS NOT NULL AS two_factor,
                u.receive_emails, u.avatar_version,
                ARRAY(SELECT DISTINCT unnest(g.permissions) FROM permission_groups g
                      JOIN permission_group_members m ON m.group_id = g.id
                      WHERE m.user_id = u.id) AS granted,
                ARRAY(SELECT pm.project_id FROM project_members pm
                      JOIN projects p ON p.id = pm.project_id
                      WHERE pm.user_id = u.id AND pm.role = 'owner' AND p.deleted_at IS NULL) AS owner_projects,
                ARRAY(SELECT pm.project_id FROM project_members pm
                      JOIN projects p ON p.id = pm.project_id
                      WHERE pm.user_id = u.id AND pm.role IN ('infra_bo', 'app_bo') AND p.deleted_at IS NULL) AS bo_projects
         FROM api_tokens t JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = $1 AND t.expires_at > now() AND u.active",
    )
    .bind(&token_hash)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::Unauthenticated)?;

    let allowed = row.allowed_ips.is_empty()
        || ip.parse::<IpAddr>().is_ok_and(|ip| {
            let ip = ip.to_canonical();
            row.allowed_ips.iter().filter_map(|r| Range::parse(r)).any(|range| range.contains(ip))
        });
    if !allowed || !matches!(*method, Method::GET | Method::HEAD) {
        return Err(ApiError::Forbidden);
    }
    if !within_limit(row.token_id) {
        return Err(ApiError::TooManyRequests);
    }
    sqlx::query(
        "UPDATE api_tokens SET last_used_at = now()
         WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')",
    )
    .bind(row.token_id)
    .execute(&state.db)
    .await?;
    row.user.name =
        state.cipher.decrypt_text(&format!("users.name:{}", row.user.id), &row.user.name)?;
    // The second factor was checked when the token was created.
    Ok(PendingUser { user: row.user, token_hash, verified: true })
}

/// Counted in memory: there is one server process, and a restart may forget a minute.
fn within_limit(token: Uuid) -> bool {
    static WINDOWS: LazyLock<Mutex<HashMap<Uuid, (Instant, u32)>>> = LazyLock::new(Mutex::default);
    let mut windows = WINDOWS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    windows.retain(|_, (start, _)| start.elapsed() < Duration::from_secs(60));
    let (_, count) = windows.entry(token).or_insert((Instant::now(), 0));
    *count += 1;
    *count <= REQUESTS_PER_MINUTE
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ApiToken {
    id: Uuid,
    name: String,
    allowed_ips: Vec<String>,
    expires_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<ApiToken>>> {
    let tokens = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT id, name, allowed_ips::text[] AS allowed_ips, expires_at, last_used_at
         FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC) rec",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let tokens: Vec<ApiToken> = state.cipher.decode_all("api_tokens", tokens)?;
    Ok(Json(tokens))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewToken {
    name: String,
    days: i32,
    /// Address ranges that may use the token. Empty means any.
    allowed_ips: Vec<String>,
    current_password: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CreatedToken {
    /// Shown once; only its hash is stored.
    token: String,
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<NewToken>,
) -> ApiResult<(StatusCode, Json<CreatedToken>)> {
    let name = text("name", &input.name, 1, 100)?;
    if !(1..=365).contains(&input.days) {
        return Err(ApiError::invalid("days", "Thời hạn từ 1 đến 365 ngày."));
    }
    let mut ranges = Vec::new();
    for value in input.allowed_ips.iter().map(|v| v.trim()).filter(|v| !v.is_empty()) {
        // A single address is a range of one.
        let full = match value.parse::<IpAddr>() {
            Ok(ip) => format!("{ip}/{}", if ip.is_ipv4() { 32 } else { 128 }),
            Err(_) => value.to_owned(),
        };
        let range = Range::parse(&full)
            .ok_or_else(|| ApiError::invalid("allowed_ips", format!("\"{value}\" không đúng.")))?;
        ranges.push(range.to_string());
    }
    confirm_password(&state, &user, input.current_password).await?;

    let token = format!("{PREFIX}{}", hex::encode(random_bytes::<32>()));
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, allowed_ips, expires_at)
         VALUES ($1, $2, $3, $4, $5::text[]::cidr[], now() + make_interval(days => $6))",
    )
    .bind(id)
    .bind(user.id)
    .bind(state.cipher.encrypt_text(&format!("api_tokens.name:{id}"), &name)?)
    .bind(Sha256::digest(token.as_bytes()).to_vec())
    .bind(&ranges)
    .bind(input.days)
    .execute(&mut *tx)
    .await?;
    let detail = json!({ "name": name, "days": input.days, "allowed_ips": ranges });
    audit::record(&state.cipher, &mut tx, Some(&user), "create", "api_token", id, detail).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(CreatedToken { token })))
}

async fn revoke(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let name: String =
        sqlx::query_scalar("DELETE FROM api_tokens WHERE id = $1 AND user_id = $2 RETURNING name")
            .bind(id)
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
    let name = state.cipher.decrypt_text(&format!("api_tokens.name:{id}"), &name)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "api_token",
        id,
        json!({ "name": name }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
