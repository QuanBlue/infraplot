//! Time-based one-time codes (RFC 6238) and single-use recovery codes.

use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha1::Sha1;
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{PendingUser, Throttle, VerifiedUser, confirm_password},
    crypto::Cipher,
    error::{ApiError, ApiResult, Body},
    security::{one_time_password, random_bytes},
};

const STEP_SECONDS: i64 = 30;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/2fa/verify", post(verify))
        .route("/auth/2fa/setup", post(setup))
        .route("/auth/2fa/enable", post(enable))
        .route("/auth/2fa/disable", post(disable))
}

/// The six-digit code for one 30-second step.
pub fn code_at(secret: &[u8], step: i64) -> String {
    let mut mac = Hmac::<Sha1>::new_from_slice(secret).expect("HMAC accepts any key length");
    mac.update(&step.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = (digest[19] & 0xf) as usize;
    let number = u32::from_be_bytes(digest[offset..offset + 4].try_into().expect("four bytes"));
    format!("{:06}", (number & 0x7fff_ffff) % 1_000_000)
}

/// Accepts one step of clock drift either way and returns the step that matched.
fn matching_step(secret: &[u8], code: &str) -> Option<i64> {
    let now = Utc::now().timestamp() / STEP_SECONDS;
    (now - 1..=now + 1).find(|step| code_at(secret, *step) == code)
}

pub fn context(user: Uuid) -> String {
    format!("totp:{user}")
}

fn normalise(code: &str) -> String {
    code.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase()
}

#[derive(Deserialize)]
struct Code {
    code: String,
    #[serde(default)]
    email: bool,
}

fn wrong_code() -> ApiError {
    ApiError::invalid("code", "Mã không đúng hoặc đã được dùng.")
}

/// Accepts a code from the authenticator app once. Recovery codes are only for signing in.
pub async fn use_app_code(
    db: &mut PgConnection,
    cipher: &Cipher,
    user: Uuid,
    code: &str,
) -> ApiResult<()> {
    let sealed: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT totp_secret FROM users WHERE id = $1 FOR UPDATE")
            .bind(user)
            .fetch_one(&mut *db)
            .await?;
    let sealed = sealed.ok_or(ApiError::TwoFactorSetupRequired)?;
    let secret = cipher.decrypt(&context(user), &sealed)?;
    let step = matching_step(&secret, &normalise(code)).ok_or_else(wrong_code)?;
    let updated =
        sqlx::query("UPDATE users SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2")
            .bind(user)
            .bind(step)
            .execute(db)
            .await?;
    if updated.rows_affected() == 1 { Ok(()) } else { Err(wrong_code()) }
}

/// Second step of signing in. Accepts an app code, a recovery code, or a requested email OTP.
async fn verify(
    State(state): State<AppState>,
    session: PendingUser,
    Body(input): Body<Code>,
) -> ApiResult<StatusCode> {
    if session.verified {
        return Ok(StatusCode::NO_CONTENT);
    }
    let user = &session.user;
    // Counted per account, not per address: the attacker already has the password.
    let throttle =
        Throttle::start(&state.cipher, &state.db, &format!("2fa:{}", user.id), "any").await?;
    let code = normalise(&input.code);

    let mut tx = state.db.begin().await?;
    let secret: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT totp_secret FROM users WHERE id = $1 FOR UPDATE")
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
    let secret = secret.ok_or(ApiError::Unauthenticated)?;
    let secret = state.cipher.decrypt(&context(user.id), &secret)?;

    let (accepted, method) = if input.email {
        (crate::mail::consume(&state, &mut tx, &session, &code).await?, "email")
    } else {
        match matching_step(&secret, &code) {
            // Each code works once, even inside its 30 seconds.
            Some(step) => {
                let updated = sqlx::query(
                    "UPDATE users SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2",
                )
                .bind(user.id)
                .bind(step)
                .execute(&mut *tx)
                .await?;
                (updated.rows_affected() == 1, "app")
            }
            None => {
                let deleted =
                    sqlx::query("DELETE FROM recovery_codes WHERE user_id = $1 AND code_hash = $2")
                        .bind(user.id)
                        .bind(Sha256::digest(code.as_bytes()).to_vec())
                        .execute(&mut *tx)
                        .await?;
                (deleted.rows_affected() == 1, "recovery_code")
            }
        }
    };
    if !accepted {
        tx.commit().await?;
        return Err(wrong_code());
    }
    sqlx::query("DELETE FROM email_challenges WHERE token_hash=$1")
        .bind(&session.token_hash)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE sessions SET verified = true WHERE token_hash = $1 AND NOT verified RETURNING user_id")
        .bind(&session.token_hash)
        .fetch_one(&mut *tx)
        .await?;
    throttle.clear(&mut tx).await?;
    let detail = json!({ "method": method });
    audit::record(&state.cipher, &mut tx, Some(user), "verify_two_factor", "user", user.id, detail)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Password {
    current_password: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct TwoFactorSetup {
    /// For typing by hand when the QR code cannot be scanned.
    secret: String,
    qr_svg: String,
}

async fn setup(
    State(state): State<AppState>,
    VerifiedUser(session): VerifiedUser,
    Body(input): Body<Password>,
) -> ApiResult<Json<TwoFactorSetup>> {
    let user = &session.user;
    if user.two_factor {
        return Err(ApiError::invalid("code", "Xác thực hai lớp đã được bật."));
    }
    confirm_password(&state, user, input.current_password).await?;

    let raw = random_bytes::<20>();
    sqlx::query("UPDATE users SET totp_pending = $2 WHERE id = $1 AND totp_secret IS NULL")
        .bind(user.id)
        .bind(state.cipher.encrypt(&context(user.id), &raw)?)
        .execute(&state.db)
        .await?;
    let secret = data_encoding::BASE32_NOPAD.encode(&raw);
    // The address needs no escaping except '%', '?', '#' and '&'.
    let account: String = user
        .email
        .bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-' | b'_' | b'@' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    let uri = format!("otpauth://totp/InfraPlot:{account}?secret={secret}&issuer=InfraPlot");
    let qr_svg = qrcode::QrCode::new(uri)
        .map_err(|error| ApiError::internal(error.to_string()))?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(200, 200)
        .build();
    Ok(Json(TwoFactorSetup { secret, qr_svg }))
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct RecoveryCodes {
    /// Shown once; only hashes are stored.
    codes: Vec<String>,
}

async fn enable(
    State(state): State<AppState>,
    VerifiedUser(session): VerifiedUser,
    Body(input): Body<Code>,
) -> ApiResult<Json<RecoveryCodes>> {
    let user = &session.user;
    let mut tx = state.db.begin().await?;
    let pending: Option<Vec<u8>> = sqlx::query_scalar(
        "SELECT totp_pending FROM users WHERE id = $1 AND totp_secret IS NULL FOR UPDATE",
    )
    .bind(user.id)
    .fetch_optional(&mut *tx)
    .await?
    .flatten();
    let sealed = pending.ok_or(ApiError::Stale)?;
    let secret = state.cipher.decrypt(&context(user.id), &sealed)?;
    let step = matching_step(&secret, &normalise(&input.code)).ok_or_else(wrong_code)?;

    sqlx::query(
        "UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last_step = $2
         WHERE id = $1",
    )
    .bind(user.id)
    .bind(step)
    .execute(&mut *tx)
    .await?;
    let codes: Vec<String> = (0..10).map(|_| one_time_password()).collect();
    let hashes: Vec<Vec<u8>> =
        codes.iter().map(|code| Sha256::digest(code.as_bytes()).to_vec()).collect();
    sqlx::query("DELETE FROM recovery_codes WHERE user_id = $1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO recovery_codes (user_id, code_hash) SELECT $1, unnest($2)")
        .bind(user.id)
        .bind(hashes)
        .execute(&mut *tx)
        .await?;
    // Other devices signed in without a second factor, so they must start again.
    sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2")
        .bind(user.id)
        .bind(&session.token_hash)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(user),
        "enable_two_factor",
        "user",
        user.id,
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(RecoveryCodes { codes }))
}

async fn disable(
    State(state): State<AppState>,
    VerifiedUser(session): VerifiedUser,
    Body(input): Body<Password>,
) -> ApiResult<StatusCode> {
    let user = &session.user;
    confirm_password(&state, user, input.current_password).await?;
    let mut tx = state.db.begin().await?;
    remove(&mut tx, user.id).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(user),
        "disable_two_factor",
        "user",
        user.id,
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn remove(db: &mut PgConnection, user: Uuid) -> ApiResult<()> {
    sqlx::query("UPDATE users SET totp_secret = NULL, totp_pending = NULL WHERE id = $1")
        .bind(user)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM recovery_codes WHERE user_id = $1").bind(user).execute(db).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_rfc_6238_vectors() {
        let secret = b"12345678901234567890";
        for (time, code) in [(59, "287082"), (1111111109, "081804"), (20000000000, "353130")] {
            assert_eq!(code_at(secret, time / STEP_SECONDS), code);
        }
    }
}
