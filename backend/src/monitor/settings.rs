//! Monitor settings, the stored sign-in account, and trying settings out before saving them.
use super::{CheckType, STOP_AFTER, certificate_json, origin, run_check, sync, web};
use crate::{
    AppState, audit,
    auth::User,
    domains::lock_for_edit,
    error::{ApiError, ApiResult, Body, text},
};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

/// Missing fields keep their value, so a page from before an upgrade cannot undo a web check.
#[derive(Default, Deserialize)]
#[serde(default)]
pub(crate) struct Changes {
    enabled: Option<bool>,
    paused: Option<bool>,
    interval_seconds: Option<i32>,
    threshold: Option<i32>,
    #[serde(deserialize_with = "present")]
    port: Option<Option<i32>>,
    allow_untrusted: Option<bool>,
    check_type: Option<CheckType>,
    web: Option<web::WebCheck>,
    username: Option<String>,
    /// Empty keeps the stored one.
    password: Option<String>,
    /// Address of the server behind a proxy. Empty removes it.
    origin: Option<String>,
}
fn present<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<i32>>, D::Error> {
    Option::deserialize(value).map(Some)
}

/// Everything about a monitor that may be shown and audited. The account is not in here.
#[derive(Clone, PartialEq, Serialize)]
struct Settings {
    enabled: bool,
    paused: bool,
    interval_seconds: i32,
    threshold: i32,
    port: Option<i32>,
    allow_untrusted: bool,
    check_type: CheckType,
    web: Option<web::WebCheck>,
    origin: Option<String>,
}
impl Settings {
    /// Heartbeats and the live certificate belong to one endpoint.
    fn endpoint(&self) -> (Option<i32>, bool) {
        (self.port, self.web.as_ref().is_some_and(|w| w.scheme == web::Scheme::Http))
    }
    /// What decides where a stored password goes, and to whom.
    fn route(&self) -> (CheckType, Option<i32>, bool, &Option<web::WebCheck>) {
        (self.check_type, self.port, self.allow_untrusted, &self.web)
    }
}

#[derive(Clone, Default, PartialEq)]
pub(super) struct Account {
    pub username: String,
    pub password: String,
}

struct Plan {
    before: Settings,
    after: Settings,
    old: Option<Account>,
    new: Option<Account>,
}

