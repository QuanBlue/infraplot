use std::{convert::Infallible, net::SocketAddr, time::Duration};

use axum::{
    Json, Router,
    extract::{ConnectInfo, FromRequestParts, Path, State},
    http::{HeaderMap, StatusCode, header, request::Parts},
    response::{AppendHeaders, IntoResponse, IntoResponseParts},
    routing::{delete, get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, TwoFactorPolicy, audit,
    error::{ApiError, ApiResult, Body},
    security::{check_new_password, hash_password, random_bytes, verify_password},
    tokens, two_factor,
};

const MAX_FAILURES_PER_ACCOUNT: i64 = 5;
const MAX_FAILURES_PER_IP: i64 = 50;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/me", get(me))
        .route("/auth/password", post(change_password))
        .route("/auth/sessions", get(sessions))
        .route("/auth/sessions/{id}", delete(end_session))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum Role {
    Admin,
    It,
    Project,
    Hr,
    Employee,
}

/// What someone may do. Roles grant a fixed set; permission groups add to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub enum Permission {
    /// See every project with its servers and maps, not only one's own projects.
    #[serde(rename = "projects.view")]
    ProjectsView,
    #[serde(rename = "projects.edit")]
    ProjectsEdit,
    /// Edit servers of the projects the user can see.
    #[serde(rename = "servers.edit")]
    ServersEdit,
    #[serde(rename = "maps.edit")]
    MapsEdit,
    #[serde(rename = "networks.view")]
    NetworksView,
    #[serde(rename = "networks.edit")]
    NetworksEdit,
    #[serde(rename = "assets.view")]
    AssetsView,
    #[serde(rename = "assets.edit")]
    AssetsEdit,
    #[serde(rename = "reports.edit")]
    ReportsEdit,
    /// Reveal server credentials.
    #[serde(rename = "secrets.view")]
    SecretsView,
    #[serde(rename = "secrets.edit")]
    SecretsEdit,
}

impl Permission {
    pub const ALL: [(Self, &str); 11] = [
        (Self::ProjectsView, "projects.view"),
        (Self::ProjectsEdit, "projects.edit"),
        (Self::ServersEdit, "servers.edit"),
        (Self::MapsEdit, "maps.edit"),
        (Self::NetworksView, "networks.view"),
        (Self::NetworksEdit, "networks.edit"),
        (Self::AssetsView, "assets.view"),
        (Self::AssetsEdit, "assets.edit"),
        (Self::ReportsEdit, "reports.edit"),
        (Self::SecretsView, "secrets.view"),
        (Self::SecretsEdit, "secrets.edit"),
    ];

    pub fn name(self) -> &'static str {
        Self::ALL.iter().find(|(p, _)| *p == self).expect("every permission is listed").1
    }

    /// Editing something always includes seeing it.
    fn included_in(self) -> &'static [Self] {
        match self {
            Self::NetworksView => &[Self::NetworksEdit],
            Self::AssetsView => &[Self::AssetsEdit],
            Self::ProjectsView => &[Self::ProjectsEdit],
            _ => &[],
        }
    }
}

/// The signed-in user. Handlers that take this reject sessions with an unfinished
/// [`NextStep`]; only the sign-in routes accept [`PendingUser`] or [`VerifiedUser`].
#[derive(Clone, Debug, Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub name: String,
    pub role: Role,
    pub must_change_password: bool,
    /// Whether two-factor authentication is on.
    pub two_factor: bool,
    /// Permissions from groups, on top of the role.
    #[serde(skip)]
    pub granted: Vec<String>,
}

impl User {
    pub fn can(&self, permission: Permission) -> bool {
        let from_role = match self.role {
            Role::Admin => true,
            // Seeing credentials is always granted to a person, never to all of IT.
            Role::It => !matches!(permission, Permission::SecretsView | Permission::SecretsEdit),
            Role::Hr => matches!(
                permission,
                Permission::AssetsView | Permission::AssetsEdit | Permission::ReportsEdit
            ),
            Role::Project | Role::Employee => false,
        };
        from_role
            || self.granted.iter().any(|name| name == permission.name())
            || permission.included_in().iter().any(|wider| self.can(*wider))
    }

    pub fn require(&self, permission: Permission) -> ApiResult<()> {
        self.require_any(&[permission])
    }

    pub fn require_any(&self, permissions: &[Permission]) -> ApiResult<()> {
        if permissions.iter().any(|p| self.can(*p)) { Ok(()) } else { Err(ApiError::Forbidden) }
    }

    pub fn sees_all_projects(&self) -> bool {
        self.can(Permission::ProjectsView)
    }

