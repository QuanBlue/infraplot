use std::{convert::Infallible, net::SocketAddr, time::Duration};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Path, Query, State},
    http::{HeaderMap, Method, StatusCode, header, request::Parts},
    response::{AppendHeaders, IntoResponse, IntoResponseParts},
    routing::{delete, get, post, put},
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
        .route("/auth/view-as", post(start_view_as).delete(end_view_as))
        .route("/auth/profile", axum::routing::patch(update_profile))
        .route("/auth/password", post(change_password))
        .route("/auth/sessions", get(sessions))
        .route("/auth/sessions/{id}", delete(end_session))
        .route("/auth/avatar", delete(delete_avatar))
        .route("/auth/avatar/meta", get(avatar_meta))
        .route("/auth/avatar/original", get(get_avatar_original))
        .route("/users/{id}/avatar", get(get_avatar))
        .route("/settings/appearance", get(get_appearance).patch(update_appearance))
        .route("/settings/icon", get(get_app_icon).delete(delete_app_icon))
        .route("/settings/login-image", get(get_login_image).delete(delete_login_image))
}

pub(crate) const MAX_AVATAR_ORIGINAL: usize = 5 * 1024 * 1024;
pub(crate) const MAX_AVATAR_CROPPED: usize = 512 * 1024;
const MAX_APP_ICON: usize = 1024 * 1024;
const MAX_LOGIN_IMAGE: usize = 5 * 1024 * 1024;

