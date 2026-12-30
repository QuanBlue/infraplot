//! TLS probes only perform a handshake. No application bytes are sent.
use crate::{
    AppState, audit,
    auth::User,
    domains::{cert_context, lock_for_edit},
    error::{ApiError, ApiResult, Body},
};
use axum::{
    Json,
    extract::{Path, State},
};
use chrono::{DateTime, Utc};
use rustls::{
    CertificateError, DigitallySignedStruct, Error, SignatureScheme,
    client::{
        WebPkiServerVerifier,
        danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    },
    pki_types::{CertificateDer, ServerName, UnixTime},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::net::{TcpStream, lookup_host};
use uuid::Uuid;
use x509_parser::prelude::*;

pub(crate) mod notices;

#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "types.ts")]
pub struct Certificate {
    subject: String,
    cn: Option<String>,
    sans: Vec<String>,
    issuer: String,
    serial: String,
    fingerprint: String,
    not_before: DateTime<Utc>,
    not_after: DateTime<Utc>,
}

fn der(bytes: &[u8], presented: bool) -> Option<Certificate> {
    let (rest, x) = parse_x509_certificate(bytes).ok()?;
    if !rest.is_empty() {
        return None;
    }
    let sans: Vec<String> = x
        .subject_alternative_name()
        .ok()?
        .map(|ext| {
            ext.value
                .general_names
                .iter()
                .filter_map(|name| match name {
                    GeneralName::DNSName(s) => Some(s.to_string()),
                    GeneralName::IPAddress(b) => match b.len() {
                        4 => Some(
                            std::net::Ipv4Addr::from(<[u8; 4]>::try_from(*b).ok()?).to_string(),
                        ),
                        16 => Some(
                            std::net::Ipv6Addr::from(<[u8; 16]>::try_from(*b).ok()?).to_string(),
                        ),
                        _ => None,
                    },
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    // An issuer's certificate says nothing about the domain. A self-signed one made with openssl
    // is marked as a CA too, but it names the hosts it is for.
    if !presented && x.is_ca() && sans.is_empty() {
        return None;
    }
    Some(Certificate {
        subject: x.subject().to_string(),
        cn: x.subject().iter_common_name().next().and_then(|a| a.as_str().ok()).map(str::to_owned),
        sans,
        issuer: x.issuer().to_string(),
        serial: x.raw_serial_as_string(),
        fingerprint: hex::encode(Sha256::digest(bytes)),
        not_before: DateTime::from_timestamp(x.validity().not_before.timestamp(), 0)?,
        not_after: DateTime::from_timestamp(x.validity().not_after.timestamp(), 0)?,
    })
}
fn parse(bytes: &[u8]) -> Option<Certificate> {
    if bytes.first() == Some(&0x30)
        && let Some(c) = der(bytes, false)
    {
        return Some(c);
    }
    Pem::iter_from_buffer(bytes)
        .flatten()
        .filter(|p| p.label == "CERTIFICATE")
        .find_map(|p| der(&p.contents, false))
}

/// Existing reminders for SSL records read `expires_on`, so it follows the certificate that counts.
pub(crate) async fn sync(db: &mut PgConnection, id: Uuid) -> ApiResult<()> {
    sqlx::query(
        "UPDATE domains d SET expires_on=coalesce(r.cert_until,d.manual_expiry) FROM domain_rows r
         WHERE d.id=$1 AND r.id=d.id AND d.kind='ssl'
           AND d.expires_on IS DISTINCT FROM coalesce(r.cert_until,d.manual_expiry)",
    )
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}
/// A live certificate stops counting with time alone, without any edit to trigger `sync`.
async fn sync_stale(db: &sqlx::PgPool) -> ApiResult<()> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT d.id FROM domains d JOIN domain_rows r ON r.id=d.id
         WHERE d.kind='ssl' AND d.expires_on IS DISTINCT FROM coalesce(r.cert_until,d.manual_expiry)",
    )
    .fetch_all(db)
    .await?;
    for id in ids {
        let mut tx = db.begin().await?;
        // Lock first, then read the choice again: an upload may have just changed it.
        sqlx::query("SELECT id FROM domains WHERE id=$1 FOR UPDATE")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sync(&mut tx, id).await?;
        tx.commit().await?;
    }
    Ok(())
}
pub(crate) async fn attach(
    state: &AppState,
    db: &mut PgConnection,
    domain: Uuid,
    id: Uuid,
    data: &[u8],
) -> ApiResult<Option<Certificate>> {
    let cert = parse(data);
    let stored = cert
        .as_ref()
        .map(|c| state.cipher.encrypt_json(&format!("domain_files.certificate:{id}"), &json!(c)))
        .transpose()?;
    sqlx::query("UPDATE domain_files SET parsed=true,certificate=$2,cert_until=$3 WHERE id=$1")
        .bind(id)
        .bind(stored)
        .bind(cert.as_ref().map(|c| c.not_after.date_naive()))
        .execute(&mut *db)
        .await?;
    sync(db, domain).await?;
    Ok(cert)
}
async fn backfill(state: &AppState) -> ApiResult<bool> {
    let mut tx = state.db.begin().await?;
    let Some((domain, id, data)) = sqlx::query_as::<_, (Uuid, Uuid, Vec<u8>)>(
        "SELECT d.id,f.id,f.data FROM domain_files f
         JOIN domains d ON d.id=f.domain_id JOIN domain_rows r ON r.id=d.id
         WHERE NOT f.parsed ORDER BY f.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED",
    )
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok(false);
    };
    match state.cipher.decrypt(&cert_context(id), &data) {
        Ok(bytes) => {
            attach(state, &mut tx, domain, id, &bytes).await?;
        }
        Err(_) => {
            // Never retry it: one unreadable file would block every later one.
            tracing::warn!(file = %id, "stored certificate file could not be decrypted");
            sqlx::query("UPDATE domain_files SET parsed=true WHERE id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(true)
}

#[derive(Debug)]
struct Capture {
    verifier: Arc<WebPkiServerVerifier>,
    result: Mutex<Option<(Certificate, i16)>>,
}
impl ServerCertVerifier for Capture {
    fn verify_server_cert(
        &self,
        leaf: &CertificateDer<'_>,
        chain: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let validated = self.verifier.verify_server_cert(leaf, chain, name, ocsp, now);
        if let Some(cert) = der(leaf, true) {
            let reason = if cert.not_after < Utc::now() {
                1
            } else if cert.not_before > Utc::now() {
                2
            } else if rustls::server::ParsedCertificate::try_from(leaf)
                .and_then(|parsed| rustls::client::verify_server_name(&parsed, name))
                .is_err()
            {
                3
            } else {
                match &validated {
                    Ok(_) => 0,
                    Err(Error::InvalidCertificate(CertificateError::UnknownIssuer)) => 4,
                    _ => 8,
                }
            };
            *self.result.lock().unwrap() = Some((cert, reason));
            // Complete proof of key possession even for an unknown issuer.
            // The caller still marks this down unless explicitly allowed.
            if reason == 4 {
                return Ok(ServerCertVerified::assertion());
            }
        }
        validated
    }
    fn verify_tls12_signature(
        &self,
        msg: &[u8],
        cert: &CertificateDer<'_>,
        sig: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.verifier.verify_tls12_signature(msg, cert, sig)
    }
    fn verify_tls13_signature(
        &self,
        msg: &[u8],
        cert: &CertificateDer<'_>,
        sig: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.verifier.verify_tls13_signature(msg, cert, sig)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.verifier.supported_verify_schemes()
    }
}
#[allow(deprecated)] // Match the ring provider enabled by this application.
async fn handshake(
    stream: TcpStream,
    name: ServerName<'static>,
    roots: rustls::RootCertStore,
) -> (i16, Option<Certificate>) {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let capture = Arc::new(Capture {
        verifier: WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider.clone())
            .build()
            .unwrap(),
        result: Mutex::default(),
    });
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(capture.clone())
        .with_no_client_auth();
    let connected =
        tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, stream).await.is_ok();
    match capture.result.lock().unwrap().take() {
        Some((cert, reason)) => {
            (if matches!(reason, 0 | 4) && !connected { 8 } else { reason }, Some(cert))
        }
        None => (8, None),
    }
}
async fn probe(host: &str, port: u16) -> (i16, Option<Certificate>) {
    tokio::time::timeout(Duration::from_secs(10), async {
        let Ok(name) = ServerName::try_from(host.to_owned()) else { return (7, None) };
        let Ok(addrs) = lookup_host((host, port)).await else { return (7, None) };
        let addresses: Vec<_> = addrs.collect();
        if addresses.is_empty() {
            return (7, None);
        }
        if addresses.iter().any(|a| !crate::alerts::allowed_address(a.ip())) {
            return (9, None);
        }
        connect(&addresses, name).await
    })
    .await
    .unwrap_or((6, None))
}
async fn connect(
    addresses: &[std::net::SocketAddr],
    name: ServerName<'static>,
) -> (i16, Option<Certificate>) {
    let Ok(stream) = TcpStream::connect(addresses).await else { return (5, None) };
    handshake(
        stream,
        name,
        rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()),
    )
    .await
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Settings {
    enabled: bool,
    paused: bool,
    interval_seconds: i32,
    threshold: i32,
    port: Option<i32>,
    allow_untrusted: bool,
}
pub(crate) async fn configure(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(s): Body<Settings>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.db.begin().await?;
    lock_for_edit(&mut tx, &user, id).await?;
    if !(60..=86400).contains(&s.interval_seconds)
        || !(1..=10).contains(&s.threshold)
        || s.port.is_some_and(|p| !(1..=65535).contains(&p))
    {
        return Err(ApiError::BadRequest(axum::http::StatusCode::BAD_REQUEST));
    }
    let before: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('enabled',enabled,'paused',paused,'interval_seconds',interval_seconds,
            'threshold',threshold,'port',port,'allow_untrusted',allow_untrusted)
         FROM tls_monitors WHERE id=$1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let mut before = before.unwrap_or_else(|| {
        json!({"enabled":false,"paused":false,"interval_seconds":300,"threshold":3,
            "port":null,"allow_untrusted":false})
    });
    sqlx::query(
        "DELETE FROM tls_heartbeats WHERE domain_id=$1 AND EXISTS
        (SELECT 1 FROM tls_monitors WHERE id=$1 AND port IS DISTINCT FROM $2)",
    )
    .bind(id)
    .bind(s.port)
    .execute(&mut *tx)
    .await?;
    let n = sqlx::query(
        "INSERT INTO tls_monitors(id,enabled,paused,interval_seconds,threshold,port,allow_untrusted,next_check)
         SELECT id,$2,$3,$4,$5,$6,$7,now()+random()*interval '15 seconds'
         FROM domain_rows WHERE id=$1 AND kind<>'license'
         ON CONFLICT(id) DO UPDATE SET enabled=$2,paused=$3,interval_seconds=$4,
           threshold=$5,port=$6,allow_untrusted=$7,next_check=excluded.next_check,
           live=CASE WHEN tls_monitors.port IS NOT DISTINCT FROM $6 THEN tls_monitors.live END,
           live_until=CASE WHEN tls_monitors.port IS NOT DISTINCT FROM $6 THEN tls_monitors.live_until END,
           read_at=CASE WHEN tls_monitors.port IS NOT DISTINCT FROM $6 THEN tls_monitors.read_at END,
           healthy=CASE WHEN $2 AND tls_monitors.port IS NOT DISTINCT FROM $6 THEN tls_monitors.healthy END,
           failing_since=CASE WHEN $2 AND tls_monitors.port IS NOT DISTINCT FROM $6 THEN tls_monitors.failing_since END,
           failures=0,lease=NULL",
    )
    .bind(id).bind(s.enabled).bind(s.paused).bind(s.interval_seconds)
    .bind(s.threshold).bind(s.port).bind(s.allow_untrusted)
    .execute(&mut *tx).await?;
    if n.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    sync(&mut tx, id).await?;
    let mut after = json!(s);
    if before != after {
        let name: String = sqlx::query_scalar("SELECT name FROM domains WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        let name = state.cipher.decrypt_text(&format!("domains.name:{id}"), &name)?;
        before["name"] = json!(name);
        after["name"] = json!(name);
        audit::record(
            &state.cipher,
            &mut tx,
            Some(&user),
            "update_monitor",
            "domain",
            id,
            json!({ "before": before, "after": after }),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!(s)))
}
pub(crate) async fn check_now(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.db.begin().await?;
    lock_for_edit(&mut tx, &user, id).await?;
    let running: Option<bool> =
        sqlx::query_scalar("SELECT enabled AND NOT paused FROM tls_monitors WHERE id=$1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    if running != Some(true) {
        return Err(ApiError::invalid(
            "monitor",
            "Giám sát đang tắt hoặc tạm dừng. Hãy bật lại rồi kiểm tra.",
        ));
    }
    let n = sqlx::query(
        "UPDATE tls_monitors SET requested=now(),next_check=now()
         WHERE id=$1 AND enabled AND NOT paused
           AND (requested IS NULL OR requested<now()-interval '1 minute')
           AND (lease_until IS NULL OR lease_until<now())",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if n.rows_affected() == 0 {
        return Err(ApiError::TooManyRequests);
    }
    tx.commit().await?;
    Ok(Json(json!({})))
}

pub(crate) async fn details(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let mut row: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',r.id,'enabled',coalesce(m.enabled,false),'paused',coalesce(m.paused,false),
            'port',m.port,'threshold',coalesce(m.threshold,3),
            'interval_seconds',coalesce(m.interval_seconds,300),
            'allow_untrusted',coalesce(m.allow_untrusted,false),
            'live',m.live,'healthy',m.healthy,'failures',m.failures,
            'beats',ARRAY(SELECT to_jsonb(h) FROM (
                SELECT checked_at,ok,latency,reason FROM tls_heartbeats
                WHERE domain_id=r.id ORDER BY checked_at DESC LIMIT 48) h),
            'events',ARRAY(SELECT to_jsonb(e) FROM (
                SELECT id,occurred_at,event,reason,since FROM tls_events
                WHERE domain_id=r.id ORDER BY occurred_at DESC LIMIT 10) e),
            'uptime',(SELECT jsonb_build_array(
                avg(ok::int) FILTER(WHERE checked_at>now()-interval '24 hours'),avg(ok::int))
                FROM tls_heartbeats WHERE domain_id=r.id AND checked_at>now()-interval '30 days'))
         FROM domain_rows r LEFT JOIN tls_monitors m ON m.id=r.id
         WHERE r.id=$1 AND r.kind<>'license' AND ($2 OR r.project_id IS NULL OR
           r.project_id IN (SELECT project_id FROM project_members WHERE user_id=$3))",
    )
    .bind(id)
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_one(&state.db)
    .await?;
    row = state.cipher.open_record("tls_monitors", row)?;
    Ok(Json(row))
}

#[derive(sqlx::FromRow)]
struct Job {
    id: Uuid,
    name: String,
    port: i32,
    allow_untrusted: bool,
    threshold: i32,
    healthy: Option<bool>,
    failures: i32,
    live: Option<Value>,
    failing_since: Option<DateTime<Utc>>,
}
fn health(previous: Option<bool>, failures: i32, threshold: i32, ok: bool) -> (Option<bool>, i32) {
    if ok {
        (Some(true), 0)
    } else {
        let count = (failures + 1).min(threshold);
        (if count >= threshold { Some(false) } else { previous }, count)
    }
}
async fn work(state: &AppState) -> ApiResult<bool> {
    let token = Uuid::now_v7();
    // Atomically claim one job. The token fences late results after expiry or reconfiguration.
    let Some(job) = sqlx::query_as::<_, Job>(
        "WITH due AS (
           SELECT m.id,r.name,coalesce(m.port,r.port,443) AS endpoint
           FROM tls_monitors m JOIN domain_rows r ON r.id=m.id
           WHERE r.kind<>'license' AND m.enabled AND NOT m.paused AND m.next_check<=now()
             AND (m.lease_until IS NULL OR m.lease_until<now())
           ORDER BY m.next_check LIMIT 1 FOR UPDATE OF m SKIP LOCKED
         )
         UPDATE tls_monitors m SET lease=$1,lease_until=now()+interval '30 seconds'
         FROM due WHERE m.id=due.id RETURNING m.id,due.name,due.endpoint AS port,
              m.allow_untrusted,m.threshold,m.healthy,m.failures,m.live,m.failing_since",
    )
    .bind(token)
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(false);
    };
    let id = job.id;
    let host = state.cipher.decrypt_text(&format!("domains.name:{id}"), &job.name)?;
    let started = Instant::now();
    let (reason, cert) = probe(&host, job.port as u16).await;
    let latency = started.elapsed().as_millis() as i32;
    persist(state, job, token, reason, cert, latency).await?;
    Ok(true)
}

