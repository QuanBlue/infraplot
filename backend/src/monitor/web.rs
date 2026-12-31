//! Web checks: one HTTP request, or a sign-in that has to succeed. This is not a browser: no scripts
//! run. Failures are reason codes only, because an address or a page may hold something secret.
use super::{Certificate, form};
use crate::error::{ApiError, ApiResult, text};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use http_body_util::{BodyExt, Full};
use hyper::{Method, Request, StatusCode, header};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use serde::{Deserialize, Serialize};
use std::{net::SocketAddr, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::{TcpStream, lookup_host},
};
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;
use url::{Position, Url};

const MAX_REDIRECTS: usize = 5;
const MAX_BODY: usize = 512 * 1024;
const MAX_HEADERS: usize = 32 * 1024;
const MAX_COOKIES: usize = 50;

// Heartbeat reasons. `notices::reason` has the wording, 0-9 come from the connection.
const STATUS: i16 = 10;
const KEYWORD: i16 = 11;
pub(super) const REJECTED: i16 = 12;
const REDIRECTS: i16 = 13;
const BROKEN: i16 = 14;
pub(super) const STOPPED: i16 = 15;
/// The sign-in moved to another host or to plain HTTP, so the password was not sent.
const WITHHELD: i16 = 16;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum Scheme {
    #[default]
    Https,
    Http,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "UPPERCASE")]
#[ts(export, export_to = "types.ts")]
pub enum WebMethod {
    Get,
    Head,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum SignInMode {
    /// HTTP Basic on the checked path.
    Basic,
    Form,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum SignInFormat {
    Urlencoded,
    Json,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, export_to = "types.ts")]
pub struct WebCheck {
    pub scheme: Scheme,
    /// Missing means the path of the record.
    pub path: Option<String>,
    pub method: WebMethod,
    pub status_min: u16,
    pub status_max: u16,
    pub keyword: String,
    /// Seconds for the whole check, redirects and sign-in included.
    pub timeout: u16,
    pub login: Option<SignIn>,
}
impl Default for WebCheck {
    fn default() -> Self {
        Self {
            scheme: Scheme::Https,
            path: None,
            method: WebMethod::Get,
            status_min: 200,
            status_max: 399,
            keyword: String::new(),
            timeout: 10,
            login: None,
        }
    }
}

/// How to sign in. The account itself is stored apart from this.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, export_to = "types.ts")]
pub struct SignIn {
    pub mode: SignInMode,
    /// Someone accepted that the password travels unencrypted.
    pub allow_plain: bool,
    /// Opened first for its cookies and hidden inputs. Empty: not needed.
    pub page: String,
    pub submit: String,
    pub format: SignInFormat,
    pub user_field: String,
    pub password_field: String,
    pub present: String,
    pub absent: String,
    /// Opened with the session afterwards.
    pub then_path: String,
    pub then_keyword: String,
}
impl Default for SignIn {
    fn default() -> Self {
        Self {
            mode: SignInMode::Form,
            allow_plain: false,
            page: String::new(),
            submit: String::new(),
            format: SignInFormat::Urlencoded,
            user_field: "username".into(),
            password_field: "password".into(),
            present: String::new(),
            absent: String::new(),
            then_path: String::new(),
            then_keyword: String::new(),
        }
    }
}

fn clean_path(field: &'static str, value: &mut String) -> ApiResult<()> {
    *value = text(field, value, 0, 500)?;
    // "//host" and "/\host" would name another server.
    if !value.is_empty()
        && (!value.starts_with('/')
            || value.starts_with("//")
            || value
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '\\' | '#')))
    {
        return Err(ApiError::invalid(
            field,
            "Đường dẫn phải bắt đầu bằng một dấu / (vd: /login).",
        ));
    }
    Ok(())
}

