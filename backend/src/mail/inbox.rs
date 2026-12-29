use super::*;
use crate::{
    audit::Actor,
    auth::{ClientIp, Role, Throttle},
    users::{self, NewAccount},
};
use sqlx::PgConnection;
use std::collections::HashSet;

#[derive(Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
enum RequestKind {
    Account,
    PasswordReset,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct RequestDetails {
    kind: RequestKind,
    email: String,
    username: String,
    name: String,
    message: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AccountRequest {
    id: Uuid,
    created_at: DateTime<Utc>,
    status: String,
    details: RequestDetails,
}

pub(super) async fn submit(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Body(mut d): Body<RequestDetails>,
) -> ApiResult<StatusCode> {
    d.email = users::clean_email(&d.email)?;
    smtp::address(&d.email).map_err(|e| ApiError::invalid("email", e))?;
    d.username = users::clean_username(&d.username)?;
    d.name = text("name", &d.name, usize::from(d.kind == RequestKind::Account), 100)?;
    d.message = text("message", &d.message, 0, 1000)?;
    // Same response whether or not there is a matching account.
    Throttle::start(&state.cipher, &state.db, "account-request", &ip).await?;
    Throttle::start(&state.cipher, &state.db, &format!("request:{}", d.email), "any").await?;
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO account_requests(id,details) VALUES($1,$2)")
        .bind(id)
        .bind(state.cipher.encrypt_json(&format!("account_requests.details:{id}"), &json!(d))?)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::ACCEPTED)
}

fn decode(c: &Cipher, id: Uuid, details: &Value) -> ApiResult<RequestDetails> {
    serde_json::from_value(c.decrypt_json(&format!("account_requests.details:{id}"), details)?)
        .map_err(ApiError::internal)
}

/// Resolves pending account/reset requests that match a manually handled account.
pub(crate) async fn resolve_matching(
    cipher: &Cipher,
    db: &mut PgConnection,
    actor: Actor<'_>,
    username: &str,
    email: &str,
    reset: bool,
) -> ApiResult<()> {
    let rows: Vec<(Uuid, Value)> = sqlx::query_as(
        "SELECT id, details FROM account_requests WHERE status='pending' FOR UPDATE",
    )
    .fetch_all(&mut *db)
    .await?;
    let expected = if reset { RequestKind::PasswordReset } else { RequestKind::Account };
    let handled_by = actor.map(|u| u.id);
    for (id, details) in rows {
        let d = decode(cipher, id, &details)?;
        if d.kind != expected {
            continue;
        }
        if !d.username.eq_ignore_ascii_case(username) && !d.email.eq_ignore_ascii_case(email) {
            continue;
        }
        sqlx::query(
            "UPDATE account_requests SET status='approved',handled_at=now(),handled_by=$2 WHERE id=$1",
        )
        .bind(id)
        .bind(handled_by)
        .execute(&mut *db)
        .await?;
        audit::record(
            cipher,
            db,
            actor,
            "approved",
            "account_request",
            id,
            json!({"kind": d.kind, "auto": true}),
        )
        .await?;
    }
    Ok(())
}

pub(super) async fn list(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<AccountRequest>>> {
    user.require_admin()?;
    let rows = sqlx::query_as::<_, (Uuid, DateTime<Utc>, String, Value)>(
        "SELECT id,created_at,status,details FROM account_requests ORDER BY (status='pending') DESC,created_at DESC LIMIT 200",
    )
    .fetch_all(&state.db)
    .await?;
    let mut items = Vec::with_capacity(rows.len());
    for (id, created_at, status, details) in rows {
        items.push(AccountRequest {
            id,
            created_at,
            status,
            details: decode(&state.cipher, id, &details)?,
        });
    }
    if items.iter().any(|r| r.status == "pending" && r.details.kind == RequestKind::Account) {
        let existing: Vec<(String, String)> =
            sqlx::query_as("SELECT lower(username), lower(email) FROM users")
                .fetch_all(&state.db)
                .await?;
        let mut usernames = HashSet::with_capacity(existing.len());
        let mut emails = HashSet::with_capacity(existing.len());
        for (u, e) in existing {
            usernames.insert(u);
            emails.insert(e);
        }
        let mut reconciled = false;
        for item in &mut items {
            if item.status == "pending"
                && item.details.kind == RequestKind::Account
                && (usernames.contains(&item.details.username.to_lowercase())
                    || emails.contains(&item.details.email.to_lowercase()))
            {
                sqlx::query(
                    "UPDATE account_requests SET status='approved',handled_at=now() WHERE id=$1 AND status='pending'",
                )
                .bind(item.id)
                .execute(&state.db)
                .await?;
                item.status = "approved".into();
                reconciled = true;
            }
        }
        if reconciled {
            items.sort_by_key(|r| (r.status != "pending", std::cmp::Reverse(r.created_at)));
        }
    }
    Ok(Json(items))
}

#[derive(Deserialize)]
pub(super) struct Decision {
    approve: bool,
}

pub(super) async fn review(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<Decision>,
) -> ApiResult<Json<Option<AccountWithPassword>>> {
    user.require_admin()?;
    let mut tx = state.db.begin().await?;
    let details: Value = sqlx::query_scalar(
        "SELECT details FROM account_requests WHERE id=$1 AND status='pending' FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Stale)?;
    let d = decode(&state.cipher, id, &details)?;
    let reset = d.kind == RequestKind::PasswordReset;
    let req_username = d.username.clone();
    let req_email = d.email.clone();
    let issued = if !input.approve {
        None
    } else if reset {
        let uid: Uuid = sqlx::query_scalar(
            "SELECT id FROM users WHERE username=$1 AND email=$2 AND active FOR UPDATE",
        )
        .bind(&d.username)
        .bind(&d.email)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| {
            ApiError::invalid(
                "request",
                "Tên đăng nhập và email không khớp tài khoản đang hoạt động.",
            )
        })?;
        if uid == user.id {
            return Err(ApiError::Forbidden);
        }
        users::require_may_reset(&user, &mut tx, uid).await?;
        Some(users::issue_password(&state.cipher, &mut tx, Some(&user), uid).await?)
    } else {
        Some(
            users::insert(
                &state.cipher,
                &mut tx,
                Some(&user),
                &NewAccount {
                    username: d.username,
                    email: d.email,
                    name: d.name,
                    role: Role::User,
                },
            )
            .await?,
        )
    };
    let status = if input.approve { "approved" } else { "rejected" };
    sqlx::query("UPDATE account_requests SET status=$2,handled_at=now(),handled_by=$3 WHERE id=$1")
        .bind(id)
        .bind(status)
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        status,
        "account_request",
        id,
        json!({"kind":d.kind}),
    )
    .await?;
    if input.approve {
        resolve_matching(&state.cipher, &mut tx, Some(&user), &req_username, &req_email, reset)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(match issued {
        Some(a) => Some(credentials(&state, &user, a, reset).await),
        None => None,
    }))
}
