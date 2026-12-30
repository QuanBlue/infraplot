#[cfg(test)]
#[path = "../tests/common/mod.rs"]
mod common;

pub mod alerts;
pub mod assets;
pub mod attachments;
pub mod audit;
pub mod auth;
pub mod backup;
pub mod cloud_network;
pub mod cloud_services;
pub mod completeness;
pub mod crud;
pub mod crypto;
pub mod crypto_migrate;
mod crypto_rows;
pub mod demo;
pub mod directory;
pub mod docs;
pub mod domains;
pub mod error;
pub mod firewall;
pub mod groups;
pub mod import;
pub mod ipam;
pub mod mail;
pub mod maps;
pub mod monitor;
pub mod profiles;
pub mod projects;
pub mod reports;
pub mod rule_review;
pub mod search;
pub mod secrets;
pub mod security;
pub mod servers;
pub mod tokens;
pub mod two_factor;
pub mod users;
pub mod vuln_parsers;
pub mod vulnerabilities;
pub mod web;
pub mod wikihub;

use axum::{Json, Router, extract::State, middleware, routing::get};
use crypto::Cipher;
use error::{ApiError, ApiResult};
use sqlx::PgPool;
use tower_http::{compression::CompressionLayer, limit::RequestBodyLimitLayer, trace::TraceLayer};

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

#[derive(Clone, Copy, Debug, PartialEq, Eq, clap::ValueEnum)]
pub enum TwoFactorPolicy {
    Optional,
    /// Required for administrators and IT.
    Staff,
    Everyone,
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    /// Send the session cookie over HTTPS only. Off only for local development.
    pub secure_cookies: bool,
    /// Read the client address from X-Forwarded-For. Only safe behind our own proxy.
    pub trust_proxy: bool,
    /// Who must turn on two-factor authentication.
    pub require_two_factor: TwoFactorPolicy,
    pub cipher: Cipher,
    /// Missing when backups are not set up.
    pub backup: Option<backup::Config>,
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .merge(auth::routes())
        .merge(two_factor::routes())
        .merge(users::routes())
        .merge(profiles::routes())
        .merge(projects::routes())
        .merge(audit::routes())
        .merge(groups::routes())
        .merge(tokens::routes())
        .merge(directory::routes())
        .merge(ipam::routes())
        .merge(servers::routes())
        .merge(import::routes())
        .merge(completeness::routes())
        .merge(maps::routes())
        .merge(assets::routes())
        .merge(reports::routes())
        .merge(vulnerabilities::routes())
        .merge(secrets::routes())
        .merge(domains::routes())
        .merge(docs::routes())
        .merge(wikihub::routes())
        .merge(firewall::routes())
        .merge(rule_review::routes())
        .merge(cloud_network::routes())
        .merge(cloud_services::routes())
        .merge(alerts::routes())
        .merge(mail::routes())
        .merge(search::routes())
        .merge(backup::routes())
        .fallback(|| async { ApiError::NotFound })
        .method_not_allowed_fallback(|| async { ApiError::MethodNotAllowed })
        .layer(RequestBodyLimitLayer::new(2 * 1024 * 1024))
        // Files have their own, larger limit.
        .merge(attachments::routes())
        .merge(vulnerabilities::import_upload_routes())
        .merge(domains::file_upload_routes())
        .merge(docs::file_upload_routes())
        .merge(auth::avatar_upload_routes())
        .merge(directory::avatar_upload_routes())
        .layer(middleware::from_fn(security::same_origin_only));

    Router::new()
        .nest("/api/v1", api)
        .fallback(web::serve)
        .layer(middleware::from_fn_with_state(state.clone(), security::response_headers))
        .layer(CompressionLayer::new())
        // Search terms and other query parameters must stay out of request spans.
        .layer(TraceLayer::new_for_http().make_span_with(|request: &axum::extract::Request| {
            tracing::debug_span!("request", method = %request.method(), path = request.uri().path())
        }))
        .with_state(state)
}

async fn health(State(state): State<AppState>) -> ApiResult<Json<serde_json::Value>> {
    sqlx::query("SELECT 1").execute(&state.db).await?;
    Ok(Json(serde_json::json!({ "status": "ok" })))
}

// Allow module tests to use the same HTTP client as the integration suite.
#[cfg(test)]
extern crate self as infraplot;
