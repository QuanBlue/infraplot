//! Admin-owned senders. Only the designated default handles automated messages.
mod events;
pub(crate) mod inbox;
mod otp;
mod smtp;
mod template;
pub(crate) mod webhooks;

use template::{Brand, EmailContent, Row, Signature};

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
    subject: String,
    sender_email: String,
    actor_name: String,
    batch_id: Option<Uuid>,
}

async fn logs(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<MailLog>>> {
    user.require_super_admin()?;
    let mut rows: Vec<MailLog> = sqlx::query_as(
        "SELECT id, created_at, mailbox_id, recipient, kind, error, subject, sender_email, actor_name, batch_id
         FROM mail_logs ORDER BY created_at DESC LIMIT 500",
    )
    .fetch_all(&state.db)
    .await?;
    let mut box_emails = std::collections::HashMap::new();
    let stored_boxes: Vec<Stored> =
        sqlx::query_as("SELECT * FROM mailboxes").fetch_all(&state.db).await?;
    for b in stored_boxes {
        if let Ok(cfg) = b.config(&state.cipher) {
            box_emails.insert(b.id, cfg.email);
        }
    }
    for r in &mut rows {
        r.recipient =
            state.cipher.decrypt_text(&format!("mail_logs.recipient:{}", r.id), &r.recipient)?;
        r.subject =
            state.cipher.decrypt_text_compat(&format!("mail_logs.subject:{}", r.id), &r.subject)?;
        r.sender_email = state
            .cipher
            .decrypt_text_compat(&format!("mail_logs.sender_email:{}", r.id), &r.sender_email)?;
        r.actor_name = state
            .cipher
            .decrypt_text_compat(&format!("mail_logs.actor_name:{}", r.id), &r.actor_name)?;
        if r.sender_email.is_empty()
            && let Some(mid) = r.mailbox_id
            && let Some(email) = box_emails.get(&mid)
        {
            r.sender_email = email.clone();
        }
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

fn site_link(c: &MailConfig, path: &str) -> Option<String> {
    if c.site_url.is_empty() {
        None
    } else {
        Some(format!("{}{path}", c.site_url.trim_end_matches('/')))
    }
}

fn default_signature(c: &MailConfig, title: &str) -> Signature {
    let name = if c.display_name.trim().is_empty() { "InfraPlot" } else { c.display_name.trim() };
    Signature {
        name: name.into(),
        title: title.into(),
        email: Some(c.email.clone()),
        url: (!c.site_url.is_empty()).then(|| c.site_url.clone()),
    }
}

pub(super) struct SendMeta<'a> {
    pub kind: &'a str,
    pub subject: &'a str,
    pub button_path: Option<(&'a str, &'a str)>,
    pub sig_title: &'a str,
    pub actor_name: Option<&'a str>,
    pub batch_id: Option<Uuid>,
}

async fn send(
    state: &AppState,
    row: &Stored,
    to: &str,
    meta: SendMeta<'_>,
    mut content: EmailContent,
) -> ApiResult<()> {
    let c = row.config(&state.cipher)?;
    if content.button.is_none()
        && let Some((label, path)) = meta.button_path
        && let Some(url) = site_link(&c, path)
    {
        content.button = Some((label.into(), url));
    }
    if content.signature.is_none() {
        content.signature = Some(default_signature(&c, meta.sig_title));
    }
    let (theme_color, icon_data, icon_mime): (String, Option<Vec<u8>>, Option<String>) =
        sqlx::query_as("SELECT theme_color, icon_data, icon_mime FROM app_settings WHERE id = 1")
            .fetch_optional(&state.db)
            .await?
            .unwrap_or_else(|| ("monochrome".into(), None, None));
    let inline_logo = match (icon_data, icon_mime) {
        (Some(bytes), Some(mime))
            if !bytes.is_empty()
                && matches!(
                    mime.as_str(),
                    "image/png" | "image/jpeg" | "image/webp" | "image/gif"
                ) =>
        {
            (bytes, mime)
        }
        _ => (template::DEFAULT_LOGO_PNG.to_vec(), "image/png".into()),
    };
    let brand = Brand::from_theme(&theme_color, Some(format!("cid:{}", template::LOGO_CID)));
    let password = state
        .cipher
        .decrypt_opt(&format!("mailboxes.password:{}", row.id), row.password.as_deref())?;
    let result =
        smtp::send(&c, password, to, meta.subject, &brand, Some(inline_logo), &content).await;
    let id = Uuid::now_v7();
    let actor = meta.actor_name.unwrap_or("");
    // Never persist the message, OTP, password or an SMTP response containing private details.
    if let Err(e) = sqlx::query(
        "INSERT INTO mail_logs(id,mailbox_id,recipient,kind,error,subject,sender_email,actor_name,batch_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    )
    .bind(id)
    .bind(row.id)
    .bind(state.cipher.encrypt_text(&format!("mail_logs.recipient:{id}"), to)?)
    .bind(meta.kind)
    .bind(result.err())
    .bind(state.cipher.encrypt_text(&format!("mail_logs.subject:{id}"), meta.subject)?)
    .bind(state.cipher.encrypt_text(&format!("mail_logs.sender_email:{id}"), &c.email)?)
    .bind(state.cipher.encrypt_text(&format!("mail_logs.actor_name:{id}"), actor)?)
    .bind(meta.batch_id)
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
    let c = row.config(&state.cipher)?;
    let content = EmailContent {
        preheader: "Thư kiểm tra cấu hình SMTP từ InfraPlot.".into(),
        title: "Kiểm tra cấu hình SMTP".into(),
        paragraphs: vec![
            "Thư thử từ InfraPlot. Máy chủ SMTP đã nhận và chuyển phát thành công yêu cầu gửi thư."
                .into(),
        ],
        rows: vec![
            Row::new("Máy chủ SMTP", format!("{}:{}", c.host, c.port)),
            Row::mailto("Địa chỉ gửi", &c.email),
            Row::mailto("Người nhận", &user.email),
        ],
        notice: Some(
            "Nếu bạn nhận được email này, hộp thư SMTP của InfraPlot đã sẵn sàng hoạt động.".into(),
        ),
        footer: "Email kiểm tra được gửi từ trang Hệ thống → Email của InfraPlot.".into(),
        ..Default::default()
    };
    send(
        &state,
        &row,
        &user.email,
        SendMeta {
            kind: "test",
            subject: "Kiểm tra SMTP",
            button_path: Some(("Mở InfraPlot", "")),
            sig_title: "Hệ thống thông báo tự động",
            actor_name: Some(&user.username),
            batch_id: None,
        },
        content,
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
    let (kind, title, intro, footer) = if reset {
        (
            "password_reset",
            "Mật khẩu tạm mới",
            format!(
                "Xin chào {}, quản trị viên đã đặt lại mật khẩu cho tài khoản InfraPlot của bạn.",
                a.name
            ),
            "Email này được gửi vì quản trị viên vừa đặt lại mật khẩu tài khoản InfraPlot của bạn.",
        )
    } else {
        (
            "account_created",
            "Tài khoản mới",
            format!(
                "Xin chào {}, tài khoản InfraPlot của bạn đã được tạo. Sử dụng thông tin bên dưới để đăng nhập lần đầu.",
                a.name
            ),
            "Email này được gửi vì quản trị viên vừa tạo tài khoản InfraPlot cho bạn.",
        )
    };
    let subject = format!("{title} · @{}", a.username);
    let content = EmailContent {
        preheader: format!("{title} cho tài khoản {}", a.username),
        title: title.into(),
        paragraphs: vec![intro],
        credentials: vec![
            Row::new("Tên đăng nhập", &a.username),
            Row::new("Mật khẩu tạm", &result.one_time_password),
        ],
        notice: Some(
            "Bạn sẽ được yêu cầu đổi mật khẩu ngay khi đăng nhập. Không chia sẻ thông tin này với bất kỳ ai."
                .into(),
        ),
        footer: footer.into(),
        ..Default::default()
    };
    let sent = send(
        state,
        &row,
        &a.email,
        SendMeta {
            kind,
            subject: &subject,
            button_path: Some(("Đăng nhập InfraPlot", "/login")),
            sig_title: "Quản trị hệ thống InfraPlot",
            actor_name: Some(&user.username),
            batch_id: None,
        },
        content,
    )
    .await
    .is_ok();
    if sent {
        result.one_time_password.clear();
    }
    result.email_sent = Some(sent);
    result
}