pub fn avatar_upload_routes() -> Router<AppState> {
    Router::new()
        .route("/auth/avatar/original", put(put_avatar_original))
        .route("/auth/avatar/cropped", put(put_avatar_cropped))
        .route("/settings/icon", put(put_app_icon))
        .route("/settings/login-image", put(put_login_image))
        .layer(DefaultBodyLimit::max(MAX_AVATAR_ORIGINAL + 64 * 1024))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum Role {
    /// Full access, including the system settings, backups and permission groups.
    #[serde(rename = "superadmin")]
    #[sqlx(rename = "superadmin")]
    SuperAdmin,
    /// Every project, including server credentials, and ordinary accounts.
    ProjectAdmin,
    OfficeAdmin,
    User,
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, sqlx::Type, TS,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum ProjectRole {
    Owner,
    InfraBo,
    AppBo,
    Member,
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
    #[serde(rename = "vulnerabilities.view")]
    VulnerabilitiesView,
    #[serde(rename = "vulnerabilities.edit")]
    VulnerabilitiesEdit,
    #[serde(rename = "reports.edit")]
    ReportsEdit,
    /// Reveal server credentials.
    #[serde(rename = "secrets.view")]
    SecretsView,
    #[serde(rename = "secrets.edit")]
    SecretsEdit,
}

impl Permission {
    pub const ALL: [(Self, &str); 13] = [
        (Self::ProjectsView, "projects.view"),
        (Self::ProjectsEdit, "projects.edit"),
        (Self::ServersEdit, "servers.edit"),
        (Self::MapsEdit, "maps.edit"),
        (Self::NetworksView, "networks.view"),
        (Self::NetworksEdit, "networks.edit"),
        (Self::AssetsView, "assets.view"),
        (Self::AssetsEdit, "assets.edit"),
        (Self::VulnerabilitiesView, "vulnerabilities.view"),
        (Self::VulnerabilitiesEdit, "vulnerabilities.edit"),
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
            Self::VulnerabilitiesView => &[Self::VulnerabilitiesEdit],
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
    /// What the user signs in with.
    pub username: String,
    pub email: String,
    pub name: String,
    pub role: Role,
    pub must_change_password: bool,
    /// Whether two-factor authentication is on.
    pub two_factor: bool,
    /// Whether the user receives automated notification emails.
    pub receive_emails: bool,
    /// Incremented whenever the avatar changes, for cache busting (0 = no avatar).
    pub avatar_version: i32,
    /// Permissions from groups, on top of the role.
    #[serde(skip)]
    pub granted: Vec<String>,
    #[serde(skip)]
    pub owner_projects: Vec<Uuid>,
    #[serde(skip)]
    pub bo_projects: Vec<Uuid>,
    /// The superadmin who is looking at the app as this user, if any.
    #[serde(skip)]
    #[sqlx(skip)]
    pub viewer: Option<Viewer>,
}

/// The person behind a session that shows the app as someone else.
#[derive(Clone, Debug, Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Viewer {
    pub id: Uuid,
    pub name: String,
    pub email: String,
}

impl User {
    pub fn can(&self, permission: Permission) -> bool {
        // Legacy group rows can still contain these permissions.
        if matches!(permission, Permission::SecretsView | Permission::SecretsEdit) {
            return self.is_project_credential_admin();
        }
        let from_role = match self.role {
            Role::SuperAdmin => true,
            Role::ProjectAdmin => matches!(
                permission,
                Permission::ProjectsView
                    | Permission::ProjectsEdit
                    | Permission::ServersEdit
                    | Permission::MapsEdit
                    | Permission::VulnerabilitiesView
                    | Permission::VulnerabilitiesEdit
                    | Permission::ReportsEdit
            ),
            Role::OfficeAdmin => matches!(
                permission,
                Permission::AssetsView
                    | Permission::AssetsEdit
                    | Permission::NetworksView
                    | Permission::NetworksEdit
                    | Permission::ReportsEdit
            ),
            Role::User => false,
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

    pub fn is_super_admin(&self) -> bool {
        self.role == Role::SuperAdmin
    }

    pub fn require_super_admin(&self) -> ApiResult<()> {
        if self.is_super_admin() { Ok(()) } else { Err(ApiError::Forbidden) }
    }

    pub fn require_admin(&self) -> ApiResult<()> {
        if self.role == Role::User { Err(ApiError::Forbidden) } else { Ok(()) }
    }

    /// Whether this user may create, change or delete an account with `role`.
    pub fn require_manages(&self, role: Role) -> ApiResult<()> {
        self.require_admin()?;
        if role == Role::User { Ok(()) } else { self.require_super_admin() }
    }

    pub fn can_assign_project_owner(&self) -> bool {
        self.is_super_admin() || self.role == Role::ProjectAdmin
    }

    /// For membership writes, caller ownership must come from locked project_members rows.
    pub(crate) fn can_change_project_role(&self, role: ProjectRole, is_owner: bool) -> bool {
        match role {
            ProjectRole::Owner => self.can_assign_project_owner(),
            ProjectRole::InfraBo | ProjectRole::AppBo => {
                self.is_project_credential_admin() || is_owner
            }
            ProjectRole::Member => true,
        }
    }

    pub fn is_project_owner(&self, project_id: Uuid) -> bool {
        self.owner_projects.contains(&project_id)
    }

    pub fn is_project_bo(&self, project_id: Uuid) -> bool {
        self.bo_projects.contains(&project_id)
    }

    pub fn is_project_editor(&self, project_id: Uuid) -> bool {
        self.is_project_owner(project_id) || self.is_project_bo(project_id)
    }

    pub fn has_any_project_owner(&self) -> bool {
        !self.owner_projects.is_empty()
    }

    pub fn has_any_project_editor(&self) -> bool {
        self.has_any_project_owner() || !self.bo_projects.is_empty()
    }

    pub fn can_manage_project(&self, project_id: Uuid) -> bool {
        self.can(Permission::ProjectsEdit) || self.is_project_owner(project_id)
    }

    pub fn can_view_all_vulnerabilities(&self) -> bool {
        self.can(Permission::VulnerabilitiesView) || self.can(Permission::ProjectsView)
    }

    pub fn can_manage_project_vulnerabilities(&self, project_id: Uuid) -> bool {
        self.can(Permission::VulnerabilitiesEdit) || self.is_project_editor(project_id)
    }

    pub fn can_edit_project_servers(&self, project_id: Uuid) -> bool {
        self.can(Permission::ServersEdit) || self.is_project_editor(project_id)
    }

    pub fn can_edit_project_maps(&self, project_id: Uuid) -> bool {
        self.can(Permission::MapsEdit) || self.is_project_editor(project_id)
    }

    pub fn is_project_credential_admin(&self) -> bool {
        matches!(self.role, Role::SuperAdmin | Role::ProjectAdmin)
    }

    pub fn can_view_project_secrets(&self, project_id: Uuid) -> bool {
        self.is_project_credential_admin() || self.is_project_editor(project_id)
    }

    pub fn can_edit_project_secrets(&self, project_id: Uuid) -> bool {
        self.is_project_credential_admin() || self.is_project_editor(project_id)
    }

    pub fn can_access_domain_files(&self, project_id: Option<Uuid>) -> bool {
        match project_id {
            Some(pid) => self.can_view_project_secrets(pid),
            None => self.is_project_credential_admin(),
        }
    }

    pub fn can_view_ipam(&self) -> bool {
        self.can(Permission::NetworksView)
            || self.can(Permission::ServersEdit)
            || self.has_any_project_editor()
    }

    /// Accounts that can change or reveal more than their own things.
    fn is_staff(&self) -> bool {
        self.role != Role::User || !self.granted.is_empty() || self.has_any_project_editor()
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
        let owner_projects = self.user.owner_projects.clone();
        let bo_projects = self.user.bo_projects.clone();
        Me {
            next_step: self.next_step(state.require_two_factor),
            viewer: self.user.viewer.clone(),
            user: self.user,
            permissions,
            owner_projects,
            bo_projects,
        }
    }

    fn next_step(&self, policy: TwoFactorPolicy) -> Option<NextStep> {
        let required = match policy {
            TwoFactorPolicy::Optional => false,
            TwoFactorPolicy::Staff => self.user.is_staff(),
            TwoFactorPolicy::Everyone => true,
        };
        if !self.verified {
            Some(NextStep::EnterCode)
        } else if self.user.viewer.is_some() {
            // What the viewed person still has to do is not the viewer's to do.
            None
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
        let session = Self::load(&parts.headers, state).await?;
        // Every session route goes through here, so nothing can be changed in someone's name.
        if session.user.viewer.is_some() && !matches!(parts.method, Method::GET | Method::HEAD) {
            return Err(ApiError::ViewOnly);
        }
        Ok(session)
    }
}

impl PendingUser {
    /// Reads the session without the view-only check. Only for ending a view or a session.
    async fn load(headers: &HeaderMap, state: &AppState) -> ApiResult<Self> {
        let token = session_token(headers, state).ok_or(ApiError::Unauthenticated)?;
        let token_hash = Sha256::digest(token.as_bytes()).to_vec();
        #[derive(sqlx::FromRow)]
        struct Row {
            #[sqlx(flatten)]
            user: User,
            verified: bool,
            refresh_last_seen: bool,
            view_ended: bool,
            viewer_id: Option<Uuid>,
            viewer_name: String,
            viewer_email: String,
        }
        let row: Row = sqlx::query_as(
            "SELECT u.id, u.username, u.email, u.name, u.role, u.must_change_password,
                    u.totp_secret IS NOT NULL AS two_factor, u.receive_emails, u.avatar_version, s.verified,
                    s.last_seen_at < now() - interval '5 minutes' AS refresh_last_seen,
                    s.view_as IS NOT NULL AND v.id IS NULL AS view_ended,
                    CASE WHEN v.id IS NOT NULL THEN a.id END AS viewer_id,
                    a.name AS viewer_name, a.email AS viewer_email,
                    ARRAY(SELECT DISTINCT unnest(g.permissions) FROM permission_groups g
                          JOIN permission_group_members m ON m.group_id = g.id
                          WHERE m.user_id = u.id) AS granted,
                    ARRAY(SELECT pm.project_id FROM project_members pm
                          JOIN projects p ON p.id = pm.project_id
                          WHERE pm.user_id = u.id AND pm.role = 'owner' AND p.deleted_at IS NULL) AS owner_projects,
                    ARRAY(SELECT pm.project_id FROM project_members pm
                          JOIN projects p ON p.id = pm.project_id
                          WHERE pm.user_id = u.id AND pm.role IN ('infra_bo', 'app_bo') AND p.deleted_at IS NULL) AS bo_projects
             FROM sessions s JOIN users a ON a.id = s.user_id
             -- The view ends by itself once either account no longer qualifies.
             LEFT JOIN users v ON v.id = s.view_as AND v.active AND a.role = 'superadmin'
             JOIN users u ON u.id = coalesce(v.id, a.id)
             WHERE s.token_hash = $1 AND a.active
               AND s.expires_at > now() AND s.last_seen_at > now() - interval '8 hours'",
        )
        .bind(&token_hash)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::Unauthenticated)?;
        let Row { mut user, verified, refresh_last_seen, .. } = row;
        user.name = state.cipher.decrypt_text(&format!("users.name:{}", user.id), &user.name)?;
        if let Some(id) = row.viewer_id {
            let name = state.cipher.decrypt_text(&format!("users.name:{id}"), &row.viewer_name)?;
            user.viewer = Some(Viewer { id, name, email: row.viewer_email });
        }
        if row.view_ended {
            // For good: unlocking the account later must not bring the view back.
            sqlx::query("UPDATE sessions SET view_as = NULL WHERE token_hash = $1")
                .bind(&token_hash)
                .execute(&state.db)
                .await?;
        }
        if refresh_last_seen {
            // Concurrent requests for the same session can all see the old value.
            sqlx::query(
                "UPDATE sessions SET last_seen_at = now()
                 WHERE token_hash = $1 AND last_seen_at < now() - interval '5 minutes'",
            )
            .bind(&token_hash)
            .execute(&state.db)
            .await?;
        }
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
    account: Vec<u8>,
    ip: Vec<u8>,
}

impl Throttle {
    pub async fn start(
        cipher: &crate::crypto::Cipher,
        db: &PgPool,
        account: &str,
        ip: &str,
    ) -> ApiResult<Self> {
        let attempt = Uuid::now_v7();
        let account_idx = cipher.index("login_attempts", "account", account);
        let ip_idx = cipher.index("login_attempts", "ip", ip);
        sqlx::query("INSERT INTO login_attempts (id, account, ip, account_bidx, ip_bidx) VALUES ($1, $2, $3,$4,$5)")
            .bind(attempt)
            .bind(cipher.encrypt_text(&format!("login_attempts.account:{attempt}"),account)?)
            .bind(cipher.encrypt_text(&format!("login_attempts.ip:{attempt}"),ip)?)
            .bind(&account_idx).bind(&ip_idx)
            .execute(db)
            .await?;
        let (by_account, by_ip): (i64, i64) = sqlx::query_as(
            "SELECT count(*) FILTER (WHERE account_bidx = $1), count(*) FROM login_attempts
             WHERE ip_bidx = $2 AND at > now() - interval '15 minutes'",
        )
        .bind(&account_idx)
        .bind(&ip_idx)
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
        Ok(Self { account: account_idx, ip: ip_idx })
    }

    /// Forgets earlier failures after a success.
    pub async fn clear(self, db: &mut PgConnection) -> ApiResult<()> {
        sqlx::query("DELETE FROM login_attempts WHERE account_bidx = $1 AND ip_bidx = $2")
            .bind(self.account)
            .bind(self.ip)
            .execute(db)
            .await?;
        Ok(())
    }
}

/// Limits and checks a fresh second-factor code before something sensitive is shown.
pub async fn confirm_code(state: &AppState, user: &User, code: &str) -> ApiResult<()> {
    let throttle =
        Throttle::start(&state.cipher, &state.db, &format!("2fa:{}", user.id), "any").await?;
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
    let throttle =
        Throttle::start(&state.cipher, &state.db, &format!("confirm:{}", user.id), "any").await?;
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
    owner_projects: Vec<Uuid>,
    bo_projects: Vec<Uuid>,
    /// Set while a superadmin looks at the app as `user`. Nothing can be changed then.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    viewer: Option<Viewer>,
}

#[derive(Deserialize)]
struct Login {
    /// A username or an email. Usernames cannot contain "@", so the two never clash.
    username: String,
    password: String,
}

async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Body(input): Body<Login>,
) -> ApiResult<impl IntoResponse> {
    let login = input.username.trim().to_lowercase();
    if login.len() > 254 || input.password.len() > 1024 || login.contains('\0') {
        return Err(ApiError::BadCredentials);
    }

    let account: Option<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, password_hash, username FROM users
         WHERE (username = $1 OR email = $1) AND active",
    )
    .bind(&login)
    .fetch_optional(&state.db)
    .await?;
    // Both names of an account share one limit, or switching would double the guesses.
    let limited = account.as_ref().map_or(&login, |(_, _, username)| username);
    let throttle = Throttle::start(&state.cipher, &state.db, limited, &ip).await?;
    let (id, hash) = account.map(|(id, hash, _)| (id, hash)).unzip();
    if !verify_password(input.password, hash.clone()).await? {
        return Err(ApiError::BadCredentials);
    }

    let token = hex::encode(random_bytes::<32>());
    let mut tx = state.db.begin().await?;
    // Re-check under a lock: the account may have been locked or reset while hashing.
    let mut user: User = sqlx::query_as(
        "SELECT id, username, email, name, role, must_change_password,
                totp_secret IS NOT NULL AS two_factor, receive_emails, avatar_version,
                ARRAY(SELECT DISTINCT unnest(g.permissions) FROM permission_groups g
                          JOIN permission_group_members m ON m.group_id = g.id
                          WHERE m.user_id = users.id) AS granted,
                ARRAY(SELECT pm.project_id FROM project_members pm
                      JOIN projects p ON p.id = pm.project_id
                      WHERE pm.user_id = users.id AND pm.role = 'owner' AND p.deleted_at IS NULL) AS owner_projects,
                ARRAY(SELECT pm.project_id FROM project_members pm
                      JOIN projects p ON p.id = pm.project_id
                      WHERE pm.user_id = users.id AND pm.role IN ('infra_bo', 'app_bo') AND p.deleted_at IS NULL) AS bo_projects
         FROM users
         WHERE id = $1 AND active AND password_hash = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::BadCredentials)?;
    user.name = state.cipher.decrypt_text(&format!("users.name:{}", user.id), &user.name)?;
    let session_id = Uuid::now_v7();
    let agent: String = headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .chars()
        .take(300)
        .collect();
    sqlx::query(
        "INSERT INTO sessions (token_hash, user_id, verified, ip, user_agent, expires_at,id)
         VALUES ($1, $2, $3, $4, $5, now() + interval '7 days',$6)",
    )
    .bind(Sha256::digest(token.as_bytes()).to_vec())
    .bind(user.id)
    .bind(!user.two_factor)
    .bind(state.cipher.encrypt_text(&format!("sessions.ip:{session_id}"), &ip)?)
    .bind(state.cipher.encrypt_text(&format!("sessions.user_agent:{session_id}"), &agent)?)
    .bind(session_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE users SET last_login_at = now() WHERE id = $1")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    throttle.clear(&mut tx).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "login",
        "user",
        user.id,
        json!({ "ip": ip }),
    )
    .await?;
    tx.commit().await?;

    let session = PendingUser { verified: !user.two_factor, token_hash: Vec::new(), user };
    Ok((set_cookie(&state, &token, 7 * 24 * 60 * 60), Json(session.into_me(&state))))
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<impl IntoResponse> {
    let session = PendingUser::load(&headers, &state).await?;
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(session.token_hash)
        .execute(&state.db)
        .await?;
    Ok((StatusCode::NO_CONTENT, set_cookie(&state, "", 0), ()))
}

#[derive(Deserialize)]
struct ViewAs {
    user_id: Uuid,
}

/// Shows the app exactly as another account sees it, without being able to change anything.
async fn start_view_as(
    user: User,
    State(state): State<AppState>,
    headers: HeaderMap,
    Body(input): Body<ViewAs>,
) -> ApiResult<StatusCode> {
    user.require_super_admin()?;
    let token = session_token(&headers, &state).ok_or(ApiError::Unauthenticated)?;
    if input.user_id == user.id {
        return Err(ApiError::invalid("user_id", "Đây là tài khoản của bạn."));
    }
    let mut tx = state.db.begin().await?;
    let (active, email): (bool, String) =
        sqlx::query_as("SELECT active, email FROM users WHERE id = $1 FOR SHARE")
            .bind(input.user_id)
            .fetch_one(&mut *tx)
            .await?;
    if !active {
        return Err(ApiError::invalid("user_id", "Tài khoản này đang bị khóa."));
    }
    sqlx::query("UPDATE sessions SET view_as = $1 WHERE token_hash = $2 AND user_id = $3")
        .bind(input.user_id)
        .bind(Sha256::digest(token.as_bytes()).to_vec())
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    let detail = json!({ "email": email });
    audit::record(&state.cipher, &mut tx, Some(&user), "view_as", "user", input.user_id, detail)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn end_view_as(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<StatusCode> {
    let PendingUser { user, token_hash, .. } = PendingUser::load(&headers, &state).await?;
    let mut tx = state.db.begin().await?;
    let ended = sqlx::query(
        "UPDATE sessions SET view_as = NULL WHERE token_hash = $1 AND view_as IS NOT NULL",
    )
    .bind(token_hash)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if ended > 0 && user.viewer.is_some() {
        let detail = json!({ "email": user.email });
        audit::record(&state.cipher, &mut tx, Some(&user), "end_view_as", "user", user.id, detail)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn me(State(state): State<AppState>, session: PendingUser) -> Json<Me> {
    Json(session.into_me(&state))
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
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
    let sessions = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT id, ip, user_agent, created_at, last_seen_at, token_hash = $2 AS current
         FROM sessions WHERE user_id = $1 AND expires_at > now()
           AND last_seen_at > now() - interval '8 hours'
         ORDER BY token_hash = $2 DESC, last_seen_at DESC) rec",
    )
    .bind(session.user.id)
    .bind(session.token_hash)
    .fetch_all(&state.db)
    .await?;
    let sessions: Vec<Session> = state.cipher.decode_all("sessions", sessions)?;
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
struct ProfileUpdate {
    name: String,
    #[serde(default)]
    receive_emails: Option<bool>,
}

async fn update_profile(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<ProfileUpdate>,
) -> ApiResult<StatusCode> {
    let name = crate::error::text("name", &input.name, 1, 100)?;
    let receive_emails = input.receive_emails.unwrap_or(user.receive_emails);
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE users SET name = $2, receive_emails = $3, updated_at = now() WHERE id = $1",
    )
    .bind(user.id)
    .bind(state.cipher.encrypt_text(&format!("users.name:{}", user.id), &name)?)
    .bind(receive_emails)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "user",
        user.id,
        json!({ "name": name, "receive_emails": receive_emails }),
    )
    .await?;
    tx.commit().await?;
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
    check_new_password(&input.new_password, &user.username, &user.email)?;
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
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "change_password",
        "user",
        user.id,
        json!({}),
    )
    .await?;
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

pub(crate) fn detect_image_mime(bytes: &[u8], allow_svg: bool) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if allow_svg && let Ok(text) = std::str::from_utf8(bytes) {
        let trimmed = text.trim_start_matches('\u{feff}').trim();
        if (trimmed.starts_with("<svg") || trimmed.starts_with("<?xml"))
            && trimmed.contains("<svg")
            && !trimmed.to_lowercase().contains("<script")
        {
            return Some("image/svg+xml");
        }
    }
    None
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AvatarCrop {
    pub zoom: f64,
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AvatarMeta {
    pub has_avatar: bool,
    pub crop: Option<AvatarCrop>,
}

async fn avatar_meta(user: User, State(state): State<AppState>) -> ApiResult<Json<AvatarMeta>> {
    let row: (bool, Option<serde_json::Value>) =
        sqlx::query_as("SELECT avatar_original IS NOT NULL, avatar_crop FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&state.db)
            .await?;
    Ok(Json(AvatarMeta {
        has_avatar: row.0,
        crop: row
            .1
            .map(|v| {
                state
                    .cipher
                    .decrypt_json(&format!("users.avatar_crop:{}", user.id), &v)
                    .and_then(|v| serde_json::from_value(v).map_err(ApiError::internal))
            })
            .transpose()?,
    }))
}

async fn get_avatar_original(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<impl IntoResponse> {
    let row: (Option<Vec<u8>>, Option<String>) =
        sqlx::query_as("SELECT avatar_original, avatar_mime FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&state.db)
            .await?;
    let bytes = row.0.ok_or(ApiError::NotFound)?;
    let bytes = state.cipher.decrypt(&format!("users.avatar_original:{}", user.id), &bytes)?;
    let mime = state
        .cipher
        .decrypt_opt(&format!("users.avatar_mime:{}", user.id), row.1.as_deref())?
        .unwrap_or_else(|| "image/png".into());
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "no-store".into())], bytes))
}

async fn get_avatar(
    _user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<impl IntoResponse> {
    let bytes: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT avatar_cropped FROM users WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.db)
            .await?
            .flatten();
    let bytes = state
        .cipher
        .decrypt(&format!("users.avatar_cropped:{id}"), &bytes.ok_or(ApiError::NotFound)?)?;
    let mime = detect_image_mime(&bytes, false).unwrap_or("image/png");
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=86400")], bytes))
}

async fn put_avatar_original(
    user: User,
    State(state): State<AppState>,
    bytes: Bytes,
) -> ApiResult<StatusCode> {
    if bytes.is_empty() || bytes.len() > MAX_AVATAR_ORIGINAL {
        return Err(ApiError::invalid("avatar", "Ảnh đại diện tối đa 5 MB."));
    }
    let mime = detect_image_mime(&bytes, false)
        .ok_or_else(|| ApiError::invalid("avatar", "Chỉ hỗ trợ ảnh PNG, JPG, WebP hoặc GIF."))?;
    sqlx::query(
        "UPDATE users SET avatar_original = $2, avatar_mime = $3, updated_at = now() WHERE id = $1",
    )
    .bind(user.id)
    .bind(state.cipher.encrypt(&format!("users.avatar_original:{}", user.id), &bytes)?)
    .bind(state.cipher.encrypt_text(&format!("users.avatar_mime:{}", user.id), mime)?)
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn put_avatar_cropped(
    user: User,
    State(state): State<AppState>,
    Query(crop): Query<AvatarCrop>,
    bytes: Bytes,
) -> ApiResult<Json<i32>> {
    if bytes.is_empty() || bytes.len() > MAX_AVATAR_CROPPED {
        return Err(ApiError::invalid("avatar", "Ảnh cắt không hợp lệ."));
    }
    if detect_image_mime(&bytes, false).is_none() {
        return Err(ApiError::invalid("avatar", "Định dạng ảnh không hợp lệ."));
    }
    if !crop.zoom.is_finite()
        || !(1.0..=5.0).contains(&crop.zoom)
        || !crop.x.is_finite()
        || !crop.y.is_finite()
    {
        return Err(ApiError::invalid("avatar", "Thông số cắt ảnh không hợp lệ."));
    }
    let version: i32 = sqlx::query_scalar(
        "UPDATE users
         SET avatar_cropped = $2, avatar_crop = $3, avatar_version = avatar_version + 1, updated_at = now()
         WHERE id = $1
         RETURNING avatar_version",
    )
    .bind(user.id)
    .bind(state.cipher.encrypt(&format!("users.avatar_cropped:{}",user.id),&bytes)?)
    .bind(state.cipher.encrypt_json(&format!("users.avatar_crop:{}",user.id),&json!(crop))?)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(version))
}

async fn delete_avatar(user: User, State(state): State<AppState>) -> ApiResult<StatusCode> {
    sqlx::query(
        "UPDATE users
         SET avatar_original = NULL, avatar_mime = NULL, avatar_cropped = NULL,
             avatar_crop = NULL, avatar_version = 0, updated_at = now()
         WHERE id = $1",
    )
    .bind(user.id)
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AppAppearance {
    pub theme_color: String,
    pub icon_version: i32,
    pub login_tagline: String,
    pub login_headline: String,
    pub login_subheading: String,
    pub login_footer: String,
    pub login_notice: String,
    pub login_image_version: i32,
}

async fn get_appearance(State(state): State<AppState>) -> ApiResult<Json<AppAppearance>> {
    let settings: AppAppearance = sqlx::query_as(
        "SELECT theme_color, icon_version, login_tagline, login_headline, login_subheading,
                login_footer, login_notice, login_image_version
         FROM app_settings WHERE id = 1",
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(settings))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AppearanceUpdate {
    theme_color: String,
    #[serde(default)]
    login_tagline: Option<String>,
    #[serde(default)]
    login_headline: Option<String>,
    #[serde(default)]
    login_subheading: Option<String>,
    #[serde(default)]
    login_footer: Option<String>,
    #[serde(default)]
    login_notice: Option<String>,
}

fn valid_theme_color(value: &str) -> bool {
    matches!(
        value,
        "monochrome"
            | "slate"
            | "navy"
            | "cobalt"
            | "sky"
            | "cyan"
            | "teal"
            | "emerald"
            | "forest"
            | "indigo"
            | "violet"
            | "purple"
            | "fuchsia"
            | "rose"
            | "crimson"
            | "orange"
            | "amber"
            | "bronze"
    ) || (value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|b| b.is_ascii_hexdigit()))
}

async fn update_appearance(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<AppearanceUpdate>,
) -> ApiResult<Json<AppAppearance>> {
    user.require_super_admin()?;
    let color = input.theme_color.trim().to_lowercase();
    if !valid_theme_color(&color) {
        return Err(ApiError::invalid("theme_color", "Màu chủ đề không hợp lệ."));
    }
    let clean = |field: &'static str, v: Option<String>, max: usize| -> ApiResult<Option<String>> {
        match v {
            Some(s) => Ok(Some(crate::error::text(field, &s, 0, max)?)),
            None => Ok(None),
        }
    };
    let tagline = clean("login_tagline", input.login_tagline, 120)?;
    let headline = clean("login_headline", input.login_headline, 160)?;
    let subheading = clean("login_subheading", input.login_subheading, 360)?;
    let footer = clean("login_footer", input.login_footer, 160)?;
    let notice = clean("login_notice", input.login_notice, 500)?;
    let mut tx = state.db.begin().await?;
    let settings: AppAppearance = sqlx::query_as(
        "UPDATE app_settings
         SET theme_color = $1,
             login_tagline = COALESCE($2, login_tagline),
             login_headline = COALESCE($3, login_headline),
             login_subheading = COALESCE($4, login_subheading),
             login_footer = COALESCE($5, login_footer),
             login_notice = COALESCE($6, login_notice),
             updated_at = now()
         WHERE id = 1
         RETURNING theme_color, icon_version, login_tagline, login_headline, login_subheading,
                   login_footer, login_notice, login_image_version",
    )
    .bind(&color)
    .bind(tagline)
    .bind(headline)
    .bind(subheading)
    .bind(footer)
    .bind(notice)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "system",
        "appearance",
        json!({ "theme_color": color }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(settings))
}

async fn get_app_icon(State(state): State<AppState>) -> ApiResult<impl IntoResponse> {
    let row: (Option<Vec<u8>>, Option<String>) =
        sqlx::query_as("SELECT icon_data, icon_mime FROM app_settings WHERE id = 1")
            .fetch_one(&state.db)
            .await?;
    let bytes = row.0.ok_or(ApiError::NotFound)?;
    let mime = row.1.unwrap_or_else(|| "image/png".into());
    Ok((
        [(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "public, max-age=86400".into())],
        bytes,
    ))
}

async fn put_app_icon(
    user: User,
    State(state): State<AppState>,
    bytes: Bytes,
) -> ApiResult<Json<AppAppearance>> {
    user.require_super_admin()?;
    if bytes.is_empty() || bytes.len() > MAX_APP_ICON {
        return Err(ApiError::invalid("icon", "Icon ứng dụng tối đa 1 MB."));
    }
    let mime = detect_image_mime(&bytes, true)
        .ok_or_else(|| ApiError::invalid("icon", "Chỉ hỗ trợ ảnh PNG, SVG, JPG hoặc WebP."))?;
    let mut tx = state.db.begin().await?;
    let settings: AppAppearance = sqlx::query_as(
        "UPDATE app_settings
         SET icon_data = $1, icon_mime = $2, icon_version = icon_version + 1, updated_at = now()
         WHERE id = 1
         RETURNING theme_color, icon_version, login_tagline, login_headline, login_subheading,
                   login_footer, login_notice, login_image_version",
    )
    .bind(bytes.as_ref())
    .bind(mime)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "system",
        "app_icon",
        json!({ "mime": mime }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(settings))
}

async fn delete_app_icon(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<AppAppearance>> {
    user.require_super_admin()?;
    let mut tx = state.db.begin().await?;
    let settings: AppAppearance = sqlx::query_as(
        "UPDATE app_settings
         SET icon_data = NULL, icon_mime = NULL, icon_version = 0, updated_at = now()
         WHERE id = 1
         RETURNING theme_color, icon_version, login_tagline, login_headline, login_subheading,
                   login_footer, login_notice, login_image_version",
    )
    .fetch_one(&mut *tx)
    .await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "system", "app_icon", json!({}))
        .await?;
    tx.commit().await?;
    Ok(Json(settings))
}

async fn get_login_image(State(state): State<AppState>) -> ApiResult<impl IntoResponse> {
    let row: (Option<Vec<u8>>, Option<String>) =
        sqlx::query_as("SELECT login_image_data, login_image_mime FROM app_settings WHERE id = 1")
            .fetch_one(&state.db)
            .await?;
    let bytes = row.0.ok_or(ApiError::NotFound)?;
    let mime = row.1.unwrap_or_else(|| "image/png".into());
    Ok((
        [(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "public, max-age=86400".into())],
        bytes,
    ))
}

async fn put_login_image(
    user: User,
    State(state): State<AppState>,
    bytes: Bytes,
) -> ApiResult<Json<AppAppearance>> {
    user.require_super_admin()?;
    if bytes.is_empty() || bytes.len() > MAX_LOGIN_IMAGE {
        return Err(ApiError::invalid("login_image", "Ảnh trang đăng nhập tối đa 5 MB."));
    }
    let mime = detect_image_mime(&bytes, false)
        .ok_or_else(|| ApiError::invalid("login_image", "Chỉ hỗ trợ ảnh PNG, JPG hoặc WebP."))?;
    let mut tx = state.db.begin().await?;
    let settings: AppAppearance = sqlx::query_as(
        "UPDATE app_settings
         SET login_image_data = $1, login_image_mime = $2,
             login_image_version = login_image_version + 1, updated_at = now()
         WHERE id = 1
         RETURNING theme_color, icon_version, login_tagline, login_headline, login_subheading,
                   login_footer, login_notice, login_image_version",
    )
    .bind(bytes.as_ref())
    .bind(mime)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "system",
        "login_image",
        json!({ "mime": mime }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(settings))
}

async fn delete_login_image(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<AppAppearance>> {
    user.require_super_admin()?;
    let mut tx = state.db.begin().await?;
    let settings: AppAppearance = sqlx::query_as(
        "UPDATE app_settings
         SET login_image_data = NULL, login_image_mime = NULL,
             login_image_version = 0, updated_at = now()
         WHERE id = 1
         RETURNING theme_color, icon_version, login_tagline, login_headline, login_subheading,
                   login_footer, login_notice, login_image_version",
    )
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "system",
        "login_image",
        json!({}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(settings))
}