async fn persist(
    state: &AppState,
    job: Job,
    token: Uuid,
    reason: i16,
    cert: Option<Certificate>,
    latency: i32,
) -> ApiResult<()> {
    let id = job.id;
    let ok = reason == 0 || (reason == 4 && job.allow_untrusted);
    let (healthy, failures) = health(job.healthy, job.failures, job.threshold, ok);
    let mut tx = state.db.begin().await?;
    if sqlx::query_scalar::<_, Uuid>(
        "SELECT d.id FROM domains d JOIN domain_rows r ON r.id=d.id WHERE d.id=$1 FOR UPDATE OF d",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .is_none()
    {
        return Ok(());
    }
    let ctx = format!("tls_monitors.live:{id}");
    let now: DateTime<Utc> = sqlx::query_scalar("SELECT now()").fetch_one(&mut *tx).await?;
    let since = job.failing_since.unwrap_or(now);
    let live = cert.as_ref().map(|c| state.cipher.encrypt_json(&ctx, &json!(c))).transpose()?;
    let n = sqlx::query(
        "UPDATE tls_monitors SET lease=NULL,lease_until=NULL,
            next_check=now()+interval_seconds*interval '1 second',healthy=$3,failures=$4,
            live=coalesce($5,live),live_until=coalesce($6,live_until),
            read_at=CASE WHEN $5 IS NULL THEN read_at ELSE now() END,failing_since=$7
         WHERE id=$1 AND lease=$2",
    )
    .bind(id)
    .bind(token)
    .bind(healthy)
    .bind(failures)
    .bind(live)
    .bind(cert.as_ref().map(|c| c.not_after.date_naive()))
    .bind((!ok).then_some(since))
    .execute(&mut *tx)
    .await?;
    if n.rows_affected() == 0 {
        return Ok(());
    }
    sqlx::query("INSERT INTO tls_heartbeats(domain_id,ok,latency,reason) VALUES($1,$2,$3,$4)")
        .bind(id)
        .bind(ok)
        .bind(latency)
        .bind(reason)
        .execute(&mut *tx)
        .await?;
    let mut events = vec![];
    // Down counts from an unknown state too: someone just enabled a monitor for a broken site.
    if healthy == Some(false) && job.healthy != healthy {
        events.push(notices::DOWN);
    } else if job.healthy == Some(false) && healthy == Some(true) {
        events.push(notices::RECOVERED);
    }
    if let (Some(old), Some(new)) = (job.live, cert)
        && state.cipher.decrypt_json(&ctx, &old)?["fingerprint"] != new.fingerprint
    {
        events.push(3)
    }
    for event in events {
        sqlx::query(
            "INSERT INTO tls_events(id,domain_id,event,reason,since,down_id)
             VALUES($1,$2,$3,CASE WHEN $3=1 THEN $4 END,CASE WHEN $3<3 THEN $5 END,CASE WHEN $3=2 THEN
               (SELECT id FROM tls_events WHERE domain_id=$2 AND event=1 ORDER BY occurred_at DESC LIMIT 1) END)",
        )
        .bind(Uuid::now_v7())
        .bind(id)
        .bind(event)
        .bind(reason)
        .bind(since)
        .execute(&mut *tx)
        .await?;
    }
    sync(&mut tx, id).await?;
    tx.commit().await?;
    Ok(())
}
async fn prune(db: &sqlx::PgPool) -> ApiResult<()> {
    sqlx::query("DELETE FROM tls_heartbeats WHERE checked_at<now()-interval '30 days'")
        .execute(db)
        .await?;
    notices::prune(db).await
}
pub async fn run(state: AppState) {
    for i in 0..4 {
        let state = state.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(i * 500)).await;
            loop {
                let delay = match work(&state).await {
                    Ok(true) => 250,
                    Ok(false) => 3000,
                    Err(_) => {
                        tracing::warn!("TLS monitor check failed to persist");
                        5000
                    }
                };
                tokio::time::sleep(Duration::from_millis(delay)).await;
            }
        });
    }
    let db = state.db.clone();
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(20));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            if sync_stale(&db).await.is_err() {
                tracing::warn!("TLS expiry sync failed");
            }
            if notices::plan(&db).await.is_err() {
                tracing::warn!("TLS notices could not be planned");
            }
        }
    });
    let mut cleanup = tokio::time::interval(Duration::from_secs(3600));
    loop {
        tokio::select! {
            _ = cleanup.tick() => {
                if prune(&state.db).await.is_err() {
                    tracing::warn!("TLS heartbeat cleanup failed");
                }
            },
            _ = tokio::time::sleep(Duration::from_millis(100)) => {
                if !matches!(backfill(&state).await, Ok(true)) {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rcgen::{CertificateParams, KeyPair, date_time_ymd};
    use tokio::net::TcpListener;
    fn make(year: i32) -> (rcgen::Certificate, KeyPair) {
        let key = KeyPair::generate().unwrap();
        let mut params =
            CertificateParams::new(vec!["sample.test".into(), "*.sample.test".into()]).unwrap();
        params.not_after = date_time_ymd(year, 1, 1);
        (params.self_signed(&key).unwrap(), key)
    }
    #[test]
    fn files() {
        let (leaf, key) = make(2050);
        let mut params = CertificateParams::default();
        params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        let ca = params.self_signed(&key).unwrap();
        let expected = parse(leaf.der()).unwrap();
        assert_eq!(expected.sans, ["sample.test", "*.sample.test"]);
        for pem in [leaf.pem(), ca.pem() + &leaf.pem(), key.serialize_pem() + &leaf.pem()] {
            let c = parse(pem.as_bytes()).unwrap();
            assert_eq!(expected.fingerprint, c.fingerprint);
            assert!(!json!(c).to_string().contains("PRIVATE KEY"));
        }
        // `openssl req -x509` marks a self-signed certificate as a CA; the hosts it names tell it apart.
        let mut params = CertificateParams::new(vec!["sample.test".into()]).unwrap();
        params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        let own = params.self_signed(&key).unwrap();
        assert_eq!(parse(own.pem().as_bytes()).unwrap().sans, ["sample.test"]);
        assert!(parse(ca.pem().as_bytes()).is_none());
        assert!(parse(key.serialize_pem().as_bytes()).is_none());
        assert!(
            parse(b"-----BEGIN CERTIFICATE-----\ninvalid\n-----END CERTIFICATE-----").is_none()
        );
        assert!(parse(b"\x30\xff").is_none());
    }
    #[tokio::test]
    #[allow(deprecated)]
    async fn local_tls() {
        for (host, year, trusted, reason) in [
            ("sample.test", 2050, true, 0),
            ("sample.test", 2001, true, 1),
            ("wrong.test", 2050, true, 3),
            ("sample.test", 2050, false, 4),
        ] {
            let (cert, key) = make(year);
            let mut roots =
                rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            if trusted {
                roots.add(cert.der().clone()).unwrap()
            }
            let server = rustls::ServerConfig::builder_with_provider(Arc::new(
                rustls::crypto::ring::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![cert.der().clone()],
                rustls::pki_types::PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
            )
            .unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let task = tokio::spawn(async move {
                let (stream, _) = listener.accept().await.unwrap();
                let _ = tokio_rustls::TlsAcceptor::from(Arc::new(server)).accept(stream).await;
            });
            let (actual, read) = handshake(
                TcpStream::connect(address).await.unwrap(),
                ServerName::try_from(host).unwrap(),
                roots,
            )
            .await;
            assert_eq!(actual, reason);
            assert!(read.is_some());
            task.await.unwrap();
        }
    }
    #[tokio::test]
    async fn address_and_connection_errors() {
        for host in ["127.0.0.1", "::1", "169.254.1.1", "0.0.0.0"] {
            assert_eq!(probe(host, 443).await.0, 9)
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addresses = [listener.local_addr().unwrap()];
        let name = ServerName::try_from("sample.test").unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(100), connect(&addresses, name.clone()))
                .await
                .is_err()
        );
        drop(listener);
        assert_eq!(connect(&addresses, name).await.0, 5);
    }
    #[test]
    fn retries() {
        assert_eq!(health(Some(true), 1, 3, false), (Some(true), 2));
        assert_eq!(health(Some(true), 2, 3, false), (Some(false), 3));
        assert_eq!(health(Some(false), 3, 3, true), (Some(true), 0));
    }
    #[sqlx::test]
    async fn backfill_and_live_precedence(db: sqlx::PgPool) {
        let state = AppState {
            db: db.clone(),
            cipher: crate::crypto::Cipher::from_hex(&"07".repeat(32)).unwrap(),
            secure_cookies: true,
            trust_proxy: false,
            require_two_factor: crate::TwoFactorPolicy::Optional,
            backup: None,
        };
        let id = Uuid::now_v7();
        let file = Uuid::now_v7();
        sqlx::query("INSERT INTO domains(id,name,kind,manual_expiry) VALUES($1,'sample','ssl','2030-01-01')").bind(id).execute(&db).await.unwrap();
        let data = state.cipher.encrypt(&cert_context(file), make(2040).0.der()).unwrap();
        sqlx::query("INSERT INTO domain_files(id,domain_id,name,size,data,uploaded_by) VALUES($1,$2,'test',1,$3,'admin')")
            .bind(file).bind(id).bind(data).execute(&db).await.unwrap();
        assert!(backfill(&state).await.unwrap());
        assert!(!backfill(&state).await.unwrap());
        let expiry = async || {
            sqlx::query_scalar::<_, String>("SELECT expires_on::text FROM domains")
                .fetch_one(&db)
                .await
                .unwrap()
        };
        assert_eq!(expiry().await, "2040-01-01");
        sqlx::query("INSERT INTO tls_monitors(id,enabled,healthy) VALUES($1,true,false)")
            .bind(id)
            .execute(&db)
            .await
            .unwrap();
        for year in [2050, 2060] {
            let token = Uuid::now_v7();
            let job=sqlx::query_as::<_,Job>("UPDATE tls_monitors SET lease=$1 RETURNING id,'sample'::text AS name,443 AS port,allow_untrusted,threshold,healthy,failures,live,failing_since")
                .bind(token).fetch_one(&db).await.unwrap();
            persist(&state, job, token, 0, parse(make(year).0.der()), 15).await.unwrap();
            assert_eq!(expiry().await, format!("{year}-01-01"));
        }
        let events = sqlx::query_scalar::<_, i16>("SELECT event FROM tls_events ORDER BY event")
            .fetch_all(&db)
            .await
            .unwrap();
        assert_eq!(events, [2, 3]);
    }

    fn state(db: &sqlx::PgPool) -> AppState {
        AppState {
            db: db.clone(),
            cipher: crate::crypto::Cipher::from_hex(&"07".repeat(32)).unwrap(),
            secure_cookies: true,
            trust_proxy: false,
            require_two_factor: crate::TwoFactorPolicy::Optional,
            backup: None,
        }
    }
    async fn ssl_record(db: &sqlx::PgPool, manual: &str) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query("INSERT INTO domains(id,name,kind,manual_expiry,expires_on) VALUES($1,'sample','ssl',$2::text::date,$2::text::date)")
            .bind(id).bind(manual).execute(db).await.unwrap();
        id
    }
    async fn add_file(state: &AppState, domain: Uuid, data: Vec<u8>) -> Uuid {
        let id = Uuid::now_v7();
        sqlx::query("INSERT INTO domain_files(id,domain_id,name,size,data,uploaded_by) VALUES($1,$2,'test',1,$3,'admin')")
            .bind(id).bind(domain).bind(data).execute(&state.db).await.unwrap();
        id
    }

    #[sqlx::test]
    async fn choice_follows_time_and_latest_file(db: sqlx::PgPool) {
        let state = state(&db);
        let id = ssl_record(&db, "2031-01-01").await;
        // The older certificate is uploaded after the newer one.
        for year in [2040, 2030] {
            let pem = make(year).0.pem();
            let file = add_file(&state, id, vec![1]).await;
            let mut tx = db.begin().await.unwrap();
            attach(&state, &mut tx, id, file, pem.as_bytes()).await.unwrap();
            tx.commit().await.unwrap();
        }
        let chosen = async || {
            sync_stale(&db).await.unwrap();
            sqlx::query_as::<_, (Option<String>, Option<String>)>(
                "SELECT d.expires_on::text,r.cert_source FROM domains d JOIN domain_rows r USING(id)",
            )
            .fetch_one(&db)
            .await
            .unwrap()
        };
        let is = |date: &str, source: Option<&str>| (Some(date.into()), source.map(str::to_owned));
        assert_eq!(chosen().await, is("2040-01-01", Some("file")));
        sqlx::query("INSERT INTO tls_monitors(id,enabled,live_until,read_at) VALUES($1,true,'2050-01-01',now())")
            .bind(id).execute(&db).await.unwrap();
        assert_eq!(chosen().await, is("2050-01-01", Some("live")));
        for (change, date, source) in [
            // Nothing but time passes: two days for short intervals, three intervals for long ones.
            ("read_at=now()-interval '47 hours'", "2050-01-01", "live"),
            ("read_at=now()-interval '49 hours'", "2040-01-01", "file"),
            ("interval_seconds=86400", "2050-01-01", "live"),
            ("read_at=now()-interval '73 hours'", "2040-01-01", "file"),
            ("read_at=now()", "2050-01-01", "live"),
            ("paused=true", "2040-01-01", "file"),
            ("paused=false", "2050-01-01", "live"),
            ("enabled=false", "2040-01-01", "file"),
        ] {
            sqlx::query(sqlx::AssertSqlSafe(format!("UPDATE tls_monitors SET {change}")))
                .execute(&db)
                .await
                .unwrap();
            assert_eq!(chosen().await, is(date, Some(source)), "{change}");
        }
        // Without a file an unreachable host keeps its last known date while it is monitored.
        sqlx::query("DELETE FROM domain_files").execute(&db).await.unwrap();
        assert_eq!(chosen().await, is("2031-01-01", None));
        sqlx::query("UPDATE tls_monitors SET enabled=true,read_at=now()-interval '9 days'")
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(chosen().await, is("2050-01-01", Some("stale")));
    }

    #[sqlx::test]
    async fn backfill_passes_an_unreadable_file(db: sqlx::PgPool) {
        let state = state(&db);
        let id = ssl_record(&db, "2031-01-01").await;
        let broken = add_file(&state, id, vec![9; 40]).await;
        let good = add_file(&state, id, vec![1]).await;
        let data = state.cipher.encrypt(&cert_context(good), make(2040).0.der()).unwrap();
        sqlx::query("UPDATE domain_files SET data=$2 WHERE id=$1")
            .bind(good)
            .bind(data)
            .execute(&db)
            .await
            .unwrap();
        assert!(backfill(&state).await.unwrap());
        assert!(backfill(&state).await.unwrap());
        assert!(!backfill(&state).await.unwrap());
        let rows: Vec<(Uuid, bool, bool)> =
            sqlx::query_as("SELECT id,parsed,cert_until IS NOT NULL FROM domain_files ORDER BY id")
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(rows, [(broken, true, false), (good, true, true)]);
    }

    #[sqlx::test]
    async fn outages_are_recorded_with_their_start(db: sqlx::PgPool) {
        let state = state(&db);
        let id = ssl_record(&db, "2031-01-01").await;
        sqlx::query("INSERT INTO tls_monitors(id,enabled,threshold) VALUES($1,true,2)")
            .bind(id)
            .execute(&db)
            .await
            .unwrap();
        for reason in [5, 6, 6, 0, 0] {
            let token = Uuid::now_v7();
            let job = sqlx::query_as::<_,Job>("UPDATE tls_monitors SET lease=$1 RETURNING id,'sample'::text AS name,443 AS port,allow_untrusted,threshold,healthy,failures,live,failing_since")
                .bind(token).fetch_one(&db).await.unwrap();
            persist(&state, job, token, reason, None, 15).await.unwrap();
        }
        // A site that is already broken when monitoring starts counts as an outage too.
        type Row = (i16, Option<i16>, bool, bool);
        let events: Vec<Row> = sqlx::query_as(
            "SELECT e.event,e.reason,e.since=(SELECT min(checked_at) FROM tls_heartbeats)
                 OR e.since<=(SELECT min(checked_at) FROM tls_heartbeats),
                 e.down_id IS NOT DISTINCT FROM CASE WHEN event=2 THEN (SELECT id FROM tls_events WHERE event=1) END
             FROM tls_events e ORDER BY occurred_at",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(events, [(1, Some(6), true, true), (2, None, true, true)]);
        sqlx::query("UPDATE tls_events SET occurred_at=now()-interval '91 days' WHERE event=1")
            .execute(&db)
            .await
            .unwrap();
        prune(&db).await.unwrap();
        let left: Vec<i16> =
            sqlx::query_scalar("SELECT event FROM tls_events").fetch_all(&db).await.unwrap();
        assert_eq!(left, [2]);
    }

    #[sqlx::test]
    async fn worker(db: sqlx::PgPool) {
        let state = AppState {
            db: db.clone(),
            cipher: crate::crypto::Cipher::from_hex(&"07".repeat(32)).unwrap(),
            secure_cookies: true,
            trust_proxy: false,
            require_two_factor: crate::TwoFactorPolicy::Optional,
            backup: None,
        };
        let id = Uuid::now_v7();
        let project = Uuid::now_v7();
        sqlx::query("INSERT INTO projects(id,code,name,deleted_at) VALUES($1,'code','name',now())")
            .bind(project)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO domains(id,project_id,name) VALUES($1,$2,$3)")
            .bind(id)
            .bind(project)
            .bind(state.cipher.encrypt_text(&format!("domains.name:{id}"), "127.0.0.1").unwrap())
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO tls_monitors(id,enabled,healthy,threshold,next_check) VALUES($1,true,true,1,now())").bind(id).execute(&db).await.unwrap();
        assert!(!work(&state).await.unwrap());
        sqlx::query("UPDATE projects SET deleted_at=NULL").execute(&db).await.unwrap();
        let (a, b) = tokio::join!(work(&state), work(&state));
        assert_ne!(a.unwrap(), b.unwrap());
        assert_eq!(
            sqlx::query_scalar::<_, i16>("SELECT event FROM tls_events")
                .fetch_one(&db)
                .await
                .unwrap(),
            1
        );
        sqlx::query("INSERT INTO tls_heartbeats VALUES($1,now()-interval '31 days',true,1,0)")
            .bind(id)
            .execute(&db)
            .await
            .unwrap();
        prune(&db).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM tls_heartbeats")
                .fetch_one(&db)
                .await
                .unwrap(),
            1
        );
    }
}
