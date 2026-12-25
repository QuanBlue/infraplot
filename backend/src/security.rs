//! Cross-cutting HTTP protection and password handling.

use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use axum::{
    extract::{Request, State},
    http::{HeaderValue, Method, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::sync::LazyLock;
use tokio::sync::Semaphore;

use crate::{
    AppState,
    error::{ApiError, ApiResult},
};

/// Rejects state-changing requests that a browser sent on behalf of another site (CSRF).
pub async fn same_origin_only(request: Request, next: Next) -> Response {
    if !matches!(*request.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        let get = |name| request.headers().get(name).and_then(|v: &HeaderValue| v.to_str().ok());
        let allowed = match (get("sec-fetch-site"), get("origin")) {
            (Some(site), _) => matches!(site, "same-origin" | "none"),
            (None, Some(origin)) => {
                origin.split_once("://").map(|(_, host)| host) == get(header::HOST.as_str())
            }
            // Neither header: not a browser, so there is no cookie to abuse.
            (None, None) => true,
        };
        if !allowed {
            return ApiError::Forbidden.into_response();
        }
    }
    let mut response = next.run(request).await;
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub async fn response_headers(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    for (name, value) in [
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
             object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "same-origin"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    if state.secure_cookies {
        headers.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    response
}

/// Each hash uses about 19 MB, so cap how many run at once.
static HASHING: Semaphore = Semaphore::const_new(4);

/// Verified when the account does not exist, so response time reveals nothing.
static DUMMY_HASH: LazyLock<String> =
    LazyLock::new(|| hash_blocking("no account has this password").expect("hash"));

fn hash_blocking(password: &str) -> Result<String, argon2::password_hash::Error> {
    let salt = SaltString::encode_b64(&random_bytes::<16>())?;
    Ok(Argon2::default().hash_password(password.as_bytes(), &salt)?.to_string())
}

async fn run_hashing<T: Send + 'static>(job: impl FnOnce() -> T + Send + 'static) -> ApiResult<T> {
    let _permit = HASHING.acquire().await.map_err(ApiError::internal)?;
    tokio::task::spawn_blocking(job).await.map_err(ApiError::internal)
}

pub async fn hash_password(password: String) -> ApiResult<String> {
    run_hashing(move || hash_blocking(&password))
        .await?
        .map_err(|error| ApiError::internal(error.to_string()))
}

/// Always does the full amount of work, even when `hash` is `None`.
pub async fn verify_password(password: String, hash: Option<String>) -> ApiResult<bool> {
    run_hashing(move || {
        let exists = hash.is_some();
        let hash = hash.unwrap_or_else(|| DUMMY_HASH.clone());
        let matches = PasswordHash::new(&hash).is_ok_and(|parsed| {
            Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok()
        });
        exists && matches
    })
    .await
}

/// Same rules as NetBox (12 characters with upper case, lower case and a digit), and
/// the password must not contain the account name.
pub fn check_new_password(password: &str, email: &str) -> ApiResult<()> {
    let reject = |message| Err(ApiError::invalid("new_password", message));
    match password.chars().count() {
        0..12 => return reject("Mật khẩu cần ít nhất 12 ký tự."),
        12..=128 => {}
        _ => return reject("Mật khẩu tối đa 128 ký tự."),
    }
    let has = |test: fn(char) -> bool| password.chars().any(test);
    if !(has(char::is_uppercase) && has(char::is_lowercase) && has(|c| c.is_ascii_digit())) {
        return reject("Mật khẩu cần có chữ hoa, chữ thường và chữ số.");
    }
    let account = email.split('@').next().unwrap_or_default();
    if account.len() >= 4 && password.to_lowercase().contains(account) {
        return reject("Mật khẩu không được chứa tên email.");
    }
    Ok(())
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("operating system randomness");
    bytes
}

/// 80 random bits, without characters that are easy to confuse when read aloud.
pub fn one_time_password() -> String {
    const ALPHABET: &[u8; 32] = b"abcdefghijkmnpqrstuvwxyz23456789";
    random_bytes::<16>()
        .chunks(4)
        .map(|chunk| chunk.iter().map(|b| ALPHABET[(b % 32) as usize] as char).collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_rules() {
        let check = |password| check_new_password(password, "minh.tran@example.com");
        assert!(check("Du-dai-va-manh-2026").is_ok());
        assert!(check("Ngan1").is_err());
        assert!(check("khong-co-chu-hoa-1").is_err());
        assert!(check("Khong-co-chu-so-nao").is_err());
        assert!(check("Minh.Tran-2026-abc").is_err());
    }

    #[test]
    fn one_time_passwords_are_unique() {
        let (a, b) = (one_time_password(), one_time_password());
        assert_ne!(a, b);
        assert_eq!(a.len(), 19);
    }

    #[tokio::test]
    async fn password_round_trip() {
        let hash = hash_password("mật khẩu đúng".into()).await.unwrap();
        assert!(verify_password("mật khẩu đúng".into(), Some(hash.clone())).await.unwrap());
        assert!(!verify_password("sai".into(), Some(hash)).await.unwrap());
        assert!(!verify_password("no account has this password".into(), None).await.unwrap());
    }
}
