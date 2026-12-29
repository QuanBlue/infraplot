//! Admin-owned senders. Only the designated default handles automated messages.
mod events;
mod inbox;
mod otp;
mod smtp;

pub use events::run;
pub(crate) use otp::consume;

use crate::{
    AppState, audit,
    auth::User,
    crypto::Cipher,
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    users::AccountWithPassword,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;
use uuid::Uuid;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/mail/boxes", get(boxes).put(save))
        .route("/mail/boxes/{id}", delete(remove))
        .route("/mail/boxes/{id}/test", post(test))
        .route("/mail/logs", get(logs))
        .route("/mail/inbox", get(inbox::list))
        .route("/mail/inbox/{id}", post(inbox::review))
        .route("/auth/requests", post(inbox::submit))
        .route("/auth/2fa/email", get(otp::available).post(otp::request))
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MailConfig {
    email: String,
    display_name: String,
    host: String,
    port: u16,
    security: MailSecurity,
    username: String,
    site_url: String,
}

#[derive(Serialize, Deserialize, PartialEq, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
enum MailSecurity {
    Starttls,
    Ssl,
    None,
}

#[derive(Deserialize)]
struct Save {
    id: Option<Uuid>,
    user_id: Uuid,
    config: MailConfig,
    password: Option<String>,
    enabled: bool,
    is_default: bool,
}

#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    user_id: Uuid,
    config: Value,
    password: Option<String>,
    enabled: bool,
    is_default: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Mailbox {
    id: Uuid,
    user_id: Uuid,
    config: MailConfig,
    has_password: bool,
    enabled: bool,
    is_default: bool,
}

impl Stored {
    fn config(&self, c: &Cipher) -> ApiResult<MailConfig> {
        serde_json::from_value(
            c.decrypt_json(&format!("mailboxes.config:{}", self.id), &self.config)?,
        )
        .map_err(ApiError::internal)
    }
}

async fn boxes(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<Mailbox>>> {
    user.require_super_admin()?;
    let rows: Vec<Stored> = sqlx::query_as("SELECT * FROM mailboxes ORDER BY is_default DESC,id")
        .fetch_all(&state.db)
        .await?;
    let mut result = vec![];
    for r in rows {
        result.push(Mailbox {
            id: r.id,
            user_id: r.user_id,
            config: r.config(&state.cipher)?,
            has_password: r.password.is_some(),
            enabled: r.enabled,
            is_default: r.is_default,
        });
    }
    Ok(Json(result))
}

async fn save(
    user: User,
    State(state): State<AppState>,
    Body(mut input): Body<Save>,
) -> ApiResult<StatusCode> {
    user.require_super_admin()?;
    let c = &mut input.config;
    c.host = text("host", &c.host, 1, 253)?;
    if !crate::alerts::valid_smtp_host(&c.host) || c.port == 0 {
        return Err(ApiError::invalid("host", "Địa chỉ hoặc cổng SMTP không hợp lệ."));
    }
    c.email = text("email", &c.email, 1, 254)?;
    smtp::address(&c.email).map_err(|e| ApiError::invalid("email", e))?;
    c.display_name = text("display_name", &c.display_name, 0, 100)?;
    c.username = text("username", &c.username, 0, 254)?;
    if c.display_name.chars().chain(c.username.chars()).any(char::is_control) {
        return Err(ApiError::BadRequest(StatusCode::BAD_REQUEST));
    }
    c.site_url = text("site_url", &c.site_url, 0, 400)?.trim_end_matches('/').into();
    if !c.site_url.is_empty()
        && !crate::security::http_url(&c.site_url).is_some_and(|url| {
            url.query().is_none() && url.fragment().is_none() && url.path() == "/"
        })
    {
        return Err(ApiError::invalid(
            "site_url",
            "Cần địa chỉ gốc của ứng dụng, ví dụ https://infra.example.com.",
        ));
    }
    if input.is_default && !input.enabled {
        return Err(ApiError::invalid("enabled", "Hộp thư mặc định phải được bật."));
    }
    let id = input.id.unwrap_or_else(Uuid::now_v7);
    let mut tx = state.db.begin().await?;
    sqlx::query("LOCK TABLE mailboxes IN SHARE ROW EXCLUSIVE MODE").execute(&mut *tx).await?;
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT FROM users WHERE id=$1 AND active AND role<>'user')",
    )
    .bind(input.user_id)
    .fetch_one(&mut *tx)
    .await?;
    if !valid {
        return Err(ApiError::invalid("user_id", "Chọn quản trị viên đang hoạt động."));
    }
    let old = if input.id.is_some() {
        Some(
            sqlx::query_as::<_, Stored>("SELECT * FROM mailboxes WHERE id=$1")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?,
        )
    } else {
        None
    };
    let password = match input.password.filter(|s| !s.is_empty()) {
        Some(s) if s.len() > 512 || c.username.is_empty() || c.security == MailSecurity::None => {
            return Err(ApiError::invalid(
                "password",
                "Cần tên đăng nhập, TLS và mật khẩu SMTP tối đa 512 byte.",
            ));
        }
        Some(s) => Some(state.cipher.encrypt_text(&format!("mailboxes.password:{id}"), &s)?),
        None if c.username.is_empty() => None,
        None => {
            let err = || {
                ApiError::invalid(
                    "password",
                    "Nhập lại mật khẩu khi đổi máy chủ hoặc tài khoản SMTP.",
                )
            };
            let row = old.as_ref().ok_or_else(err)?;
            let before = row.config(&state.cipher)?;
            if before.host != c.host
                || before.port != c.port
                || before.security != c.security
                || before.username != c.username
                || row.user_id != input.user_id
            {
                return Err(err());
            }
            Some(row.password.clone().ok_or_else(err)?)
        }
    };
    if input.is_default {
        sqlx::query("UPDATE mailboxes SET is_default=false WHERE is_default")
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT INTO mailboxes(id,user_id,config,password,enabled,is_default) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT(id) DO UPDATE SET user_id=$2,config=$3,password=$4,enabled=$5,is_default=$6")
        .bind(id).bind(input.user_id).bind(state.cipher.encrypt_json(&format!("mailboxes.config:{id}"),&json!(c))?).bind(password).bind(input.enabled).bind(input.is_default)
        .execute(&mut *tx).await.map_err(on_duplicate("user_id","Quản trị viên này đã có hộp thư."))?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "save",
        "mailbox",
        id,
        json!({"user_id":input.user_id,"enabled":input.enabled,"is_default":input.is_default}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require_super_admin()?;
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM mailboxes WHERE id=$1 RETURNING id")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "mailbox", id, json!({})).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MailLog {
    id: Uuid,
    created_at: DateTime<Utc>,
    mailbox_id: Option<Uuid>,
    recipient: String,
    kind: String,
    error: Option<String>,
}
async fn logs(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<MailLog>>> {
    user.require_super_admin()?;
    let mut rows: Vec<MailLog> =
        sqlx::query_as("SELECT * FROM mail_logs ORDER BY created_at DESC LIMIT 100")
            .fetch_all(&state.db)
            .await?;
    for r in &mut rows {
        r.recipient =
            state.cipher.decrypt_text(&format!("mail_logs.recipient:{}", r.id), &r.recipient)?;
    }
    Ok(Json(rows))
}

async fn sender(state: &AppState, actor: Option<Uuid>) -> ApiResult<Option<Stored>> {
    Ok(sqlx::query_as(
        "SELECT b.* FROM mailboxes b JOIN users u ON b.user_id=u.id
        WHERE b.enabled AND u.active AND u.role<>'user' AND (b.user_id=$1 OR b.is_default)
        ORDER BY b.is_default LIMIT 1",
    )
    .bind(actor)
    .fetch_optional(&state.db)
    .await?)
}

async fn send(
    state: &AppState,
    row: &Stored,
    to: &str,
    kind: &str,
    subject: &str,
    body: &str,
) -> ApiResult<()> {
    let c = row.config(&state.cipher)?;
    let password = state
        .cipher
        .decrypt_opt(&format!("mailboxes.password:{}", row.id), row.password.as_deref())?;
    let result = smtp::send(&c, password, to, subject, body).await;
    let id = Uuid::now_v7();
    // Never persist the message, OTP, password or an SMTP response containing private details.
    if let Err(e) = sqlx::query(
        "INSERT INTO mail_logs(id,mailbox_id,recipient,kind,error) VALUES($1,$2,$3,$4,$5)",
    )
    .bind(id)
    .bind(row.id)
    .bind(state.cipher.encrypt_text(&format!("mail_logs.recipient:{id}"), to)?)
    .bind(kind)
    .bind(result.err())
    .execute(&state.db)
    .await
    {
        tracing::warn!(%e,"could not record mail delivery");
    }
    result.map_err(|e| ApiError::invalid("smtp", e))
}

async fn test(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require_super_admin()?;
    let row: Stored =
        sqlx::query_as("SELECT * FROM mailboxes WHERE id=$1").bind(id).fetch_one(&state.db).await?;
    send(
        &state,
        &row,
        &user.email,
        "test",
        "Kiểm tra SMTP",
        "Thư thử từ InfraPlot. Máy chủ SMTP đã nhận yêu cầu gửi thư.",
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Called only after committing the account change. Preserve manual handoff on failure.
pub(crate) async fn credentials(
    state: &AppState,
    user: &User,
    mut result: AccountWithPassword,
    reset: bool,
) -> AccountWithPassword {
    let a = &result.account;
    if !a.active {
        return result;
    }
    let row = match sender(state, Some(user.id)).await {
        Ok(Some(row)) => row,
        Ok(None) => return result,
        Err(_) => {
            result.email_sent = Some(false);
            return result;
        }
    };
    let (kind, subject) = if reset {
        ("password_reset", "Mật khẩu tạm mới")
    } else {
        ("account_created", "Tài khoản mới")
    };
    let body = format!(
        "Tên đăng nhập: {}\nMật khẩu tạm: {}\n\nBạn phải đổi mật khẩu ngay khi đăng nhập. Không chia sẻ thông tin này với bất kỳ ai.",
        a.username, result.one_time_password
    );
    let sent = send(state, &row, &a.email, kind, subject, &body).await.is_ok();
    if sent {
        result.one_time_password.clear();
    }
    result.email_sent = Some(sent);
    result
}
