//! In-app alerts summary + optional internal SMTP / Webhook alert settings for air-gapped LANs.

pub(crate) mod webhook;

use std::{io, net::IpAddr, time::Duration};

use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpStream, lookup_host},
};
use ts_rs::TS;

use crate::{
    AppState, audit,
    auth::User,
    error::{ApiError, ApiResult, Body, text},
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/settings/alerts", get(get_settings).put(save_settings))
        .route("/settings/alerts/test", post(test_alert))
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AlertSettings {
    pub enabled: bool,
    pub warn_days: i32,
    pub smtp_enabled: bool,
    pub smtp_host: String,
    pub smtp_port: i32,
    pub smtp_from: String,
    pub smtp_to: String,
    pub webhook_enabled: bool,
    pub webhook_url: String,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AlertSettingsInput {
    pub enabled: bool,
    pub warn_days: i32,
    pub smtp_enabled: bool,
    pub smtp_host: String,
    pub smtp_port: i32,
    pub smtp_from: String,
    pub smtp_to: String,
    pub webhook_enabled: bool,
    pub webhook_url: String,
}

async fn get_settings(user: User, State(state): State<AppState>) -> ApiResult<Json<AlertSettings>> {
    user.require_super_admin()?;
    let row: AlertSettings = sqlx::query_as(
        "SELECT enabled, warn_days, smtp_enabled, smtp_host, smtp_port, smtp_from, smtp_to,
                webhook_enabled, webhook_url, updated_at
         FROM alert_settings WHERE id = 1",
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(row.decrypt(&state.cipher)?))
}

pub(crate) fn valid_smtp_host(host: &str) -> bool {
    if host.parse::<IpAddr>().is_ok() {
        return true;
    }
    let name = host.strip_suffix('.').unwrap_or(host);
    name.len() <= 253
        && !name.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        && name.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn webhook_target(value: &str) -> ApiResult<(String, u16)> {
    let invalid = || ApiError::invalid("webhook_url", "URL Webhook không hợp lệ.");
    let url = crate::security::http_url(value).ok_or_else(invalid)?;
    let host = match url.host().ok_or_else(invalid)? {
        url::Host::Ipv6(ip) => ip.to_string(),
        host => host.to_string(),
    };
    let port = url.port_or_known_default().filter(|&p| p > 0).ok_or_else(invalid)?;
    Ok((host, port))
}

pub(crate) fn allowed_address(ip: IpAddr) -> bool {
    let ip = ip.to_canonical();
    if ip.is_loopback() || ip.is_unspecified() {
        return false;
    }
    match ip {
        IpAddr::V4(ip) => !ip.is_link_local(),
        IpAddr::V6(ip) => !ip.is_unicast_link_local(),
    }
}

async fn connect(host: &str, port: u16) -> io::Result<TcpStream> {
    // Apply one deadline to DNS and connection attempts. Never resolve the name again.
    tokio::time::timeout(Duration::from_secs(4), async {
        let addresses: Vec<_> = lookup_host((host, port)).await?.collect();
        if addresses.iter().any(|addr| !allowed_address(addr.ip())) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        TcpStream::connect(addresses.as_slice()).await
    })
    .await?
}

async fn save_settings(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<AlertSettingsInput>,
) -> ApiResult<Json<AlertSettings>> {
    user.require_super_admin()?;
    if !(1..=180).contains(&input.warn_days) {
        return Err(ApiError::invalid("warn_days", "Số ngày cảnh báo từ 1 đến 180."));
    }
    if !(1..=65535).contains(&input.smtp_port) {
        return Err(ApiError::invalid("smtp_port", "Cổng SMTP từ 1 đến 65535."));
    }
    if !input.smtp_host.is_empty() && !valid_smtp_host(&input.smtp_host) {
        return Err(ApiError::invalid("smtp_host", "SMTP Host không hợp lệ."));
    }
    if input.webhook_enabled || !input.webhook_url.is_empty() {
        webhook_target(&input.webhook_url)?;
    }
    let smtp_host = text("smtp_host", &input.smtp_host, 0, 200)?;
    let smtp_from = text("smtp_from", &input.smtp_from, 0, 200)?;
    let smtp_to = text("smtp_to", &input.smtp_to, 0, 500)?;
    let webhook_url = text("webhook_url", &input.webhook_url, 0, 500)?;
    if input.smtp_enabled {
        if smtp_host.is_empty() {
            return Err(ApiError::invalid("smtp_host", "Cần nhập SMTP Host khi bật SMTP."));
        }
        if !smtp_from.contains('@') || smtp_from.contains(char::is_whitespace) {
            return Err(ApiError::invalid("smtp_from", "Email gửi đi (From) không hợp lệ."));
        }
        if smtp_to.is_empty()
            || !smtp_to.split(',').all(|e| {
                let s = e.trim();
                s.contains('@') && !s.contains(char::is_whitespace)
            })
        {
            return Err(ApiError::invalid("smtp_to", "Danh sách email nhận không hợp lệ."));
        }
    }
    let mut tx = state.db.begin().await?;
    let (enabled, webhook_enabled, previous): (bool, bool, String) = sqlx::query_as(
        "SELECT enabled, webhook_enabled, webhook_url FROM alert_settings WHERE id=1 FOR UPDATE",
    )
    .fetch_one(&mut *tx)
    .await?;
    let reset = (!enabled && input.enabled)
        || (!webhook_enabled && input.webhook_enabled)
        || state.cipher.decrypt_text("alert_settings.webhook_url:1", &previous)? != webhook_url;
    let row: AlertSettings = sqlx::query_as(
        "UPDATE alert_settings
         SET enabled = $1, warn_days = $2, smtp_enabled = $3, smtp_host = $4, smtp_port = $5,
             smtp_from = $6, smtp_to = $7, webhook_enabled = $8, webhook_url = $9, updated_at = now()
         WHERE id = 1
         RETURNING enabled, warn_days, smtp_enabled, smtp_host, smtp_port, smtp_from, smtp_to,
                   webhook_enabled, webhook_url, updated_at",
    )
    .bind(input.enabled)
    .bind(input.warn_days)
    .bind(input.smtp_enabled)
    .bind(state.cipher.encrypt_text("alert_settings.smtp_host:1",&smtp_host)?)
    .bind(input.smtp_port)
    .bind(state.cipher.encrypt_text("alert_settings.smtp_from:1",&smtp_from)?)
    .bind(state.cipher.encrypt_text("alert_settings.smtp_to:1",&smtp_to)?)
    .bind(input.webhook_enabled)
    .bind(state.cipher.encrypt_text("alert_settings.webhook_url:1",&webhook_url)?)
    .fetch_one(&mut *tx)
    .await?;
    if reset {
        // Keep any live lease until its owner reports success or releases it.
        sqlx::query(
            "UPDATE webhook_deliveries SET attempts=0, next_try=now(), finished=false
             WHERE delivered_at IS NULL
               AND ((kind,resource,deadline) IN (SELECT kind,resource,deadline FROM alert_deadlines)
                 OR (notice_id IN (SELECT id FROM tls_notices WHERE occurred_at>now()-interval '24 hours')
                   -- Finished without an attempt means skipped on purpose, such as a stopped monitor.
                   -- A recovery may only have been skipped because its outage message never arrived.
                   AND (NOT finished OR attempts>0 OR kind='tls_recovered')))",
        )
        .execute(&mut *tx)
        .await?;
    }
    audit::record(&state.cipher, &mut tx,
        Some(&user),
        "update",
        "alert_settings",
        user.id,
        json!({ "enabled": row.enabled, "smtp_enabled": row.smtp_enabled, "webhook_enabled": row.webhook_enabled }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(row.decrypt(&state.cipher)?))
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AlertTestResult {
    pub ok: bool,
    pub message: String,
}

async fn test_alert(user: User, State(state): State<AppState>) -> ApiResult<Json<AlertTestResult>> {
    user.require_super_admin()?;
    let settings: AlertSettings = sqlx::query_as(
        "SELECT enabled, warn_days, smtp_enabled, smtp_host, smtp_port, smtp_from, smtp_to,
                webhook_enabled, webhook_url, updated_at
         FROM alert_settings WHERE id = 1",
    )
    .fetch_one(&state.db)
    .await?;

    let settings = settings.decrypt(&state.cipher)?;
    let mut notes = Vec::new();
    let mut ok = true;
    if settings.smtp_enabled {
        if !valid_smtp_host(&settings.smtp_host) {
            return Err(ApiError::invalid("smtp_host", "SMTP Host không hợp lệ."));
        }
        let addr = format!("{}:{}", settings.smtp_host, settings.smtp_port);
        match connect(&settings.smtp_host, settings.smtp_port as u16).await {
            Ok(stream) => {
                let mut reader = BufReader::new(stream.take(1024));
                let mut line = String::new();
                let _ =
                    tokio::time::timeout(Duration::from_secs(2), reader.read_line(&mut line)).await;
                let _ = reader.into_inner().into_inner().write_all(b"QUIT\r\n").await;
                notes.push(format!("SMTP {addr}: kết nối thành công."));
            }
            _ => {
                ok = false;
                notes.push(format!("Không kết nối được máy chủ SMTP nội bộ {addr}."));
            }
        }
    }
    if settings.webhook_enabled {
        let test = json!({"kind":"test", "title":"InfraPlot webhook test",
            "text":"InfraPlot webhook test", "sent_at":Utc::now(),
            "record":null, "project_id":null, "deadline":null, "link":null});
        match webhook::send(&settings.webhook_url, test).await {
            Ok(status) => notes.push(format!("Webhook HTTP {status}")),
            Err(reason) => {
                ok = false;
                notes.push(format!("Webhook: {reason}"));
            }
        }
    }
    if notes.is_empty() {
        return Ok(Json(AlertTestResult {
            ok: true,
            message: "Đang dùng chế độ chỉ cảnh báo trong ứng dụng (In-app).".into(),
        }));
    }
    Ok(Json(AlertTestResult { ok, message: notes.join(" ") }))
}

impl AlertSettings {
    fn decrypt(mut self, cipher: &crate::crypto::Cipher) -> ApiResult<Self> {
        self.smtp_host = cipher.decrypt_text("alert_settings.smtp_host:1", &self.smtp_host)?;
        self.smtp_from = cipher.decrypt_text("alert_settings.smtp_from:1", &self.smtp_from)?;
        self.smtp_to = cipher.decrypt_text("alert_settings.smtp_to:1", &self.smtp_to)?;
        self.webhook_url =
            cipher.decrypt_text("alert_settings.webhook_url:1", &self.webhook_url)?;
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outbound_address_policy() {
        for ip in [
            "127.0.0.1",
            "127.9.8.7",
            "169.254.169.254",
            "0.0.0.0",
            "::1",
            "::",
            "fe80::1",
            "febf::42",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
        ] {
            assert!(!allowed_address(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["10.1.2.3", "172.16.1.1", "192.168.0.1", "fd00::1"] {
            assert!(allowed_address(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn alert_destinations() {
        for host in ["mail", "smtp.lan.", "10.0.1.2", "fd00::1"] {
            assert!(valid_smtp_host(host));
        }
        for host in ["", " smtp", "a\nb", "host:25", "-bad", "a..b", "999.0.0.1"] {
            assert!(!valid_smtp_host(host));
        }
        assert_eq!(webhook_target("https://[fd00::1]/hook").unwrap(), ("fd00::1".into(), 443));
        assert_eq!(webhook_target("http://lan:8080?x=1").unwrap(), ("lan".into(), 8080));
        assert!(webhook_target("https://user:secret@host").is_err());
    }
}