impl WebCheck {
    pub(super) fn clean(&mut self) -> ApiResult<()> {
        if let Some(path) = &mut self.path {
            clean_path("path", path)?;
        }
        self.path = self.path.take().filter(|p| !p.is_empty());
        self.keyword = text("keyword", &self.keyword, 0, 200)?;
        if !(1..=30).contains(&self.timeout) {
            return Err(ApiError::invalid("timeout", "Thời gian chờ từ 1 đến 30 giây."));
        }
        if self.status_min < 100 || self.status_max > 599 || self.status_min > self.status_max {
            return Err(ApiError::invalid("status_min", "Khoảng mã HTTP nằm trong 100–599."));
        }
        if self.method == WebMethod::Head && !self.keyword.is_empty() {
            return Err(ApiError::invalid(
                "keyword",
                "Phương thức HEAD không trả về nội dung nên không tìm được từ khóa. Hãy dùng GET.",
            ));
        }
        let Some(login) = &mut self.login else { return Ok(()) };
        if self.scheme == Scheme::Http && !login.allow_plain {
            return Err(ApiError::invalid(
                "allow_plain",
                "HTTP không mã hóa mật khẩu trên đường truyền. Hãy dùng HTTPS hoặc xác nhận chấp nhận rủi ro.",
            ));
        }
        if login.mode == SignInMode::Basic {
            let allow_plain = login.allow_plain;
            *login = SignIn { mode: SignInMode::Basic, allow_plain, ..Default::default() };
            return Ok(());
        }
        clean_path("page", &mut login.page)?;
        clean_path("submit", &mut login.submit)?;
        clean_path("then_path", &mut login.then_path)?;
        if login.submit.is_empty() {
            return Err(ApiError::invalid(
                "submit",
                "Cần nhập đường dẫn nhận tài khoản và mật khẩu.",
            ));
        }
        login.user_field = text("user_field", &login.user_field, 1, 100)?;
        login.password_field = text("password_field", &login.password_field, 1, 100)?;
        if login.user_field == login.password_field {
            return Err(ApiError::invalid("password_field", "Hai tên trường phải khác nhau."));
        }
        login.present = text("present", &login.present, 0, 200)?;
        login.absent = text("absent", &login.absent, 0, 200)?;
        login.then_keyword = text("then_keyword", &login.then_keyword, 0, 200)?;
        if login.then_path.is_empty() && !login.then_keyword.is_empty() {
            return Err(ApiError::invalid("then_path", "Cần nhập trang để tìm nội dung này."));
        }
        if login.present.is_empty() && login.absent.is_empty() && login.then_keyword.is_empty() {
            return Err(ApiError::invalid(
                "present",
                "Nhiều trang vẫn trả về mã 200 khi sai mật khẩu. Hãy nhập ít nhất một dấu hiệu: nội dung \
                 chỉ có khi đăng nhập thành công, nội dung báo sai mật khẩu, hoặc một trang chỉ mở được \
                 sau khi đăng nhập kèm nội dung của trang đó.",
            ));
        }
        Ok(())
    }
}

pub(super) struct Target<'a> {
    pub host: &'a str,
    pub port: Option<u16>,
    /// Used when the settings leave the path open.
    pub path: &'a str,
    pub allow_untrusted: bool,
    pub web: &'a WebCheck,
    pub account: Option<(&'a str, &'a str)>,
}

#[derive(Debug, Default)]
pub(super) struct Outcome {
    pub reason: i16,
    /// The HTTP status, when it explains the reason.
    pub status: Option<i16>,
    pub cert: Option<Certificate>,
    /// The certificate behind the proxy, when it was read as well. It never decides about health.
    pub origin: Option<super::origin::Reading>,
}

/// A reason code and, when it helps, the HTTP status.
#[derive(Debug)]
struct Fail(i16, Option<StatusCode>);
type Step<T> = Result<T, Fail>;
const fn fail(reason: i16) -> Fail {
    Fail(reason, None)
}

#[cfg(test)]
tokio::task_local! {
    /// Host names of local test servers. Everything else follows the normal rules.
    pub(crate) static HOSTS: std::collections::HashMap<&'static str, SocketAddr>;
}

/// The caller connects to these addresses and never resolves the name again.
pub(super) async fn resolve(host: &str, port: u16) -> Result<Vec<SocketAddr>, i16> {
    #[cfg(test)]
    if let Ok(Some(address)) = HOSTS.try_with(|hosts| hosts.get(host).copied()) {
        return Ok(vec![address]);
    }
    let addresses: Vec<_> = lookup_host((host, port)).await.map_err(|_| 7i16)?.collect();
    if addresses.is_empty() {
        return Err(7);
    }
    if addresses.iter().any(|a| !crate::alerts::allowed_address(a.ip())) {
        return Err(9);
    }
    Ok(addresses)
}

struct Cookie {
    host: String,
    /// Set over HTTPS, so it stays there.
    secure: bool,
    name: String,
    value: String,
}

struct Payload {
    content_type: &'static str,
    body: Bytes,
    referer: String,
}