/// Applies the changes to the stored settings and checks them. The caller holds the domain lock.
async fn plan(
    state: &AppState,
    db: &mut PgConnection,
    user: &User,
    id: Uuid,
    project: Option<Uuid>,
    s: Changes,
) -> ApiResult<Plan> {
    type Row = (bool, bool, i32, i32, Option<i32>, bool, CheckType);
    let row: Option<Row> = sqlx::query_as(
        "SELECT enabled,paused,interval_seconds,threshold,port,allow_untrusted,check_type
         FROM tls_monitors WHERE id=$1",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?;
    let mut before = Settings {
        enabled: false,
        paused: false,
        interval_seconds: 300,
        threshold: 3,
        port: None,
        allow_untrusted: false,
        check_type: CheckType::Tls,
        web: None,
        origin: None,
    };
    let mut old = None;
    if let Some((enabled, paused, interval_seconds, threshold, port, allow_untrusted, check_type)) =
        row
    {
        type Sealed = (Option<Value>, Option<String>, Option<String>, Option<String>);
        let (config, username, password, origin): Sealed =
            sqlx::query_as("SELECT config,username,password,origin FROM tls_monitors WHERE id=$1")
                .bind(id)
                .fetch_one(&mut *db)
                .await?;
        let origin =
            state.cipher.decrypt_opt(&format!("tls_monitors.origin:{id}"), origin.as_deref())?;
        let web = open_config(state, id, config)?;
        before = Settings {
            enabled,
            paused,
            interval_seconds,
            threshold,
            port,
            allow_untrusted,
            check_type,
            web,
            origin,
        };
        old = open_account(state, id, username, password)?;
    }

    let mut after = Settings {
        enabled: s.enabled.unwrap_or(before.enabled),
        paused: s.paused.unwrap_or(before.paused),
        interval_seconds: s.interval_seconds.unwrap_or(before.interval_seconds),
        threshold: s.threshold.unwrap_or(before.threshold),
        port: s.port.unwrap_or(before.port),
        allow_untrusted: s.allow_untrusted.unwrap_or(before.allow_untrusted),
        check_type: s.check_type.unwrap_or(before.check_type),
        web: s.web.or_else(|| before.web.clone()),
        origin: match s.origin {
            Some(origin) => origin::clean(&origin)?,
            None => before.origin.clone(),
        },
    };
    if !(60..=86400).contains(&after.interval_seconds)
        || !(1..=10).contains(&after.threshold)
        || after.port.is_some_and(|p| !(1..=65535).contains(&p))
    {
        return Err(ApiError::BadRequest(axum::http::StatusCode::BAD_REQUEST));
    }
    if after.check_type != CheckType::Tls && after.web.is_none() {
        let scheme = sqlx::query_scalar("SELECT protocol FROM domains WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *db)
            .await?;
        after.web = Some(web::WebCheck { scheme, ..Default::default() });
    }
    match after.check_type {
        CheckType::Tls => after.web = None,
        CheckType::Http => {
            let web = after.web.get_or_insert_default();
            web.login = None;
            web.clean()?;
        }
        CheckType::Login => {
            let web = after.web.get_or_insert_default();
            web.login.get_or_insert_default();
            web.clean()?;
        }
    }

    // Without access to the account, nothing may change where or how it is sent.
    let route_changed = before.route() != after.route();
    if !user.can_access_domain_files(project)
        && (s.username.is_some()
            || s.password.is_some()
            || (route_changed && (old.is_some() || after.check_type == CheckType::Login)))
    {
        return Err(ApiError::Forbidden);
    }
    let mut new = None;
    if after.check_type == CheckType::Login {
        if after.interval_seconds < 300 {
            return Err(ApiError::invalid(
                "interval_seconds",
                "Kiểm tra đăng nhập cách nhau ít nhất 5 phút để tránh khóa tài khoản.",
            ));
        }
        let mut account = old.clone().unwrap_or_default();
        if let Some(name) = s.username {
            account.username = text("username", &name, 1, 200)?;
        }
        if let Some(password) = s.password.filter(|p| !p.is_empty()) {
            if password.chars().count() > 500 || password.contains('\0') {
                return Err(ApiError::invalid("password", "Mật khẩu không hợp lệ."));
            }
            account.password = password;
        }
        let basic = after.web.as_ref().and_then(|w| w.login.as_ref()).map(|l| l.mode)
            == Some(web::SignInMode::Basic);
        if basic && account.username.contains(':') {
            return Err(ApiError::invalid(
                "username",
                "HTTP Basic không cho phép dấu : trong tên.",
            ));
        }
        let complete = !account.username.is_empty() && !account.password.is_empty();
        if !complete && (after.enabled || account != Account::default()) {
            let field = if account.username.is_empty() { "username" } else { "password" };
            return Err(ApiError::invalid(
                field,
                "Cần nhập tài khoản và mật khẩu để kiểm tra đăng nhập.",
            ));
        }
        new = complete.then_some(account);
    }
    Ok(Plan { before, after, old, new })
}

pub(super) fn open_config(
    state: &AppState,
    id: Uuid,
    config: Option<Value>,
) -> ApiResult<Option<web::WebCheck>> {
    config
        .map(|v| state.cipher.decrypt_json(&format!("tls_monitors.config:{id}"), &v))
        .transpose()?
        .map(|v| serde_json::from_value(v).map_err(ApiError::internal))
        .transpose()
}
pub(super) fn open_account(
    state: &AppState,
    id: Uuid,
    username: Option<String>,
    password: Option<String>,
) -> ApiResult<Option<Account>> {
    let open = |field: &str, value: Option<String>| {
        state.cipher.decrypt_opt(&format!("tls_monitors.{field}:{id}"), value.as_deref())
    };
    let account = (open("username", username)?, open("password", password)?);
    Ok(match account {
        (Some(username), Some(password)) => Some(Account { username, password }),
        _ => None,
    })
}

async fn domain_name(state: &AppState, db: &mut PgConnection, id: Uuid) -> ApiResult<String> {
    let name: String =
        sqlx::query_scalar("SELECT name FROM domains WHERE id=$1").bind(id).fetch_one(db).await?;
    state.cipher.decrypt_text(&format!("domains.name:{id}"), &name)
}

pub(crate) async fn configure(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(changes): Body<Changes>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.db.begin().await?;
    let project = lock_for_edit(&mut tx, &user, id).await?;
    let Plan { before, after, old, new } =
        plan(&state, &mut tx, &user, id, project, changes).await?;
    let same = before.endpoint() == after.endpoint();
    if !same {
        super::forget(&mut tx, id).await?;
    }
    let account_changed = old != new;
    let retry = account_changed || before.route() != after.route();
    let seal = |field: &str, value: Option<&str>| {
        state.cipher.encrypt_opt(&format!("tls_monitors.{field}:{id}"), value)
    };
    let config = after
        .web
        .as_ref()
        .map(|w| state.cipher.encrypt_json(&format!("tls_monitors.config:{id}"), &json!(w)))
        .transpose()?;
    // A corrected setting gets one more try before it stops again, a new account all of them.
    let rejections = if account_changed { 0 } else { STOP_AFTER - 1 };
    let n = sqlx::query(
        "INSERT INTO tls_monitors(id,enabled,paused,interval_seconds,threshold,port,allow_untrusted,
             check_type,config,username,password,origin,next_check)
         SELECT id,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$15,now()+random()*interval '15 seconds'
         FROM domain_rows WHERE id=$1 AND kind<>'license'
         ON CONFLICT(id) DO UPDATE SET enabled=$2,paused=$3,interval_seconds=$4,threshold=$5,port=$6,
           allow_untrusted=$7,check_type=$8,config=$9,username=$10,password=$11,
           origin=$15,
           next_check=excluded.next_check,
           live=CASE WHEN $12 THEN tls_monitors.live END,
           live_until=CASE WHEN $12 THEN tls_monitors.live_until END,
           read_at=CASE WHEN $12 THEN tls_monitors.read_at END,
           healthy=CASE WHEN $2 AND $12 THEN tls_monitors.healthy END,
           failing_since=CASE WHEN $2 AND $12 THEN tls_monitors.failing_since END,
           rejections=CASE WHEN $13 THEN least(tls_monitors.rejections,$14) ELSE tls_monitors.rejections END,
           last_login=CASE WHEN $13 THEN NULL ELSE tls_monitors.last_login END,
           failures=0,lease=NULL",
    )
    .bind(id)
    .bind(after.enabled)
    .bind(after.paused)
    .bind(after.interval_seconds)
    .bind(after.threshold)
    .bind(after.port)
    .bind(after.allow_untrusted)
    .bind(after.check_type)
    .bind(config)
    .bind(seal("username", new.as_ref().map(|a| a.username.as_str()))?)
    .bind(seal("password", new.as_ref().map(|a| a.password.as_str()))?)
    .bind(same)
    .bind(retry)
    .bind(rejections)
    .bind(seal("origin", after.origin.as_deref())?)
    .execute(&mut *tx)
    .await?;
    if n.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    if !same || before.origin != after.origin {
        forget_origin(&mut tx, id).await?;
    }
    sync(&mut tx, id).await?;
    if before != after || account_changed {
        let name = domain_name(&state, &mut tx, id).await?;
        if before != after {
            let (mut from, mut to) = (json!(before), json!(after));
            from["name"] = json!(name);
            to["name"] = json!(name);
            let detail = json!({ "before": from, "after": to });
            audit::record(
                &state.cipher,
                &mut tx,
                Some(&user),
                "update_monitor",
                "domain",
                id,
                detail,
            )
            .await?;
        }
        if account_changed {
            let action = match (&old, &new) {
                (None, _) => "set_monitor_login",
                (_, None) => "remove_monitor_login",
                _ => "change_monitor_login",
            };
            let detail = json!({ "name": name });
            audit::record(&state.cipher, &mut tx, Some(&user), action, "domain", id, detail)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(Json(json!(after)))
}

/// Drops what was read behind the proxy, after a change of where to read it.
pub(crate) async fn forget_origin(db: &mut PgConnection, id: Uuid) -> ApiResult<()> {
    sqlx::query(
        "UPDATE tls_monitors SET origin_cert=NULL,origin_until=NULL,origin_read_at=NULL,
            origin_checked_at=NULL,origin_reason=NULL,lease=NULL,next_check=now()
         WHERE id=$1",
    )
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

/// Called when the address or the project of a record changes under a stored account.
pub(crate) async fn drop_account(
    state: &AppState,
    db: &mut PgConnection,
    user: &User,
    id: Uuid,
) -> ApiResult<()> {
    let removed = sqlx::query(
        "UPDATE tls_monitors SET username=NULL,password=NULL,enabled=false,healthy=NULL,
            failing_since=NULL,failures=0,rejections=0,last_login=NULL,lease=NULL
         WHERE id=$1 AND password IS NOT NULL",
    )
    .bind(id)
    .execute(&mut *db)
    .await?;
    if removed.rows_affected() > 0 {
        let name = domain_name(state, db, id).await?;
        let detail = json!({ "name": name });
        audit::record(&state.cipher, db, Some(user), "remove_monitor_login", "domain", id, detail)
            .await?;
    }
    Ok(())
}

/// Lets a stopped sign-in check run again. One more rejection stops it at once.
pub(crate) async fn resume(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.db.begin().await?;
    let project = lock_for_edit(&mut tx, &user, id).await?;
    if !user.can_access_domain_files(project) {
        return Err(ApiError::Forbidden);
    }
    let resumed = sqlx::query(
        "UPDATE tls_monitors SET rejections=$2,last_login=NULL,next_check=now()
         WHERE id=$1 AND check_type='login' AND rejections>$2",
    )
    .bind(id)
    .bind(STOP_AFTER - 1)
    .execute(&mut *tx)
    .await?;
    if resumed.rows_affected() == 0 {
        return Err(ApiError::invalid("monitor", "Kiểm tra đăng nhập không ở trạng thái dừng."));
    }
    let detail = json!({ "name": domain_name(&state, &mut tx, id).await? });
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "resume_monitor_login",
        "domain",
        id,
        detail,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({})))
}

/// When each domain was last tried. A sign-in waits longer, since every try may count at the site.
static TRIED: LazyLock<Mutex<HashMap<Uuid, Instant>>> = LazyLock::new(Mutex::default);

fn may_try(id: Uuid, login: bool) -> bool {
    let mut tried = TRIED.lock().unwrap();
    let now = Instant::now();
    tried.retain(|_, at| now - *at < Duration::from_secs(60));
    let wait = Duration::from_secs(if login { 60 } else { 5 });
    if tried.get(&id).is_some_and(|at| now - *at < wait) {
        return false;
    }
    tried.insert(id, now);
    true
}

#[cfg(test)]
pub(super) fn forget_tries() {
    TRIED.lock().unwrap().clear();
}

/// Runs the check once with the given settings. Neither they nor the result are stored.
pub(crate) async fn test(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(changes): Body<Changes>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.db.begin().await?;
    let project = lock_for_edit(&mut tx, &user, id).await?;
    // Trying a sign-in needs an account, as an enabled check does.
    let changes = Changes { enabled: Some(true), ..changes };
    let Plan { after, new, .. } = plan(&state, &mut tx, &user, id, project, changes).await?;
    if new.is_some() && !user.can_access_domain_files(project) {
        return Err(ApiError::Forbidden);
    }
    let (port, path, target, proxied): (Option<i32>, String, String, bool) = sqlx::query_as(
        "SELECT coalesce($2,port),path,target,kind='domain' AND (proxied OR zero_trust) FROM domain_rows WHERE id=$1 AND kind<>'license'",
    )
    .bind(id)
    .bind(after.port)
    .fetch_one(&mut *tx)
    .await?;
    let host = domain_name(&state, &mut tx, id).await?;
    let target = state.cipher.decrypt_text(&format!("domains.target:{id}"), &target)?;
    let place = proxied.then(|| origin::place(after.origin.as_deref(), &target, port)).flatten();
    if !may_try(id, new.is_some()) {
        return Err(ApiError::TooManyRequests);
    }
    // Share the lease of the scheduled check, so one domain never gets two at the same time.
    let token = Uuid::now_v7();
    let watched: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM tls_monitors WHERE id=$1)")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if watched {
        let free = sqlx::query(
            "UPDATE tls_monitors SET lease=$2,lease_until=now()+interval '60 seconds'
             WHERE id=$1 AND (lease_until IS NULL OR lease_until<now())",
        )
        .bind(id)
        .bind(token)
        .execute(&mut *tx)
        .await?;
        if free.rows_affected() == 0 {
            return Err(ApiError::TooManyRequests);
        }
    }
    tx.commit().await?;
    let started = Instant::now();
    let account = new.as_ref().map(|a| (a.username.as_str(), a.password.as_str()));
    let outcome =
        run_check(&host, port, &path, after.allow_untrusted, after.web.as_ref(), account).await;
    let latency = started.elapsed().as_millis() as i32;
    let behind = match place {
        Some(place) => Some(origin::read(&host, place).await),
        None => None,
    };
    sqlx::query("UPDATE tls_monitors SET lease=NULL,lease_until=NULL WHERE id=$1 AND lease=$2")
        .bind(id)
        .bind(token)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({
        "ok": outcome.ok(after.allow_untrusted), "reason": outcome.reason,
        "status": outcome.status, "latency": latency,
        "certificate": outcome.cert.as_ref().map(certificate_json),
        "origin": behind.map(|(reason, cert)| json!({
            "reason": reason, "certificate": cert.as_ref().map(certificate_json),
        })),
    })))
}
