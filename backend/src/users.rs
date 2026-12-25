use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch, post, put},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    audit::{self, Actor},
    auth::{Permission, Role, User},
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    security::{hash_password, one_time_password},
    two_factor,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/users", get(list).post(create))
        .route("/users/{id}", patch(update))
        .route("/users/{id}/projects", put(set_projects))
        .route("/users/{id}/reset-password", post(reset_password))
        .route("/users/{id}/reset-2fa", post(reset_two_factor))
        .route("/directory", get(directory))
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Account {
    id: Uuid,
    email: String,
    name: String,
    role: Role,
    active: bool,
    must_change_password: bool,
    two_factor: bool,
    version: i32,
    created_at: DateTime<Utc>,
    last_login_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AccountRow {
    #[serde(flatten)]
    #[sqlx(flatten)]
    account: Account,
    project_ids: Vec<Uuid>,
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<AccountRow>>> {
    user.require_admin()?;
    let accounts = sqlx::query_as(
        "SELECT id, email, name, role, active, must_change_password,
                totp_secret IS NOT NULL AS two_factor, version, created_at, last_login_at,
                ARRAY(SELECT project_id FROM project_members WHERE user_id = id) AS project_ids
         FROM users ORDER BY active DESC, name, email",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(accounts))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectList {
    project_ids: Vec<Uuid>,
}

/// Chooses which projects someone without wider access may see.
async fn set_projects(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<ProjectList>,
) -> ApiResult<StatusCode> {
    user.require_admin()?;
    let mut tx = state.db.begin().await?;
    let email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM project_members WHERE user_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let projects: Vec<Uuid> = sqlx::query_scalar(
        "INSERT INTO project_members (project_id, user_id)
         SELECT id, $1 FROM projects WHERE id = ANY($2) RETURNING project_id",
    )
    .bind(id)
    .bind(&input.project_ids)
    .fetch_all(&mut *tx)
    .await?;
    let detail = json!({ "email": email, "projects": projects });
    audit::record(&mut tx, Some(&user), "set_projects", "user", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Minimal list used to pick project members.
#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Person {
    id: Uuid,
    name: String,
    email: String,
}

async fn directory(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<Person>>> {
    user.require(Permission::ProjectsEdit)?;
    let people =
        sqlx::query_as("SELECT id, name, email FROM users WHERE active ORDER BY name, email")
            .fetch_all(&state.db)
            .await?;
    Ok(Json(people))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewAccount {
    email: String,
    name: String,
    role: Role,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AccountWithPassword {
    account: Account,
    /// Shown once; only its hash is stored.
    one_time_password: String,
}

fn clean_email(value: &str) -> ApiResult<String> {
    let email = text("email", value, 1, 254)?.to_lowercase();
    let valid = email.split_once('@').is_some_and(|(local, domain)| {
        !local.is_empty()
            && !domain.starts_with('.')
            && !domain.ends_with('.')
            && domain.contains('.')
            && !domain.contains('@')
            && !email.contains(char::is_whitespace)
    });
    if valid { Ok(email) } else { Err(ApiError::invalid("email", "Email không hợp lệ.")) }
}

async fn insert(
    db: &mut PgConnection,
    actor: Actor<'_>,
    input: &NewAccount,
) -> ApiResult<AccountWithPassword> {
    let email = clean_email(&input.email)?;
    let name = text("name", &input.name, 1, 100)?;
    let password = one_time_password();
    let hash = hash_password(password.clone()).await?;
    let account: Account = sqlx::query_as(
        "INSERT INTO users (id, email, name, role, password_hash) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, name, role, active, must_change_password,
                   totp_secret IS NOT NULL AS two_factor, version, created_at, last_login_at",
    )
    .bind(Uuid::now_v7())
    .bind(email)
    .bind(name)
    .bind(input.role)
    .bind(hash)
    .fetch_one(&mut *db)
    .await
    .map_err(on_duplicate("email", "Email này đã có tài khoản."))?;
    let detail = json!({ "email": account.email, "name": account.name, "role": account.role });
    audit::record(db, actor, "create", "user", account.id, detail).await?;
    Ok(AccountWithPassword { account, one_time_password: password })
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<NewAccount>,
) -> ApiResult<(StatusCode, Json<AccountWithPassword>)> {
    user.require_admin()?;
    let mut tx = state.db.begin().await?;
    let created = insert(&mut tx, Some(&user), &input).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// Used by the `create-admin` command.
pub async fn create_first_admin(db: &PgPool, email: &str, name: &str) -> ApiResult<String> {
    let input = NewAccount { email: email.into(), name: name.into(), role: Role::Admin };
    let mut tx = db.begin().await?;
    let created = insert(&mut tx, None, &input).await?;
    tx.commit().await?;
    Ok(created.one_time_password)
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AccountUpdate {
    name: String,
    role: Role,
    active: bool,
    version: i32,
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<AccountUpdate>,
) -> ApiResult<Json<Account>> {
    user.require_admin()?;
    let name = text("name", &input.name, 1, 100)?;
    let mut tx = state.db.begin().await?;
    // Serialise account changes so two admins cannot remove each other at the same moment.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('infraplot.accounts'))")
        .execute(&mut *tx)
        .await?;
    let before: Account = sqlx::query_as(
        "SELECT id, email, name, role, active, must_change_password,
                totp_secret IS NOT NULL AS two_factor, version, created_at, last_login_at
         FROM users WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if before.version != input.version {
        return Err(ApiError::Stale);
    }

    let account: Account = sqlx::query_as(
        "UPDATE users SET name = $2, role = $3, active = $4, version = version + 1,
                updated_at = now()
         WHERE id = $1
         RETURNING id, email, name, role, active, must_change_password,
                   totp_secret IS NOT NULL AS two_factor, version, created_at, last_login_at",
    )
    .bind(id)
    .bind(name)
    .bind(input.role)
    .bind(input.active)
    .fetch_one(&mut *tx)
    .await?;
    let admins: i64 =
        sqlx::query_scalar("SELECT count(*) FROM users WHERE role = 'admin' AND active")
            .fetch_one(&mut *tx)
            .await?;
    if admins == 0 {
        return Err(ApiError::invalid("role", "Hệ thống phải còn ít nhất một quản trị viên."));
    }
    if !account.active {
        sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *tx).await?;
    }
    let detail = json!({
        "before": { "name": before.name, "role": before.role, "active": before.active },
        "after": { "name": account.name, "role": account.role, "active": account.active },
    });
    audit::record(&mut tx, Some(&user), "update", "user", id, detail).await?;
    tx.commit().await?;
    Ok(Json(account))
}

/// Gives an account a new one-time password and signs it out everywhere.
async fn issue_password(
    db: &mut PgConnection,
    actor: Actor<'_>,
    id: Uuid,
) -> ApiResult<AccountWithPassword> {
    let password = one_time_password();
    let hash = hash_password(password.clone()).await?;
    let account: Account = sqlx::query_as(
        "UPDATE users SET password_hash = $2, must_change_password = true, updated_at = now()
         WHERE id = $1
         RETURNING id, email, name, role, active, must_change_password,
                   totp_secret IS NOT NULL AS two_factor, version, created_at, last_login_at",
    )
    .bind(id)
    .bind(hash)
    .fetch_one(&mut *db)
    .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *db).await?;
    let detail = json!({ "email": account.email });
    audit::record(db, actor, "reset_password", "user", id, detail).await?;
    Ok(AccountWithPassword { account, one_time_password: password })
}

async fn reset_password(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<AccountWithPassword>> {
    user.require_admin()?;
    let mut tx = state.db.begin().await?;
    let account = issue_password(&mut tx, Some(&user), id).await?;
    tx.commit().await?;
    Ok(Json(account))
}

/// For someone who lost both their phone and their recovery codes.
async fn reset_two_factor(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require_admin()?;
    let mut tx = state.db.begin().await?;
    let email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    two_factor::remove(&mut tx, id).await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *tx).await?;
    let detail = json!({ "email": email });
    audit::record(&mut tx, Some(&user), "reset_two_factor", "user", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Used by the `recover` command when no administrator can sign in any more.
pub async fn recover(db: &PgPool, email: &str) -> ApiResult<String> {
    let mut tx = db.begin().await?;
    let id: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE email = $1 FOR UPDATE")
        .bind(email.trim().to_lowercase())
        .fetch_one(&mut *tx)
        .await?;
    two_factor::remove(&mut tx, id).await?;
    let account = issue_password(&mut tx, None, id).await?;
    tx.commit().await?;
    Ok(account.one_time_password)
}
