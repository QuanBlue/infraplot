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
use std::collections::HashSet;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    audit::{self, Actor},
    auth::{Permission, ProjectRole, Role, User},
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    security::{hash_password, one_time_password},
    two_factor,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/users", get(list).post(create))
        .route("/users/{id}", patch(update).delete(remove))
        .route("/users/{id}/projects", put(set_projects))
        .route("/users/{id}/reset-password", post(reset_password))
        .route("/users/{id}/reset-2fa", post(reset_two_factor))
        .route("/directory", get(directory))
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Account {
    pub id: Uuid,
    pub username: String,
    pub email: String,
    pub name: String,
    pub role: Role,
    pub active: bool,
    pub must_change_password: bool,
    pub two_factor: bool,
    pub receive_emails: bool,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub last_login_at: Option<DateTime<Utc>>,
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
    let mut accounts: Vec<AccountRow> = sqlx::query_as(
        "SELECT id, username, email, name, role, active, must_change_password,
                totp_secret IS NOT NULL AS two_factor, receive_emails, version, created_at, last_login_at,
                ARRAY(SELECT pm.project_id FROM project_members pm
                      JOIN projects p ON p.id = pm.project_id
                      WHERE pm.user_id = users.id AND p.deleted_at IS NULL) AS project_ids
         FROM users",
    )
    .fetch_all(&state.db)
    .await?;
    for row in &mut accounts {
        row.account.name = state
            .cipher
            .decrypt_text(&format!("users.name:{}", row.account.id), &row.account.name)?;
    }
    accounts.sort_by_key(|r| (!r.account.active, r.account.name.clone(), r.account.email.clone()));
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
    user.require(Permission::ProjectsEdit)?;
    let mut tx = state.db.begin().await?;
    let (email, role): (String, Role) =
        sqlx::query_as("SELECT email, role FROM users WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    user.require_manages(role)?;
    // Lock both sides of each proposed removal in the same user order as set_members.
    let memberships: Vec<(Uuid, Uuid, ProjectRole)> = sqlx::query_as(
        "SELECT project_id, user_id, role FROM project_members
         WHERE user_id IN ($1, $2) AND project_id IN (
             SELECT pm.project_id FROM project_members pm
             JOIN projects p ON p.id = pm.project_id
             WHERE pm.user_id = $1 AND p.deleted_at IS NULL AND pm.project_id <> ALL($3)
         ) ORDER BY project_id, user_id FOR UPDATE",
    )
    .bind(id)
    .bind(user.id)
    .bind(&input.project_ids)
    .fetch_all(&mut *tx)
    .await?;
    let owned: HashSet<Uuid> = memberships
        .iter()
        .filter(|&&(_, uid, role)| uid == user.id && role == ProjectRole::Owner)
        .map(|&(pid, _, _)| pid)
        .collect();
    let mut remove = Vec::new();
    for (pid, uid, role) in memberships {
        if uid == id {
            if !user.can_change_project_role(role, owned.contains(&pid)) {
                return Err(ApiError::Forbidden);
            }
            remove.push(pid);
        }
    }
    sqlx::query("DELETE FROM project_members WHERE user_id = $1 AND project_id = ANY($2)")
        .bind(id)
        .bind(&remove)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO project_members (project_id, user_id, role)
         SELECT id, $1, 'member' FROM projects WHERE id = ANY($2) AND deleted_at IS NULL
         ON CONFLICT (project_id, user_id) DO NOTHING",
    )
    .bind(id)
    .bind(&input.project_ids)
    .execute(&mut *tx)
    .await?;
    let projects: Vec<Uuid> = sqlx::query_scalar(
        "SELECT pm.project_id FROM project_members pm
         JOIN projects p ON p.id = pm.project_id
         WHERE pm.user_id = $1 AND p.deleted_at IS NULL",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let detail = json!({ "email": email, "projects": projects });
    audit::record(&state.cipher, &mut tx, Some(&user), "set_projects", "user", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Minimal list used to pick project members.
#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Person {
    id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    username: Option<String>,
    name: String,
    email: String,
}

async fn directory(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<Person>>> {
    if !user.can(Permission::ProjectsEdit) && !user.has_any_project_owner() {
        return Err(ApiError::Forbidden);
    }
    let people = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT id, username, name, email FROM users WHERE active) rec",
    )
    .fetch_all(&state.db)
    .await?;
    let mut people: Vec<Person> = state.cipher.decode_all("users", people)?;
    people.sort_by_key(|r| (r.name.clone(), r.email.clone()));
    Ok(Json(people))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewAccount {
    pub username: String,
    pub email: String,
    pub name: String,
    pub role: Role,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AccountWithPassword {
    pub account: Account,
    /// Shown once; only its hash is stored.
    pub one_time_password: String,
    // None when using manual handoff.
    pub email_sent: Option<bool>,
}

const USERNAME_TAKEN: &str = "Tên đăng nhập này đã có người dùng.";

/// Must accept exactly what the `users_username_check` constraint accepts.
pub(crate) fn clean_username(value: &str) -> ApiResult<String> {
    let username = text("username", value, 1, 64)?.to_lowercase();
    let valid = username.starts_with(|c: char| c.is_ascii_alphanumeric())
        && username.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if valid {
        Ok(username)
    } else {
        Err(ApiError::invalid(
            "username",
            "Chỉ dùng chữ không dấu, số, dấu chấm, gạch dưới, gạch ngang; bắt đầu bằng chữ hoặc số.",
        ))
    }
}

pub(crate) fn clean_email(value: &str) -> ApiResult<String> {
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

pub(crate) async fn insert(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    actor: Actor<'_>,
    input: &NewAccount,
) -> ApiResult<AccountWithPassword> {
    let username = clean_username(&input.username)?;
    let email = clean_email(&input.email)?;
    let mut name = text("name", &input.name, 1, 100)?;
    let catalog_match =
        crate::directory::find_contact_for_account(cipher, db, &username, &email).await?;
    if !crate::directory::is_full_name(&name)
        && let Some(full) = catalog_match.as_ref().and_then(|c| c.full_name.as_deref())
    {
        name = full.to_string();
    }
    let password = one_time_password();
    let hash = hash_password(password.clone()).await?;
    let id = Uuid::now_v7();
    let (avatar_original, avatar_mime, avatar_cropped, avatar_crop, avatar_version) =
        if let Some(ref c) = catalog_match
            && let Some(ref cropped) = c.avatar_cropped
        {
            let enc_cropped = cipher.encrypt(&format!("users.avatar_cropped:{id}"), cropped)?;
            let enc_orig = c
                .avatar_original
                .as_deref()
                .map(|b| cipher.encrypt(&format!("users.avatar_original:{id}"), b))
                .transpose()?;
            let enc_mime =
                cipher.encrypt_opt(&format!("users.avatar_mime:{id}"), c.avatar_mime.as_deref())?;
            let enc_crop = c
                .avatar_crop
                .as_ref()
                .map(|v| cipher.encrypt_json(&format!("users.avatar_crop:{id}"), v))
                .transpose()?;
            (enc_orig, enc_mime, Some(enc_cropped), enc_crop, 1i32)
        } else {
            (None, None, None, None, 0i32)
        };
    let mut account: Account = sqlx::query_as(
        "INSERT INTO users (id, email, name, role, password_hash, username,
                            avatar_original, avatar_mime, avatar_cropped, avatar_crop, avatar_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, username, email, name, role, active, must_change_password,
                   totp_secret IS NOT NULL AS two_factor, receive_emails, version, created_at, last_login_at",
    )
    .bind(id)
    .bind(email)
    .bind(cipher.encrypt_text(&format!("users.name:{id}"), &name)?)
    .bind(input.role)
    .bind(hash)
    .bind(username)
    .bind(avatar_original)
    .bind(avatar_mime)
    .bind(avatar_cropped)
    .bind(avatar_crop)
    .bind(avatar_version)
    .fetch_one(&mut *db)
    .await
    .map_err(|error| {
        let constraint = error.as_database_error().and_then(|db| db.constraint());
        if constraint == Some("users_username_key") {
            ApiError::invalid("username", USERNAME_TAKEN)
        } else {
            on_duplicate("email", "Email này đã có tài khoản.")(error)
        }
    })?;
    account.name = cipher.decrypt_text(&format!("users.name:{id}"), &account.name)?;
    let detail = json!({
        "username": account.username, "email": account.email,
        "name": account.name, "role": account.role,
    });
    audit::record(cipher, db, actor, "create", "user", account.id, detail).await?;
    Ok(AccountWithPassword { account, one_time_password: password, email_sent: None })
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<NewAccount>,
) -> ApiResult<(StatusCode, Json<AccountWithPassword>)> {
    user.require_manages(input.role)?;
    let mut tx = state.db.begin().await?;
    let created = insert(&state.cipher, &mut tx, Some(&user), &input).await?;
    crate::mail::inbox::resolve_matching(
        &state.cipher,
        &mut tx,
        Some(&user),
        &created.account.username,
        &created.account.email,
        false,
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(crate::mail::credentials(&state, &user, created, false).await)))
}

/// Used by the `create-admin` command.
pub async fn create_first_admin(
    cipher: &crate::crypto::Cipher,
    db: &PgPool,
    username: &str,
    email: &str,
    name: &str,
) -> ApiResult<String> {
    let input = NewAccount {
        username: username.into(),
        email: email.into(),
        name: name.into(),
        role: Role::SuperAdmin,
    };
    let mut tx = db.begin().await?;
    let created = insert(cipher, &mut tx, None, &input).await?;
    tx.commit().await?;
    Ok(created.one_time_password)
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AccountUpdate {
    username: String,
    name: String,
    role: Role,
    active: bool,
    #[serde(default)]
    receive_emails: Option<bool>,
    version: i32,
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<AccountUpdate>,
) -> ApiResult<Json<Account>> {
    user.require_manages(input.role)?;
    let username = clean_username(&input.username)?;
    let name = text("name", &input.name, 1, 100)?;
    let mut tx = state.db.begin().await?;
    // Serialise account changes so two admins cannot remove each other at the same moment.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('infraplot.accounts'))")
        .execute(&mut *tx)
        .await?;
    let mut before: Account = sqlx::query_as(
        "SELECT id, username, email, name, role, active, must_change_password,
                totp_secret IS NOT NULL AS two_factor, receive_emails, version, created_at, last_login_at
         FROM users WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    user.require_manages(before.role)?;
    before.name = state.cipher.decrypt_text(&format!("users.name:{id}"), &before.name)?;
    if before.version != input.version {
        return Err(ApiError::Stale);
    }

    let receive_emails = input.receive_emails.unwrap_or(before.receive_emails);
    let mut account: Account = sqlx::query_as(
        "UPDATE users SET name = $2, role = $3, active = $4, username = $5, receive_emails = $6,
                version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING id, username, email, name, role, active, must_change_password,
                   totp_secret IS NOT NULL AS two_factor, receive_emails, version, created_at, last_login_at",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("users.name:{id}"), &name)?)
    .bind(input.role)
    .bind(input.active)
    .bind(username)
    .bind(receive_emails)
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate("username", USERNAME_TAKEN))?;
    account.name = state.cipher.decrypt_text(&format!("users.name:{id}"), &account.name)?;
    let admins: i64 =
        sqlx::query_scalar("SELECT count(*) FROM users WHERE role = 'superadmin' AND active")
            .fetch_one(&mut *tx)
            .await?;
    if admins == 0 {
        return Err(ApiError::invalid("role", "Hệ thống phải còn ít nhất một Super Admin."));
    }
    if !account.active {
        sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *tx).await?;
    }
    let detail = json!({
        "before": {
            "username": before.username, "name": before.name,
            "role": before.role, "active": before.active,
        },
        "after": {
            "username": account.username, "name": account.name,
            "role": account.role, "active": account.active,
        },
    });
    audit::record(&state.cipher, &mut tx, Some(&user), "update", "user", id, detail).await?;
    tx.commit().await?;
    Ok(Json(account))
}

/// Deletes an account with its sessions, tokens and memberships. History keeps the email.
async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require_admin()?;
    if id == user.id {
        return Err(ApiError::invalid("id", "Bạn không thể tự xóa tài khoản của mình."));
    }
    let mut tx = state.db.begin().await?;
    // The same lock as `update`, so two admins cannot delete each other at the same moment.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('infraplot.accounts'))")
        .execute(&mut *tx)
        .await?;
    let (username, email, name, role): (String, String, String, Role) =
        sqlx::query_as("DELETE FROM users WHERE id = $1 RETURNING username, email, name, role")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    user.require_manages(role)?;
    let admins: i64 =
        sqlx::query_scalar("SELECT count(*) FROM users WHERE role = 'superadmin' AND active")
            .fetch_one(&mut *tx)
            .await?;
    if admins == 0 {
        return Err(ApiError::invalid("id", "Hệ thống phải còn ít nhất một Super Admin."));
    }
    let name = state.cipher.decrypt_text(&format!("users.name:{id}"), &name)?;
    let detail = json!({ "username": username, "email": email, "name": name });
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "user", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Gives an account a new one-time password and signs it out everywhere.
pub(crate) async fn issue_password(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    actor: Actor<'_>,
    id: Uuid,
) -> ApiResult<AccountWithPassword> {
    let password = one_time_password();
    let hash = hash_password(password.clone()).await?;
    let mut account: Account = sqlx::query_as(
        "UPDATE users SET password_hash = $2, must_change_password = true, updated_at = now()
         WHERE id = $1
         RETURNING id, username, email, name, role, active, must_change_password,
                   totp_secret IS NOT NULL AS two_factor, receive_emails, version, created_at, last_login_at",
    )
    .bind(id)
    .bind(hash)
    .fetch_one(&mut *db)
    .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *db).await?;
    account.name = cipher.decrypt_text(&format!("users.name:{id}"), &account.name)?;
    let detail = json!({ "email": account.email });
    audit::record(cipher, db, actor, "reset_password", "user", id, detail).await?;
    Ok(AccountWithPassword { account, one_time_password: password, email_sent: None })
}

/// Whoever resets an account can sign in as its owner. An admin may therefore only reset
/// ordinary accounts that cannot reach server credentials the admin cannot reach.
pub(crate) async fn require_may_reset(
    user: &User,
    db: &mut PgConnection,
    id: Uuid,
) -> ApiResult<()> {
    let (role, sees_secrets): (Role, bool) = sqlx::query_as(
        "SELECT role,
                EXISTS (SELECT 1 FROM project_members WHERE user_id = users.id AND role IN ('owner', 'infra_bo', 'app_bo'))
         FROM users WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(db)
    .await?;
    user.require_manages(role)?;
    if sees_secrets && !user.is_project_credential_admin() {
        return Err(ApiError::invalid(
            "id",
            "Chỉ Super Admin hoặc Admin Dự án mới được đặt lại mật khẩu hoặc xác thực hai lớp cho Owner và BO.",
        ));
    }
    Ok(())
}

async fn reset_password(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<AccountWithPassword>> {
    user.require_admin()?;
    let mut tx = state.db.begin().await?;
    require_may_reset(&user, &mut tx, id).await?;
    let account = issue_password(&state.cipher, &mut tx, Some(&user), id).await?;
    crate::mail::inbox::resolve_matching(
        &state.cipher,
        &mut tx,
        Some(&user),
        &account.account.username,
        &account.account.email,
        true,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(crate::mail::credentials(&state, &user, account, true).await))
}

/// For someone who lost both their phone and their recovery codes.
async fn reset_two_factor(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require_admin()?;
    let mut tx = state.db.begin().await?;
    require_may_reset(&user, &mut tx, id).await?;
    let email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    two_factor::remove(&mut tx, id).await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(id).execute(&mut *tx).await?;
    let detail = json!({ "email": email });
    audit::record(&state.cipher, &mut tx, Some(&user), "reset_two_factor", "user", id, detail)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Used by the `recover` command when no administrator can sign in any more.
pub async fn recover(
    cipher: &crate::crypto::Cipher,
    db: &PgPool,
    email: &str,
) -> ApiResult<AccountWithPassword> {
    let mut tx = db.begin().await?;
    let id: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE email = $1 FOR UPDATE")
        .bind(email.trim().to_lowercase())
        .fetch_one(&mut *tx)
        .await?;
    two_factor::remove(&mut tx, id).await?;
    let account = issue_password(cipher, &mut tx, None, id).await?;
    tx.commit().await?;
    Ok(account)
}
