use super::*;
use crate::{
    auth::{ClientIp, Role, Throttle},
    users::{self, NewAccount},
};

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

pub(super) async fn list(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<AccountRequest>>> {
    user.require_admin()?;
    let rows=sqlx::query_as::<_,(Uuid,DateTime<Utc>,String,Value)>(
        "SELECT id,created_at,status,details FROM account_requests ORDER BY (status='pending') DESC,created_at DESC LIMIT 200")
        .fetch_all(&state.db).await?;
    let mut items = Vec::new();
    for (id, created_at, status, details) in rows {
        items.push(AccountRequest {
            id,
            created_at,
            status,
            details: decode(&state.cipher, id, &details)?,
        });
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
    tx.commit().await?;
    Ok(Json(match issued {
        Some(a) => Some(credentials(&state, &user, a, reset).await),
        None => None,
    }))
}