    pub fn require_admin(&self) -> ApiResult<()> {
        if self.role == Role::Admin { Ok(()) } else { Err(ApiError::Forbidden) }
    }

    /// Accounts that can change or reveal more than their own things.
    fn is_staff(&self) -> bool {
        matches!(self.role, Role::Admin | Role::It) || !self.granted.is_empty()
    }
}

/// What the user still has to do before the rest of the API opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum NextStep {
    EnterCode,
    ChangePassword,
    SetupTwoFactor,
}

/// A session whose password was correct, but nothing more is guaranteed.
pub struct PendingUser {
    pub user: User,
    pub token_hash: Vec<u8>,
    pub verified: bool,
}

impl PendingUser {
    fn into_me(self, state: &AppState) -> Me {
        let permissions =
            Permission::ALL.iter().map(|(p, _)| *p).filter(|p| self.user.can(*p)).collect();
        Me { next_step: self.next_step(state.require_two_factor), user: self.user, permissions }
    }

    fn next_step(&self, policy: TwoFactorPolicy) -> Option<NextStep> {
        let required = match policy {
            TwoFactorPolicy::Optional => false,
            TwoFactorPolicy::Staff => self.user.is_staff(),
            TwoFactorPolicy::Everyone => true,
        };
        if !self.verified {
            Some(NextStep::EnterCode)
        } else if self.user.must_change_password {
            Some(NextStep::ChangePassword)
        } else if required && !self.user.two_factor {
            Some(NextStep::SetupTwoFactor)
        } else {
            None
        }
    }
}

/// A session that passed the second factor, or belongs to an account without one.
pub struct VerifiedUser(pub PendingUser);

impl FromRequestParts<AppState> for PendingUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        let token = session_token(&parts.headers, state).ok_or(ApiError::Unauthenticated)?;
        let token_hash = Sha256::digest(token.as_bytes()).to_vec();
        #[derive(sqlx::FromRow)]
        struct Row {
            #[sqlx(flatten)]
            user: User,
            verified: bool,
        }
        let Row { user, verified } = sqlx::query_as(
            "SELECT u.id, u.email, u.name, u.role, u.must_change_password,
                    u.totp_secret IS NOT NULL AS two_factor, s.verified,
                    ARRAY(SELECT DISTINCT unnest(g.permissions) FROM permission_groups g
                          JOIN permission_group_members m ON m.group_id = g.id
                          WHERE m.user_id = u.id) AS granted
             FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token_hash = $1 AND u.active
               AND s.expires_at > now() AND s.last_seen_at > now() - interval '8 hours'",
        )
        .bind(&token_hash)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::Unauthenticated)?;

        // Writing at most once every five minutes keeps reads cheap.
        sqlx::query(
            "UPDATE sessions SET last_seen_at = now()
             WHERE token_hash = $1 AND last_seen_at < now() - interval '5 minutes'",
        )
        .bind(&token_hash)
        .execute(&state.db)
        .await?;
        Ok(Self { user, token_hash, verified })
    }
}

impl FromRequestParts<AppState> for User {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        let bearer = tokens::bearer(&parts.headers).map(str::to_owned);
        let session = match bearer {
            Some(token) => {
                let ClientIp(ip) = match ClientIp::from_request_parts(parts, state).await {
                    Ok(ip) => ip,
                    Err(never) => match never {},
                };
                tokens::authenticate(state, &token, &parts.method, &ip).await?
            }
            None => PendingUser::from_request_parts(parts, state).await?,
        };
        match session.next_step(state.require_two_factor) {
            None => Ok(session.user),
            Some(NextStep::EnterCode) => Err(ApiError::TwoFactorRequired),
            Some(NextStep::ChangePassword) => Err(ApiError::PasswordChangeRequired),
            Some(NextStep::SetupTwoFactor) => Err(ApiError::TwoFactorSetupRequired),
        }
    }
}

impl FromRequestParts<AppState> for VerifiedUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> ApiResult<Self> {
        let session = PendingUser::from_request_parts(parts, state).await?;
        if session.verified { Ok(Self(session)) } else { Err(ApiError::TwoFactorRequired) }
    }
}

pub struct ClientIp(pub String);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Infallible> {
        // Our proxy appends the real address last; earlier entries can be forged.
        let forwarded = parts
            .headers
            .get_all("x-forwarded-for")
            .iter()
            .next_back()
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit(',').next())
            .map(|value| value.trim().to_owned());
        let direct = || {
            let info = parts.extensions.get::<ConnectInfo<SocketAddr>>();
            info.map_or("unknown".into(), |info| info.0.ip().to_string())
        };
        Ok(Self(forwarded.filter(|_| state.trust_proxy).unwrap_or_else(direct)))
    }
}

