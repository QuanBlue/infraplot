use super::{MailConfig, MailSecurity};
use lettre::{
    Address, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    message::{Mailbox, MultiPart},
    transport::smtp::{
        authentication::Credentials,
        client::{Tls, TlsParameters},
    },
};
use std::time::Duration;

pub(super) fn address(s: &str) -> Result<Address, &'static str> {
    if s.chars().any(char::is_control) {
        return Err("Email không hợp lệ.");
    }
    s.parse().map_err(|_| "Email không hợp lệ.")
}

pub(super) async fn send(
    c: &MailConfig,
    password: Option<String>,
    to: &str,
    subject: &str,
    body: &str,
) -> Result<(), &'static str> {
    let subject = format!("[InfraPlot] {subject}");
    let body = if c.site_url.is_empty() {
        body.into()
    } else {
        format!("{body}\n\nInfraPlot: {}", c.site_url)
    };
    let escape = |v: &str| {
        v.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    };
    let html = format!(
        "<div style='font:16px/1.6 sans-serif;max-width:580px;margin:auto;border-top:4px solid #11675e;padding:20px'><b>InfraPlot</b><h2>{}</h2><p>{}</p></div>",
        escape(subject.trim_start_matches("[InfraPlot] ")),
        escape(&body).replace('\n', "<br>")
    );
    let msg = Message::builder()
        .from(Mailbox::new(Some(c.display_name.clone()), address(&c.email)?))
        .to(Mailbox::new(None, address(to)?))
        .subject(subject)
        .multipart(MultiPart::alternative_plain_html(body, html))
        .map_err(|_| "Không tạo được email.")?;
    tokio::time::timeout(Duration::from_secs(12), async {
        let ips: Vec<_> = tokio::net::lookup_host((c.host.as_str(), c.port))
            .await
            .map_err(|_| "Không tìm thấy máy chủ SMTP.")?
            .collect();
        if ips.is_empty()
            || ips.iter().any(|a| !crate::alerts::allowed_address(a.ip()) || a.ip().is_multicast())
        {
            return Err("Địa chỉ máy chủ SMTP bị chặn.");
        }
        // Pin the checked IP while retaining the hostname for SNI and certificate verification.
        let ip = ips.iter().find(|a| a.is_ipv4()).unwrap_or(&ips[0]).ip();
        let mut builder =
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(ip.to_string()).port(c.port);
        if c.security != MailSecurity::None {
            let tls = TlsParameters::new(c.host.clone()).map_err(|_| "Không khởi tạo được TLS.")?;
            builder = builder.tls(if c.security == MailSecurity::Ssl {
                Tls::Wrapper(tls)
            } else {
                Tls::Required(tls)
            });
        }
        if let Some(pass) = password {
            if c.security == MailSecurity::None {
                return Err("Xác thực SMTP cần TLS.");
            }
            builder = builder.credentials(Credentials::new(c.username.clone(), pass));
        }
        builder.build().send(msg).await.map_err(|e| {
            if e.is_tls() {
                "Không xác minh được TLS."
            } else if e.status().is_some_and(|code| u16::from(code) == 535) {
                "Sai thông tin đăng nhập SMTP."
            } else if e.is_permanent() {
                "Máy chủ SMTP từ chối thư."
            } else {
                "Không gửi được thư. Kiểm tra máy chủ và cổng SMTP."
            }
        })?;
        Ok(())
    })
    .await
    .map_err(|_| "Máy chủ SMTP phản hồi quá chậm.")?
}