struct Page {
    url: Url,
    status: StatusCode,
    text: String,
}
impl Page {
    fn contains(&self, words: &str) -> bool {
        self.text.contains(&words.nfc().collect::<String>())
    }
}

struct Session<'a> {
    target: &'a Target<'a>,
    /// The address the account belongs to.
    home: Url,
    cookies: Vec<Cookie>,
    cert: Option<Certificate>,
    started: bool,
    /// An untrusted issuer was accepted on the way.
    untrusted: bool,
}

pub(super) async fn check(target: &Target<'_>) -> Outcome {
    let scheme = if target.web.scheme == Scheme::Https { "https" } else { "http" };
    let host = match target.host.parse::<std::net::Ipv6Addr>() {
        Ok(ip) => format!("[{ip}]"),
        Err(_) => target.host.to_owned(),
    };
    let Some(mut home) = crate::security::http_url(&format!("{scheme}://{host}/"))
        .filter(|url| url.path() == "/" && url.query().is_none() && url.port().is_none())
    else {
        return Outcome { reason: 7, ..Default::default() };
    };
    let _ = home.set_port(target.port);
    let mut session =
        Session { target, home, cookies: vec![], cert: None, started: false, untrusted: false };
    let limit = Duration::from_secs(target.web.timeout.into());
    let result = tokio::time::timeout(limit, session.run()).await.unwrap_or(Err(fail(6)));
    let (reason, status) = match result {
        Ok(()) => (if session.untrusted { 4 } else { 0 }, None),
        Err(Fail(reason, status)) => (reason, status.map(|s| s.as_u16() as i16)),
    };
    Outcome { reason, status, cert: session.cert, origin: None }
}