/// `__Host-` makes browsers refuse the cookie unless it is secure and bound to this host.
fn cookie_name(state: &AppState) -> &'static str {
    if state.secure_cookies { "__Host-infraplot" } else { "infraplot" }
}

fn session_token<'a>(headers: &'a HeaderMap, state: &AppState) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, _)| *name == cookie_name(state))
        .map(|(_, value)| value)
}

fn set_cookie(state: &AppState, value: &str, max_age: u32) -> impl IntoResponseParts + use<> {
    let secure = if state.secure_cookies { "; Secure" } else { "" };
    let name = cookie_name(state);
    AppendHeaders([(
        header::SET_COOKIE,
        format!("{name}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}"),
    )])
}

/// Limits guessing. The attempt is stored before the secret is checked, so guesses
/// sent in parallel all count.
pub struct Throttle {
    account: String,
    ip: String,
}

impl Throttle {
    pub async fn start(db: &PgPool, account: &str, ip: &str) -> ApiResult<Self> {
        let attempt = Uuid::now_v7();
        sqlx::query("INSERT INTO login_attempts (id, account, ip) VALUES ($1, $2, $3)")
            .bind(attempt)
            .bind(account)
            .bind(ip)
            .execute(db)
            .await?;
        let (by_account, by_ip): (i64, i64) = sqlx::query_as(
            "SELECT count(*) FILTER (WHERE account = $1), count(*) FROM login_attempts
             WHERE ip = $2 AND at > now() - interval '15 minutes'",
        )
        .bind(account)
        .bind(ip)
        .fetch_one(db)
        .await?;
        // Two-factor attempts share one pseudo-address, so only the account limit applies.
        let ip_blocked = ip != "any" && by_ip > MAX_FAILURES_PER_IP;
        if by_account > MAX_FAILURES_PER_ACCOUNT || ip_blocked {
            // A blocked attempt was never checked, so it must not extend the block.
            sqlx::query("DELETE FROM login_attempts WHERE id = $1")
                .bind(attempt)
                .execute(db)
                .await?;
            return Err(ApiError::TooManyAttempts);
        }
        Ok(Self { account: account.into(), ip: ip.into() })
    }

    /// Forgets earlier failures after a success.
    pub async fn clear(self, db: &mut PgConnection) -> ApiResult<()> {
        sqlx::query("DELETE FROM login_attempts WHERE account = $1 AND ip = $2")
            .bind(self.account)
            .bind(self.ip)
            .execute(db)
            .await?;
        Ok(())
    }
}

/// Limits and checks a fresh second-factor code before something sensitive is shown.
pub async fn confirm_code(state: &AppState, user: &User, code: &str) -> ApiResult<()> {
    let throttle = Throttle::start(&state.db, &format!("2fa:{}", user.id), "any").await?;
    let mut tx = state.db.begin().await?;
    two_factor::use_app_code(&mut tx, &state.cipher, user.id, code).await?;
    throttle.clear(&mut tx).await?;
    tx.commit().await?;
    Ok(())
}

