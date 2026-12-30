//! WikiHub integration: global Super Admin connection settings, per-project Space/page
//! bindings, and server-side proxy for browsing, searching, previewing, and creating pages
//! in WikiHub via scoped Service API Tokens (`whk_...`).

use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{Method, StatusCode},
    routing::{get, post},
};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use http_body_util::{BodyExt, Full};
use hyper::{Request, header};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_rustls::{TlsConnector, rustls};
use ts_rs::TS;
use url::Url;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::User,
    error::{ApiError, ApiResult, Body, text},
    projects,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/settings/wikihub", get(get_settings).put(save_settings))
        .route("/settings/wikihub/test", post(test_settings))
        .route("/wikihub/status", get(public_status))
        .route("/wikihub/spaces", get(list_spaces))
        .route("/projects/{project_id}/wikihub", get(get_binding).put(save_binding))
        .route(
            "/projects/{project_id}/wikihub/pages",
            get(list_project_pages).post(create_project_page),
        )
        .route("/projects/{project_id}/wikihub/page", get(get_project_page))
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubSettings {
    pub enabled: bool,
    pub public_url: String,
    pub api_url: String,
    pub has_token: bool,
    pub can_write: bool,
    pub site_name: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubSettingsInput {
    pub enabled: bool,
    pub public_url: String,
    #[serde(default)]
    pub api_url: String,
    #[serde(default)]
    pub api_token: Option<String>,
    #[serde(default)]
    pub clear_token: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubStatus {
    pub enabled: bool,
    pub public_url: String,
    pub can_write: bool,
    pub site_name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubSpace {
    pub id: String,
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubTestResult {
    pub ok: bool,
    pub site_name: String,
    pub scope: String,
    pub can_write: bool,
    pub spaces: Vec<WikiHubSpace>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubPinnedPage {
    pub id: String,
    pub space_key: String,
    pub slug: String,
    pub title: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectWikiHubBinding {
    pub project_id: Uuid,
    pub configured: bool,
    pub public_url: String,
    pub can_write: bool,
    pub site_name: String,
    pub space_key: String,
    pub space_name: String,
    pub root_page_id: String,
    pub root_page_title: String,
    pub pinned_pages: Vec<WikiHubPinnedPage>,
    pub updated_by: String,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectWikiHubBindingInput {
    #[serde(default)]
    pub space_key: String,
    #[serde(default)]
    pub space_name: String,
    #[serde(default)]
    pub root_page_id: String,
    #[serde(default)]
    pub root_page_title: String,
    #[serde(default)]
    pub pinned_pages: Vec<WikiHubPinnedPage>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubPageSummary {
    pub id: String,
    pub space_key: String,
    pub parent_id: Option<String>,
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub updated_by_name: Option<String>,
    #[serde(default)]
    pub position: i32,
    #[serde(default)]
    pub excerpt: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubPageList {
    pub space_key: String,
    pub space_name: String,
    pub public_url: String,
    pub pages: Vec<WikiHubPageSummary>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct WikiHubPageDetail {
    pub id: String,
    pub space_key: String,
    pub space_name: String,
    pub parent_id: Option<String>,
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub content_html: String,
    #[serde(default)]
    pub content_text: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub updated_by_name: Option<String>,
    #[serde(default)]
    pub url_path: String,
    #[serde(default)]
    pub external_url: String,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CreateWikiHubPageInput {
    pub title: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub content_markdown: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CreatedWikiHubPage {
    pub id: String,
    pub space_key: String,
    pub slug: String,
    pub title: String,
    pub url_path: String,
    #[serde(default)]
    pub external_url: String,
}

#[derive(Deserialize)]
struct WikiHubMeResponse {
    scope: String,
    #[serde(default)]
    site_name: String,
    #[serde(default)]
    spaces: Vec<WikiHubSpace>,
}

#[derive(Deserialize)]
struct WikiHubSpacePagesResponse {
    space: WikiHubSpaceMeta,
    #[serde(default)]
    pages: Vec<WikiHubPageSummary>,
}

#[derive(Deserialize)]
struct WikiHubSpaceMeta {
    key: String,
    name: String,
}

struct StoredSettings {
    enabled: bool,
    public_url: String,
    api_url: String,
    api_token: String,
    can_write: bool,
    site_name: String,
    updated_at: DateTime<Utc>,
}

impl StoredSettings {
    fn effective_api_base(&self) -> &str {
        if self.api_url.trim().is_empty() { self.public_url.trim() } else { self.api_url.trim() }
    }
}

fn clean_base_url(field: &'static str, raw: &str, required: bool) -> ApiResult<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        if required {
            return Err(ApiError::invalid(field, "URL không được để trống."));
        }
        return Ok(String::new());
    }
    let parsed = crate::security::http_url(trimmed)
        .ok_or_else(|| ApiError::invalid(field, "URL phải bắt đầu bằng http:// hoặc https://."))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(ApiError::invalid(field, "URL không được chứa thông tin đăng nhập."));
    }
    Ok(trimmed.to_string())
}

async fn load_settings(state: &AppState) -> ApiResult<StoredSettings> {
    let row = sqlx::query_scalar("SELECT to_jsonb(w) FROM wikihub_settings w WHERE w.id = 1")
        .fetch_one(&state.db)
        .await?;
    let opened = state.cipher.open_record("wikihub_settings", row)?;
    Ok(StoredSettings {
        enabled: opened["enabled"].as_bool().unwrap_or(false),
        public_url: opened["public_url"].as_str().unwrap_or("").to_string(),
        api_url: opened["api_url"].as_str().unwrap_or("").to_string(),
        api_token: opened["api_token"].as_str().unwrap_or("").to_string(),
        can_write: opened["can_write"].as_bool().unwrap_or(false),
        site_name: opened["site_name"].as_str().unwrap_or("").to_string(),
        updated_at: serde_json::from_value(opened["updated_at"].clone())
            .map_err(ApiError::internal)?,
    })
}

async fn load_project_link(
    state: &AppState,
    project_id: Uuid,
) -> ApiResult<
    Option<(String, String, String, String, Vec<WikiHubPinnedPage>, String, DateTime<Utc>)>,
> {
    let row: Option<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(l) FROM project_wikihub_links l WHERE l.project_id = $1",
    )
    .bind(project_id)
    .fetch_optional(&state.db)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let opened = state.cipher.open_record("project_wikihub_links", row)?;
    let pinned_pages: Vec<WikiHubPinnedPage> =
        serde_json::from_value(opened["pinned_pages"].clone()).unwrap_or_default();
    let updated_at: DateTime<Utc> =
        serde_json::from_value(opened["updated_at"].clone()).map_err(ApiError::internal)?;
    Ok(Some((
        opened["space_key"].as_str().unwrap_or("").to_string(),
        opened["space_name"].as_str().unwrap_or("").to_string(),
        opened["root_page_id"].as_str().unwrap_or("").to_string(),
        opened["root_page_title"].as_str().unwrap_or("").to_string(),
        pinned_pages,
        opened["updated_by"].as_str().unwrap_or("").to_string(),
        updated_at,
    )))
}

#[allow(deprecated)]
pub(crate) fn tls_client_config() -> Arc<rustls::ClientConfig> {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    Arc::new(
        rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("valid TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth(),
    )
}

async fn wikihub_request<T: serde::de::DeserializeOwned>(
    base_url: &str,
    token: &str,
    method: Method,
    path_and_query: &str,
    body: Option<Value>,
) -> ApiResult<T> {
    let full = format!("{}{}", base_url.trim_end_matches('/'), path_and_query);
    let url =
        Url::parse(&full).map_err(|_| ApiError::invalid("api_url", "URL WikiHub không hợp lệ."))?;
    let https = match url.scheme() {
        "https" => true,
        "http" => false,
        _ => return Err(ApiError::invalid("api_url", "Chỉ hỗ trợ http:// hoặc https://.")),
    };
    let host = url
        .host_str()
        .ok_or_else(|| ApiError::invalid("api_url", "Thiếu tên máy chủ WikiHub."))?
        .to_string();
    let port = url.port_or_known_default().unwrap_or(if https { 443 } else { 80 });
    let host_header = if url.port().is_some() { format!("{host}:{port}") } else { host.clone() };
    let request_target = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_string(),
    };

    let payload_bytes = match body {
        Some(v) => Bytes::from(serde_json::to_vec(&v).map_err(ApiError::internal)?),
        None => Bytes::new(),
    };

    let mut req_builder = Request::builder()
        .method(method)
        .uri(&request_target)
        .header(header::HOST, &host_header)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::ACCEPT, "application/json")
        .header(header::USER_AGENT, "InfraPlot/1.0");
    if !payload_bytes.is_empty() {
        req_builder = req_builder.header(header::CONTENT_TYPE, "application/json");
    }
    let req = req_builder.body(Full::new(payload_bytes)).map_err(ApiError::internal)?;

    let (status, resp_bytes) = tokio::time::timeout(Duration::from_secs(12), async {
        let tcp = TcpStream::connect((host.as_str(), port)).await.map_err(|err| {
            ApiError::invalid("wikihub", format!("Không kết nối được tới WikiHub: {err}"))
        })?;
        let response = if https {
            let connector = TlsConnector::from(tls_client_config());
            let server_name = rustls::pki_types::ServerName::try_from(host.clone())
                .map_err(|_| ApiError::invalid("api_url", "Tên miền TLS WikiHub không hợp lệ."))?;
            let tls = connector.connect(server_name, tcp).await.map_err(|err| {
                ApiError::invalid("wikihub", format!("Lỗi TLS khi kết nối WikiHub: {err}"))
            })?;
            let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tls))
                .await
                .map_err(|err| ApiError::invalid("wikihub", format!("Lỗi HTTP WikiHub: {err}")))?;
            tokio::spawn(async move {
                let _ = conn.await;
            });
            sender.send_request(req).await.map_err(|err| {
                ApiError::invalid("wikihub", format!("Gửi yêu cầu tới WikiHub thất bại: {err}"))
            })?
        } else {
            let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tcp))
                .await
                .map_err(|err| ApiError::invalid("wikihub", format!("Lỗi HTTP WikiHub: {err}")))?;
            tokio::spawn(async move {
                let _ = conn.await;
            });
            sender.send_request(req).await.map_err(|err| {
                ApiError::invalid("wikihub", format!("Gửi yêu cầu tới WikiHub thất bại: {err}"))
            })?
        };
        let status = response.status();
        let body = response
            .into_body()
            .collect()
            .await
            .map_err(|err| {
                ApiError::invalid("wikihub", format!("Không đọc được phản hồi WikiHub: {err}"))
            })?
            .to_bytes();
        Ok::<_, ApiError>((status, body))
    })
    .await
    .map_err(|_| ApiError::invalid("wikihub", "Hết thời gian kết nối tới WikiHub (12 giây)."))??;

    if !status.is_success() {
        let detail = serde_json::from_slice::<Value>(&resp_bytes)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .or_else(|| v.get("message"))
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(ApiError::invalid("wikihub", format!("WikiHub trả về lỗi: {detail}")));
    }
    serde_json::from_slice(&resp_bytes).map_err(|err| {
        ApiError::invalid("wikihub", format!("Phản hồi WikiHub không hợp lệ: {err}"))
    })
}

async fn get_settings(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<WikiHubSettings>> {
    user.require_super_admin()?;
    let s = load_settings(&state).await?;
    Ok(Json(WikiHubSettings {
        enabled: s.enabled,
        public_url: s.public_url,
        api_url: s.api_url,
        has_token: !s.api_token.is_empty(),
        can_write: s.can_write,
        site_name: s.site_name,
        updated_at: s.updated_at,
    }))
}

async fn save_settings(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<WikiHubSettingsInput>,
) -> ApiResult<Json<WikiHubSettings>> {
    user.require_super_admin()?;
    let current = load_settings(&state).await?;
    let public_url = clean_base_url("public_url", &input.public_url, input.enabled)?;
    let api_url = clean_base_url("api_url", &input.api_url, false)?;
    let next_token = if input.clear_token {
        String::new()
    } else if let Some(tok) = input.api_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if tok.len() > 512 {
            return Err(ApiError::invalid("api_token", "API Token quá dài."));
        }
        tok.to_string()
    } else {
        current.api_token.clone()
    };
    if input.enabled && next_token.is_empty() {
        return Err(ApiError::invalid("api_token", "Cần nhập API Token khi bật tích hợp WikiHub."));
    }

    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE wikihub_settings
         SET enabled = $1, public_url = $2, api_url = $3, api_token = $4, updated_at = now()
         WHERE id = 1",
    )
    .bind(input.enabled)
    .bind(state.cipher.encrypt_text("wikihub_settings.public_url:1", &public_url)?)
    .bind(state.cipher.encrypt_text("wikihub_settings.api_url:1", &api_url)?)
    .bind(state.cipher.encrypt_text("wikihub_settings.api_token:1", &next_token)?)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "system",
        "wikihub",
        json!({ "enabled": input.enabled, "public_url": public_url, "token_updated": input.api_token.as_deref().is_some_and(|s| !s.trim().is_empty()) || input.clear_token }),
    )
    .await?;
    tx.commit().await?;
    get_settings(user, State(state)).await
}

#[derive(Deserialize)]
struct TestSettingsInput {
    #[serde(default)]
    public_url: Option<String>,
    #[serde(default)]
    api_url: Option<String>,
    #[serde(default)]
    api_token: Option<String>,
}

async fn test_settings(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<TestSettingsInput>,
) -> ApiResult<Json<WikiHubTestResult>> {
    user.require_super_admin()?;
    let current = load_settings(&state).await?;
    let public_url = match input.public_url.as_deref() {
        Some(v) => clean_base_url("public_url", v, false)?,
        None => current.public_url.clone(),
    };
    let api_url = match input.api_url.as_deref() {
        Some(v) => clean_base_url("api_url", v, false)?,
        None => current.api_url.clone(),
    };
    let token = input
        .api_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or(current.api_token);
    let base = if api_url.is_empty() { public_url.as_str() } else { api_url.as_str() };
    if base.is_empty() || token.is_empty() {
        return Err(ApiError::invalid(
            "wikihub",
            "Cần nhập URL và API Token của WikiHub để kiểm tra.",
        ));
    }
    let me: WikiHubMeResponse =
        wikihub_request(base, &token, Method::GET, "/api/v1/integration/me", None).await?;
    let can_write = me.scope == "write";
    let site_name =
        if me.site_name.trim().is_empty() { "WikiHub".to_string() } else { me.site_name };
    // Persist detected capability & site_name when testing saved settings.
    sqlx::query("UPDATE wikihub_settings SET can_write = $1, site_name = $2 WHERE id = 1")
        .bind(can_write)
        .bind(state.cipher.encrypt_text("wikihub_settings.site_name:1", &site_name)?)
        .execute(&state.db)
        .await?;
    Ok(Json(WikiHubTestResult {
        ok: true,
        site_name: site_name.clone(),
        scope: me.scope,
        can_write,
        message: format!(
            "Kết nối {site_name} thành công ({} space truy cập được).",
            me.spaces.len()
        ),
        spaces: me.spaces,
    }))
}

async fn public_status(
    _user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<WikiHubStatus>> {
    let s = load_settings(&state).await?;
    Ok(Json(WikiHubStatus {
        enabled: s.enabled && !s.effective_api_base().is_empty() && !s.api_token.is_empty(),
        public_url: s.public_url,
        can_write: s.can_write,
        site_name: if s.site_name.is_empty() { "WikiHub".into() } else { s.site_name },
    }))
}

async fn list_spaces(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<WikiHubSpace>>> {
    if !user.is_project_credential_admin() && !user.has_any_project_editor() {
        return Err(ApiError::Forbidden);
    }
    let s = load_settings(&state).await?;
    if !s.enabled || s.effective_api_base().is_empty() || s.api_token.is_empty() {
        return Ok(Json(Vec::new()));
    }
    let me: WikiHubMeResponse = wikihub_request(
        s.effective_api_base(),
        &s.api_token,
        Method::GET,
        "/api/v1/integration/me",
        None,
    )
    .await?;
    Ok(Json(me.spaces))
}

async fn get_binding(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<ProjectWikiHubBinding>> {
    let mut db = state.db.acquire().await?;
    projects::require_visible(&mut db, &user, project_id).await?;
    let s = load_settings(&state).await?;
    let configured = s.enabled && !s.effective_api_base().is_empty() && !s.api_token.is_empty();
    let link = load_project_link(&state, project_id).await?;
    let (
        space_key,
        space_name,
        root_page_id,
        root_page_title,
        pinned_pages,
        updated_by,
        updated_at,
    ) = match link {
        Some(l) => (l.0, l.1, l.2, l.3, l.4, l.5, Some(l.6)),
        None => (
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            Vec::new(),
            String::new(),
            None,
        ),
    };
    Ok(Json(ProjectWikiHubBinding {
        project_id,
        configured,
        public_url: s.public_url,
        can_write: s.can_write,
        site_name: if s.site_name.is_empty() { "WikiHub".into() } else { s.site_name },
        space_key,
        space_name,
        root_page_id,
        root_page_title,
        pinned_pages,
        updated_by,
        updated_at,
    }))
}

async fn save_binding(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(input): Body<ProjectWikiHubBindingInput>,
) -> ApiResult<Json<ProjectWikiHubBinding>> {
    let mut tx = state.db.begin().await?;
    projects::require_visible(&mut tx, &user, project_id).await?;
    if !user.can_edit_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    let space_key = text("space_key", &input.space_key, 0, 80)?;
    let space_name = text("space_name", &input.space_name, 0, 200)?;
    let root_page_id = text("root_page_id", &input.root_page_id, 0, 80)?;
    let root_page_title = text("root_page_title", &input.root_page_title, 0, 200)?;
    if input.pinned_pages.len() > 30 {
        return Err(ApiError::invalid("pinned_pages", "Tối đa 30 trang WikiHub được ghim."));
    }
    let mut pinned = Vec::with_capacity(input.pinned_pages.len());
    for page in input.pinned_pages {
        pinned.push(WikiHubPinnedPage {
            id: text("pinned_pages", &page.id, 1, 80)?,
            space_key: text("pinned_pages", &page.space_key, 1, 80)?,
            slug: text("pinned_pages", &page.slug, 1, 200)?,
            title: text("pinned_pages", &page.title, 1, 200)?,
        });
    }
    let actor_label = if user.name.trim().is_empty() { &user.email } else { &user.name };
    sqlx::query(
        "INSERT INTO project_wikihub_links
            (project_id, space_key, space_name, root_page_id, root_page_title, pinned_pages, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (project_id) DO UPDATE SET
            space_key = excluded.space_key,
            space_name = excluded.space_name,
            root_page_id = excluded.root_page_id,
            root_page_title = excluded.root_page_title,
            pinned_pages = excluded.pinned_pages,
            updated_by = excluded.updated_by,
            updated_at = now()",
    )
    .bind(project_id)
    .bind(state.cipher.encrypt_text(&format!("project_wikihub_links.space_key:{project_id}"), &space_key)?)
    .bind(state.cipher.encrypt_text(&format!("project_wikihub_links.space_name:{project_id}"), &space_name)?)
    .bind(state.cipher.encrypt_text(&format!("project_wikihub_links.root_page_id:{project_id}"), &root_page_id)?)
    .bind(state.cipher.encrypt_text(&format!("project_wikihub_links.root_page_title:{project_id}"), &root_page_title)?)
    .bind(state.cipher.encrypt_json(&format!("project_wikihub_links.pinned_pages:{project_id}"), &json!(pinned))?)
    .bind(state.cipher.encrypt_text(&format!("project_wikihub_links.updated_by:{project_id}"), actor_label)?)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "project",
        project_id,
        json!({ "wikihub_space_key": space_key, "wikihub_root_page_id": root_page_id, "pinned_count": pinned.len() }),
    )
    .await?;
    tx.commit().await?;
    get_binding(user, State(state), Path(project_id)).await
}

#[derive(Deserialize)]
struct ListPagesQuery {
    #[serde(default)]
    space_key: Option<String>,
    #[serde(default)]
    root_page_id: Option<String>,
    #[serde(default)]
    q: Option<String>,
}

fn url_encode_component(raw: &str) -> String {
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

async fn list_project_pages(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Query(query): Query<ListPagesQuery>,
) -> ApiResult<Json<WikiHubPageList>> {
    let mut db = state.db.acquire().await?;
    projects::require_visible(&mut db, &user, project_id).await?;
    let s = load_settings(&state).await?;
    if !s.enabled || s.effective_api_base().is_empty() || s.api_token.is_empty() {
        return Err(ApiError::invalid("wikihub", "Tích hợp WikiHub chưa được bật."));
    }
    let link = load_project_link(&state, project_id).await?;
    let can_pick_any_space = user.can_edit_project_secrets(project_id);

    let (space_key, root_page_id) =
        match query.space_key.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            Some(requested) if can_pick_any_space => (
                requested.to_string(),
                query.root_page_id.as_deref().map(str::trim).unwrap_or("").to_string(),
            ),
            _ => match link {
                Some(l) if !l.0.is_empty() => (l.0, l.2),
                _ => {
                    return Ok(Json(WikiHubPageList {
                        space_key: String::new(),
                        space_name: String::new(),
                        public_url: s.public_url,
                        pages: Vec::new(),
                    }));
                }
            },
        };

    let mut path = format!("/api/v1/integration/spaces/{}/pages", url_encode_component(&space_key));
    let mut params = Vec::new();
    if !root_page_id.is_empty() {
        params.push(format!("root_page_id={}", url_encode_component(&root_page_id)));
    }
    if let Some(q) = query.q.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        params.push(format!("q={}", url_encode_component(q)));
    }
    if !params.is_empty() {
        path.push('?');
        path.push_str(&params.join("&"));
    }

    let resp: WikiHubSpacePagesResponse =
        wikihub_request(s.effective_api_base(), &s.api_token, Method::GET, &path, None).await?;
    Ok(Json(WikiHubPageList {
        space_key: resp.space.key,
        space_name: resp.space.name,
        public_url: s.public_url,
        pages: resp.pages,
    }))
}

#[derive(Deserialize)]
struct PagePreviewQuery {
    page_id: String,
}

async fn get_project_page(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Query(PagePreviewQuery { page_id }): Query<PagePreviewQuery>,
) -> ApiResult<Json<WikiHubPageDetail>> {
    let mut db = state.db.acquire().await?;
    projects::require_visible(&mut db, &user, project_id).await?;
    let s = load_settings(&state).await?;
    if !s.enabled || s.effective_api_base().is_empty() || s.api_token.is_empty() {
        return Err(ApiError::invalid("wikihub", "Tích hợp WikiHub chưa được bật."));
    }
    let page_id = text("page_id", &page_id, 1, 80)?;
    let link = load_project_link(&state, project_id).await?.ok_or(ApiError::Forbidden)?;

    // Verify requested page is within this project's bound Space/subtree or pinned list.
    let is_pinned = link.4.iter().any(|p| p.id == page_id);
    if !is_pinned {
        if link.0.is_empty() {
            return Err(ApiError::Forbidden);
        }
        let mut check_path =
            format!("/api/v1/integration/spaces/{}/pages", url_encode_component(&link.0));
        if !link.2.is_empty() {
            check_path.push_str(&format!("?root_page_id={}", url_encode_component(&link.2)));
        }
        let allowed_list: WikiHubSpacePagesResponse =
            wikihub_request(s.effective_api_base(), &s.api_token, Method::GET, &check_path, None)
                .await?;
        if !allowed_list.pages.iter().any(|p| p.id == page_id) {
            return Err(ApiError::Forbidden);
        }
    }

    let path = format!("/api/v1/integration/pages/{}", url_encode_component(&page_id));
    let mut detail: WikiHubPageDetail =
        wikihub_request(s.effective_api_base(), &s.api_token, Method::GET, &path, None).await?;
    detail.external_url = format!("{}{}", s.public_url.trim_end_matches('/'), detail.url_path);
    Ok(Json(detail))
}

async fn create_project_page(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(input): Body<CreateWikiHubPageInput>,
) -> ApiResult<(StatusCode, Json<CreatedWikiHubPage>)> {
    let mut db = state.db.acquire().await?;
    projects::require_visible(&mut db, &user, project_id).await?;
    if !user.can_edit_project_secrets(project_id) {
        return Err(ApiError::Forbidden);
    }
    let s = load_settings(&state).await?;
    if !s.enabled || s.effective_api_base().is_empty() || s.api_token.is_empty() {
        return Err(ApiError::invalid("wikihub", "Tích hợp WikiHub chưa được bật."));
    }
    if !s.can_write {
        return Err(ApiError::Forbidden);
    }
    let link = load_project_link(&state, project_id)
        .await?
        .filter(|l| !l.0.is_empty())
        .ok_or_else(|| ApiError::invalid("space_key", "Dự án chưa gắn WikiHub Space."))?;
    let title = text("title", &input.title, 1, 200)?;
    let parent_id = input
        .parent_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .or_else(|| (!link.2.is_empty()).then_some(link.2.clone()));

    let path = format!("/api/v1/integration/spaces/{}/pages", url_encode_component(&link.0));
    let mut created: CreatedWikiHubPage = wikihub_request(
        s.effective_api_base(),
        &s.api_token,
        Method::POST,
        &path,
        Some(json!({
            "title": title,
            "parent_id": parent_id,
            "content_markdown": input.content_markdown,
        })),
    )
    .await?;
    created.external_url = format!("{}{}", s.public_url.trim_end_matches('/'), created.url_path);
    Ok((StatusCode::CREATED, Json(created)))
}