impl Session<'_> {
    fn url(&self, path: &str) -> Step<Url> {
        let url =
            self.home.join(if path.is_empty() { "/" } else { path }).map_err(|_| fail(BROKEN))?;
        // Saved paths are checked too. The account must never follow a mistake in either place.
        if url.origin() == self.home.origin() { Ok(url) } else { Err(fail(WITHHELD)) }
    }

    fn encrypted_or_allowed(&self, url: &Url) -> bool {
        let plain = self.target.web.login.as_ref().is_some_and(|l| l.allow_plain);
        url.scheme() == "https" || plain
    }

    /// Whether the password may go to this address: the same host, on the checked port or on the
    /// standard HTTPS port that a site may upgrade to.
    fn may_send_password(&self, url: &Url) -> bool {
        let port = url.port_or_known_default();
        url.host() == self.home.host()
            && (port == self.home.port_or_known_default()
                || (url.scheme() == "https" && port == Some(443)))
            && self.encrypted_or_allowed(url)
    }

    fn accepted(&self, page: &Page) -> Step<()> {
        let web = self.target.web;
        if (web.status_min..=web.status_max).contains(&page.status.as_u16()) {
            Ok(())
        } else {
            Err(Fail(STATUS, Some(page.status)))
        }
    }

    async fn run(&mut self) -> Step<()> {
        let web = self.target.web;
        match (&web.login, self.target.account) {
            (Some(login), Some(account)) if login.mode == SignInMode::Form => {
                self.sign_in(login, account).await
            }
            (Some(_), Some((user, password))) => {
                let value = data_encoding::BASE64.encode(format!("{user}:{password}").as_bytes());
                self.request(Some(format!("Basic {value}"))).await
            }
            (Some(_), None) => Err(fail(REJECTED)),
            (None, _) => self.request(None).await,
        }
    }

    async fn request(&mut self, basic: Option<String>) -> Step<()> {
        let web = self.target.web;
        let url = self.url(web.path.as_deref().unwrap_or(self.target.path))?;
        let method = if web.method == WebMethod::Head { Method::HEAD } else { Method::GET };
        let signed = basic.is_some();
        let page = self.open(method, url, None, basic, !web.keyword.is_empty()).await?;
        if signed && matches!(page.status.as_u16(), 401 | 403) {
            return Err(Fail(REJECTED, Some(page.status)));
        }
        self.accepted(&page)?;
        if !web.keyword.is_empty() && !page.contains(&web.keyword) {
            return Err(fail(KEYWORD));
        }
        Ok(())
    }

    async fn sign_in(&mut self, login: &SignIn, (user, password): (&str, &str)) -> Step<()> {
        let mut fields = vec![];
        let mut referer = self.home.to_string();
        if !login.page.is_empty() {
            let page = self.open(Method::GET, self.url(&login.page)?, None, None, true).await?;
            if !self.may_send_password(&page.url) {
                return Err(fail(WITHHELD));
            }
            if !page.status.is_success() {
                return Err(Fail(STATUS, Some(page.status)));
            }
            referer = page.url[..Position::AfterPath].to_owned();
            fields = form::hidden(&page.text, &login.password_field);
            fields.retain(|(name, _)| *name != login.user_field && *name != login.password_field);
        }
        fields.push((login.user_field.clone(), user.to_owned()));
        fields.push((login.password_field.clone(), password.to_owned()));
        let (content_type, body) = match login.format {
            SignInFormat::Urlencoded => (
                "application/x-www-form-urlencoded",
                url::form_urlencoded::Serializer::new(String::new()).extend_pairs(fields).finish(),
            ),
            SignInFormat::Json => {
                let values: serde_json::Map<_, _> =
                    fields.into_iter().map(|(name, value)| (name, value.into())).collect();
                ("application/json", serde_json::Value::Object(values).to_string())
            }
        };
        let payload = Payload { content_type, body: body.into(), referer };
        let read = !login.present.is_empty() || !login.absent.is_empty();
        let answer =
            self.open(Method::POST, self.url(&login.submit)?, Some(payload), None, read).await?;
        self.signed_in(&answer)?;
        if (!login.present.is_empty() && !answer.contains(&login.present))
            || (!login.absent.is_empty() && answer.contains(&login.absent))
        {
            return Err(fail(REJECTED));
        }
        if !login.then_path.is_empty() {
            let read = !login.then_keyword.is_empty();
            let page =
                self.open(Method::GET, self.url(&login.then_path)?, None, None, read).await?;
            self.signed_in(&page)?;
            if read && !page.contains(&login.then_keyword) {
                return Err(fail(REJECTED));
            }
        }
        Ok(())
    }

    /// These codes answer a wrong password on common sites, whatever range was accepted.
    fn signed_in(&self, page: &Page) -> Step<()> {
        if matches!(page.status.as_u16(), 400 | 401 | 403 | 422 | 423) {
            return Err(Fail(REJECTED, Some(page.status)));
        }
        self.accepted(page)
    }

    /// One request with its redirects. Every hop is resolved, checked and connected on its own.
    async fn open(
        &mut self,
        mut method: Method,
        mut url: Url,
        mut payload: Option<Payload>,
        basic: Option<String>,
        read: bool,
    ) -> Step<Page> {
        for _ in 0..=MAX_REDIRECTS {
            if (payload.is_some() || basic.is_some()) && !self.may_send_password(&url) {
                return Err(fail(WITHHELD));
            }
            let (status, next, body) =
                self.exchange(&method, &url, payload.as_ref(), basic.as_deref(), read).await?;
            let Some(next) = next else {
                let text = String::from_utf8_lossy(&body).nfc().collect();
                return Ok(Page { url, status, text });
            };
            url = next;
            if !matches!(status.as_u16(), 307 | 308) && method == Method::POST {
                method = Method::GET;
                payload = None;
            }
        }
        Err(fail(REDIRECTS))
    }

    async fn exchange(
        &mut self,
        method: &Method,
        url: &Url,
        payload: Option<&Payload>,
        basic: Option<&str>,
        read: bool,
    ) -> Step<(StatusCode, Option<Url>, Vec<u8>)> {
        let first = !std::mem::replace(&mut self.started, true);
        let host = match url.host() {
            Some(url::Host::Ipv6(ip)) => ip.to_string(),
            Some(host) => host.to_string(),
            None => return Err(fail(BROKEN)),
        };
        let port = url.port_or_known_default().ok_or(fail(BROKEN))?;
        let addresses = resolve(&host, port).await.map_err(fail)?;
        let stream = TcpStream::connect(addresses.as_slice()).await.map_err(|_| fail(5))?;

        let mut request = Request::builder()
            .method(method)
            .uri(&url[Position::BeforePath..Position::AfterQuery])
            .header(header::HOST, &url[Position::BeforeHost..Position::AfterPort])
            .header(header::USER_AGENT, "InfraPlot-Monitor")
            .header(header::ACCEPT, "text/html,application/json;q=0.9,*/*;q=0.8")
            .header(header::ACCEPT_ENCODING, "identity")
            .header(header::CONNECTION, "close");
        let cookies = self.cookies_for(url, &host);
        if !cookies.is_empty() {
            request = request.header(header::COOKIE, cookies);
        }
        if let Some(value) = basic {
            request = request.header(header::AUTHORIZATION, value);
        }
        let mut body = Bytes::new();
        if let Some(payload) = payload {
            // Some frameworks compare these two with the host as part of their CSRF check.
            request = request
                .header(header::CONTENT_TYPE, payload.content_type)
                .header(header::ORIGIN, self.home.origin().ascii_serialization())
                .header(header::REFERER, &payload.referer);
            body = payload.body.clone();
        }
        let request = request.body(Full::new(body)).map_err(|_| fail(BROKEN))?;

        let (head, body) = if url.scheme() == "https" {
            let name = ServerName::try_from(host.clone()).map_err(|_| fail(7))?;
            let (reason, cert, tls) = super::tls(stream, name, super::roots()).await;
            if first {
                self.cert = cert;
            }
            match reason {
                0 => {}
                4 if self.target.allow_untrusted => self.untrusted = true,
                // Nothing was sent yet, so an impostor learns nothing.
                other => return Err(fail(other)),
            }
            talk(tls.ok_or(fail(8))?, request, read).await?
        } else {
            talk(stream, request, read).await?
        };
        for value in head.headers.get_all(header::SET_COOKIE) {
            self.keep_cookie(url, &host, value.to_str().unwrap_or_default());
        }
        let next = if matches!(head.status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            head.headers.get(header::LOCATION).map(|to| {
                let to = to.to_str().ok().and_then(|to| url.join(to).ok());
                to.filter(|to| crate::security::http_url(to.as_str()).is_some()).ok_or(fail(BROKEN))
            })
        } else {
            None
        };
        Ok((head.status, next.transpose()?, body))
    }

    /// Cookies are as good as the password, so they only return to the host that set them.
    fn cookies_for(&self, url: &Url, host: &str) -> String {
        self.cookies
            .iter()
            .filter(|c| c.host == host && (!c.secure || self.encrypted_or_allowed(url)))
            .map(|c| format!("{}={}", c.name, c.value))
            .collect::<Vec<_>>()
            .join("; ")
    }

    fn keep_cookie(&mut self, url: &Url, host: &str, line: &str) {
        let mut parts = line.split(';').map(str::trim);
        let Some((name, value)) = parts.next().and_then(|pair| pair.split_once('=')) else {
            return;
        };
        self.cookies.retain(|c| c.host != host || c.name != name);
        let expired = parts.filter_map(|p| p.split_once('=')).any(|(key, value)| {
            if key.eq_ignore_ascii_case("max-age") {
                value.parse::<i64>().is_ok_and(|n| n <= 0)
            } else {
                key.eq_ignore_ascii_case("expires")
                    && DateTime::parse_from_rfc2822(value).is_ok_and(|at| at < Utc::now())
            }
        });
        if !expired && !name.is_empty() && self.cookies.len() < MAX_COOKIES {
            self.cookies.push(Cookie {
                host: host.into(),
                secure: url.scheme() == "https",
                name: name.into(),
                value: value.into(),
            });
        }
    }
}

/// Sends one request. The body is read only when asked for, up to the limit.
async fn talk(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    request: Request<Full<Bytes>>,
    read: bool,
) -> Step<(hyper::http::response::Parts, Vec<u8>)> {
    let (mut sender, connection) = hyper::client::conn::http1::Builder::new()
        .max_buf_size(MAX_HEADERS)
        .handshake(TokioIo::new(stream))
        .await
        .map_err(|_| fail(BROKEN))?;
    let work = async {
        let response = sender.send_request(request).await.map_err(|_| fail(BROKEN))?;
        let (head, mut body) = response.into_parts();
        let mut data = vec![];
        let read =
            read && !(head.status.is_redirection() && head.headers.contains_key(header::LOCATION));
        while read && data.len() < MAX_BODY {
            let Some(frame) = body.frame().await else { break };
            if let Ok(bytes) = frame.map_err(|_| fail(BROKEN))?.into_data() {
                data.extend_from_slice(&bytes[..bytes.len().min(MAX_BODY - data.len())]);
            }
        }
        Ok((head, data))
    };
    tokio::pin!(work);
    tokio::select! {
        result = &mut work => result,
        // The connection may end first; its last bytes are still waiting to be read.
        _ = connection => work.await,
    }
}