/// Asks for the password again before a sensitive change.
pub async fn confirm_password(
    state: &AppState,
    user: &User,
    password: String,
) -> ApiResult<String> {
    let throttle = Throttle::start(&state.db, &format!("confirm:{}", user.id), "any").await?;
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(user.id)
        .fetch_one(&state.db)
        .await?;
    if password.len() > 1024 || !verify_password(password, Some(hash.clone())).await? {
        return Err(ApiError::invalid("current_password", "Mật khẩu hiện tại không đúng."));
    }
    throttle.clear(&mut *state.db.acquire().await?).await?;
    Ok(hash)
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Me {
    user: User,
    next_step: Option<NextStep>,
    permissions: Vec<Permission>,
}

#[derive(Deserialize)]
struct Login {
    email: String,
    password: String,
}

async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Body(input): Body<Login>,
) -> ApiResult<impl IntoResponse> {
    let email = input.email.trim().to_lowercase();
    if email.len() > 254 || input.password.len() > 1024 || email.contains('\0') {
        return Err(ApiError::BadCredentials);
    }

    let throttle = Throttle::start(&state.db, &email, &ip).await?;
    let account: Option<(Uuid, String)> =
        sqlx::query_as("SELECT id, password_hash FROM users WHERE email = $1 AND active")
            .bind(&email)
            .fetch_optional(&state.db)
            .await?;
    let (id, hash) = account.unzip();
    if !verify_password(input.password, hash.clone()).await? {
        return Err(ApiError::BadCredentials);
    }

    let token = hex::encode(random_bytes::<32>());
    let mut tx = state.db.begin().await?;
    // Re-check under a lock: the account may have been locked or reset while hashing.
    let user: User = sqlx::query_as(
        "SELECT id, email, name, role, must_change_password, totp_secret IS NOT NULL AS two_factor,
                ARRAY(SELECT DISTINCT unnest(g.permissions) FROM permission_groups g
                          JOIN permission_group_members m ON m.group_id = g.id
                          WHERE m.user_id = users.id) AS granted
         FROM users
         WHERE id = $1 AND active AND password_hash = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::BadCredentials)?;
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, verified, ip, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, left($5, 300), now() + interval '7 days')",
    )
    .bind(Sha256::digest(token.as_bytes()).to_vec())
    .bind(user.id)
    .bind(!user.two_factor)
    .bind(&ip)
    .bind(headers.get(header::USER_AGENT).and_then(|value| value.to_str().ok()).unwrap_or(""))
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET last_login_at = now() WHERE id = $1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    throttle.clear(&mut tx).await?;
    audit::record(&mut tx, Some(&user), "login", "user", user.id, json!({ "ip": ip })).await?;
    tx.commit().await?;

    let session = PendingUser { verified: !user.two_factor, token_hash: Vec::new(), user };
    Ok((set_cookie(&state, &token, 7 * 24 * 60 * 60), Json(session.into_me(&state))))
}

async fn logout(
    State(state): State<AppState>,
    session: PendingUser,
) -> ApiResult<impl IntoResponse> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(session.token_hash)
        .execute(&state.db)
        .await?;
    Ok((StatusCode::NO_CONTENT, set_cookie(&state, "", 0), ()))
}

async fn me(State(state): State<AppState>, session: PendingUser) -> Json<Me> {
    Json(session.into_me(&state))
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Session {
    id: Uuid,
    ip: String,
    user_agent: String,
    created_at: DateTime<Utc>,
    last_seen_at: DateTime<Utc>,
    current: bool,
}

async fn sessions(
    State(state): State<AppState>,
    VerifiedUser(session): VerifiedUser,
) -> ApiResult<Json<Vec<Session>>> {
    let sessions = sqlx::query_as(
        "SELECT id, ip, user_agent, created_at, last_seen_at, token_hash = $2 AS current
         FROM sessions WHERE user_id = $1 AND expires_at > now()
           AND last_seen_at > now() - interval '8 hours'
         ORDER BY token_hash = $2 DESC, last_seen_at DESC",
    )
    .bind(session.user.id)
    .bind(session.token_hash)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(sessions))
}

async fn end_session(
    State(state): State<AppState>,
    VerifiedUser(session): VerifiedUser,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    sqlx::query("DELETE FROM sessions WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(session.user.id)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ChangePassword {
    current_password: String,
    new_password: String,
}

async fn change_password(
    State(state): State<AppState>,
    VerifiedUser(PendingUser { user, token_hash, .. }): VerifiedUser,
    Body(input): Body<ChangePassword>,
) -> ApiResult<StatusCode> {
    check_new_password(&input.new_password, &user.email)?;
    if input.new_password == input.current_password {
        return Err(ApiError::invalid("new_password", "Mật khẩu mới phải khác mật khẩu cũ."));
    }
    let old_hash = confirm_password(&state, &user, input.current_password).await?;
    let new_hash = hash_password(input.new_password).await?;

    let mut tx = state.db.begin().await?;
    let updated = sqlx::query(
        "UPDATE users SET password_hash = $2, must_change_password = false, updated_at = now()
         WHERE id = $1 AND password_hash = $3",
    )
    .bind(user.id)
    .bind(new_hash)
    .bind(old_hash)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::Stale);
    }
    sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2")
        .bind(user.id)
        .bind(token_hash)
        .execute(&mut *tx)
        .await?;
    audit::record(&mut tx, Some(&user), "change_password", "user", user.id, json!({})).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Removes expired sessions and old login attempts once an hour.
pub async fn cleanup_loop(db: PgPool) {
    let mut timer = tokio::time::interval(Duration::from_secs(60 * 60));
    loop {
        timer.tick().await;
        for statement in [
            "DELETE FROM sessions
             WHERE expires_at < now() OR last_seen_at < now() - interval '8 hours'",
            "DELETE FROM login_attempts WHERE at < now() - interval '1 day'",
        ] {
            if let Err(error) = sqlx::query(statement).execute(&db).await {
                tracing::warn!(%error, "cleanup failed");
            }
        }
    }
}
