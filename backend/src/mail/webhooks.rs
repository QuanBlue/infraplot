//! Webhook retries and scheduling run independently of mailbox delivery.
use super::{events::domain_path, sender, site_link};
use crate::{
    AppState,
    alerts::webhook,
    error::ApiResult,
    monitor::notices::{self, DOWN, RECOVERED},
};
use chrono::{NaiveDate, Utc};
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct Delivery {
    id: i64,
    kind: String,
    resource: Uuid,
    deadline: Option<NaiveDate>,
    notice_id: Option<Uuid>,
    attempts: i32,
    lease_until: chrono::DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct Record {
    record_type: String,
    name: String,
    project_id: Option<Uuid>,
    seq: Option<i32>,
}

async fn link(state: &AppState, path: &str) -> Option<String> {
    let row = sender(state, None).await.ok().flatten()?;
    site_link(&row.config(&state.cipher).ok()?, path)
}

pub(crate) async fn notice_payload(state: &AppState, id: Uuid) -> ApiResult<Option<Value>> {
    let Some(notice) = notices::load(state, id).await? else { return Ok(None) };
    // A recovery makes no sense to someone who never heard of the outage.
    if notice.kind == RECOVERED
        && !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM webhook_deliveries WHERE notice_id=$1 AND delivered_at IS NOT NULL)",
        )
        .bind(notice.down)
        .fetch_one(&state.db)
        .await?
    {
        return Ok(None);
    }
    let count = notice.items.len();
    let (kind, title) = match notice.kind {
        DOWN if count > 1 => ("tls_down", format!("{count} domains down at the same time")),
        DOWN => ("tls_down", "Domain down".into()),
        RECOVERED if count > 1 => ("tls_recovered", format!("{count} domains recovered")),
        RECOVERED => ("tls_recovered", "Domain recovered".into()),
        _ => ("cert_changed", "TLS certificate changed".into()),
    };
    let records: Vec<_> = notice
        .items
        .iter()
        .map(|item| {
            let mut record = json!({"type":item.kind,"id":item.domain,"name":item.name,
                "project_id":item.project,"occurred_at":item.occurred_at});
            if notice.kind != 3 {
                let (code, _, words) = notices::reason(item.reason, item.status);
                record["since"] = json!(item.since);
                record["reason"] = json!(code);
                record["message"] = json!(words);
                if let Some(status) = item.status {
                    record["http_status"] = json!(status);
                }
            }
            if notice.kind == RECOVERED {
                record["down_seconds"] = json!(item.seconds());
            }
            record
        })
        .collect();
    let first = &notice.items[0];
    let time = |at: chrono::DateTime<Utc>| at.format("%Y-%m-%d %H:%M UTC").to_string();
    let text = if count > 1 {
        let mut names: Vec<_> = notice.items.iter().take(20).map(|i| i.name.as_str()).collect();
        let more = format!("and {} more", count.saturating_sub(20));
        if count > 20 {
            names.push(&more);
        }
        let hint = if notice.kind == DOWN {
            " · possible cause: InfraPlot's own network or shared infrastructure"
        } else {
            ""
        };
        format!("{title} · {}{hint}", names.join(", "))
    } else {
        let detail = match notice.kind {
            DOWN => {
                format!(
                    "{} · since {}",
                    notices::reason(first.reason, first.status).2,
                    time(first.since)
                )
            }
            RECOVERED => format!(
                "was down for {} minutes, since {}",
                (first.seconds() + 59) / 60,
                time(first.since)
            ),
            _ => time(first.occurred_at),
        };
        format!("{title} · {} · {detail}", first.name)
    };
    let single = count == 1;
    let path = if single { domain_path(first.domain) } else { "/domains".into() };
    Ok(Some(json!({
        "kind":kind, "event_id":id, "title":title, "text":text,
        "record":single.then(|| json!({"type":first.kind,"id":first.domain,"name":first.name})),
        "records":records, "project_id":if single { first.project } else { None },
        "deadline":null, "link":link(state, &path).await, "sent_at":Utc::now()
    })))
}

async fn payload(state: &AppState, event: &Delivery) -> ApiResult<Option<Value>> {
    if let Some(id) = event.notice_id {
        return notice_payload(state, id).await;
    }
    let Some(deadline) = event.deadline else { return Ok(None) };
    let Some(record) = sqlx::query_as::<_, Record>(
        "SELECT record_type,name,project_id,seq FROM alert_deadlines
         WHERE kind=$1 AND resource=$2 AND deadline=$3",
    )
    .bind(&event.kind)
    .bind(event.resource)
    .bind(deadline)
    .fetch_optional(&state.db)
    .await?
    else {
        return Ok(None);
    };
    let id = event.resource;
    let (label, path, name) = match record.record_type.as_str() {
        "domain" | "ssl" => (
            if event.kind.starts_with("cert_") {
                "TLS certificate"
            } else if record.record_type == "ssl" {
                "SSL certificate"
            } else {
                "Domain"
            },
            domain_path(id),
            state.cipher.decrypt_text(&format!("domains.name:{id}"), &record.name)?,
        ),
        "asset" => (
            "Asset warranty",
            "/assets".into(),
            state.cipher.decrypt_text(&format!("assets.tag:{id}"), &record.name)?,
        ),
        "vulnerability" => {
            let (Some(pid), Some(seq)) = (record.project_id, record.seq) else { return Ok(None) };
            let code = state.cipher.decrypt_text(&format!("projects.code:{pid}"), &record.name)?;
            ("Vulnerability SLA", "/vulnerabilities".into(), format!("{code}-V-{seq:03}"))
        }
        _ => return Ok(None),
    };
    let link = link(state, &path).await;
    let when = if event.kind.ends_with("_soon") { "due soon" } else { "due" };
    let title = format!("{label} {when}");
    Ok(Some(json!({
        "kind":event.kind, "event_id":null, "title":title, "record":{"type":record.record_type,"id":id,"name":name},
        "project_id":record.project_id, "deadline":deadline, "link":link, "sent_at":Utc::now(),
        "text":format!("{title} · {name} · {deadline}")
    })))
}

async fn schedule(state: &AppState) -> ApiResult<()> {
    sqlx::query("DELETE FROM webhook_deliveries WHERE deadline<current_date-7")
        .execute(&state.db)
        .await?;
    sqlx::query(
        "INSERT INTO webhook_deliveries(kind,resource,deadline)
        SELECT kind,resource,deadline FROM alert_deadlines
        WHERE EXISTS (SELECT FROM alert_settings WHERE id=1 AND enabled AND webhook_enabled)
        ON CONFLICT DO NOTHING",
    )
    .execute(&state.db)
    .await?;
    sqlx::query(
        "INSERT INTO webhook_deliveries(kind,resource,notice_id)
        SELECT CASE kind WHEN 1 THEN 'tls_down' WHEN 2 THEN 'tls_recovered' ELSE 'cert_changed' END,id,id
        FROM tls_notices WHERE occurred_at>now()-interval '24 hours'
          AND EXISTS (SELECT FROM alert_settings WHERE id=1 AND enabled AND webhook_enabled)
        ON CONFLICT DO NOTHING",
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

// Seven waits between eight attempts, spanning just over 24 hours.
const RETRY_MINUTES: [i32; 7] = [1, 5, 15, 60, 180, 480, 720];
const MAX_ATTEMPTS: i32 = RETRY_MINUTES.len() as i32 + 1;

enum Outcome {
    Delivered,
    Invalid,
    Disabled,
    Failed,
}

async fn deliver(state: &AppState, event: &Delivery) -> ApiResult<Outcome> {
    let Some(body) = payload(state, event).await? else { return Ok(Outcome::Invalid) };
    let target: Option<String> = sqlx::query_scalar(
        "SELECT webhook_url FROM alert_settings WHERE id=1 AND enabled AND webhook_enabled",
    )
    .fetch_optional(&state.db)
    .await?;
    let Some(target) = target else { return Ok(Outcome::Disabled) };
    let url = state.cipher.decrypt_text("alert_settings.webhook_url:1", &target)?;
    if let Err(reason) = webhook::send(&url, body).await {
        tracing::warn!(delivery=event.id,%reason,"webhook delivery failed");
        return Ok(Outcome::Failed);
    }
    Ok(Outcome::Delivered)
}

async fn claim(state: &AppState) -> ApiResult<Option<Delivery>> {
    Ok(sqlx::query_as(
        "UPDATE webhook_deliveries SET attempts=attempts+1, lease_until=now()+interval '5 minutes'
         WHERE id=(SELECT id FROM webhook_deliveries w
           WHERE NOT finished AND attempts<$1 AND next_try<=now()
           AND (lease_until IS NULL OR lease_until<=now())
           AND EXISTS (SELECT FROM alert_settings WHERE id=1 AND enabled AND webhook_enabled)
           -- A recovery waits until its outage message is settled.
           AND NOT EXISTS (SELECT FROM tls_notices n JOIN webhook_deliveries d ON d.notice_id=n.down_id
             WHERE n.id=w.notice_id AND NOT d.finished)
           ORDER BY next_try,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *",
    )
    .bind(MAX_ATTEMPTS)
    .fetch_optional(&state.db)
    .await?)
}

async fn finish(state: &AppState, event: &Delivery, outcome: Outcome) -> ApiResult<()> {
    // A settings reset may have zeroed attempts during this lease. Honor a
    // successful POST, but keep the fresh retry budget on failure.
    let delay = match outcome {
        Outcome::Failed => RETRY_MINUTES.get(event.attempts as usize - 1).copied(),
        _ => None,
    };
    sqlx::query(
        "UPDATE webhook_deliveries SET lease_until=NULL,
           delivered_at=CASE WHEN $3 THEN now() END,
           finished=$3 OR $4 OR (attempts=$2 AND NOT paused AND $6::int IS NULL),
           attempts=CASE WHEN (paused OR $4) AND attempts=$2 THEN attempts-1 ELSE attempts END,
           next_try=CASE WHEN attempts=$2 AND NOT paused AND $6 IS NOT NULL
                     THEN now()+interval '1 minute'*$6 ELSE next_try END
         FROM (SELECT $5 OR NOT (enabled AND webhook_enabled) AS paused FROM alert_settings WHERE id=1) settings
         WHERE webhook_deliveries.id=$1 AND lease_until=$7 AND (attempts=$2 OR attempts=0)")
        .bind(event.id).bind(event.attempts)
        .bind(matches!(outcome,Outcome::Delivered)).bind(matches!(outcome,Outcome::Invalid))
        .bind(matches!(outcome,Outcome::Disabled)).bind(delay).bind(event.lease_until)
        .execute(&state.db).await?;
    Ok(())
}

async fn tick(state: &AppState) -> ApiResult<()> {
    schedule(state).await?;
    for _ in 0..50 {
        let Some(event) = claim(state).await? else { break };
        let outcome = deliver(state, &event).await.unwrap_or_else(|_| {
            tracing::warn!(delivery = event.id, "could not prepare webhook");
            Outcome::Failed
        });
        finish(state, &event, outcome).await?;
    }
    Ok(())
}

pub(super) async fn run(state: &AppState) {
    let mut timer = tokio::time::interval(Duration::from_secs(60));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        timer.tick().await;
        if tick(state).await.is_err() {
            tracing::warn!("webhook worker failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TwoFactorPolicy;
    use crate::common::{App, id};
    use axum::{
        Json, Router,
        http::{StatusCode, Uri},
        routing::post,
    };
    use sqlx::PgPool;
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    #[sqlx::test]
    async fn webhook_delivery(db: PgPool) {
        let (app, state) = setup(db.clone());
        let admin = app.admin().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://{addr}/hooks/alerts?token=secret");
        let received = Arc::new(Mutex::new(Vec::new()));
        let messages = received.clone();
        let receiver =
            Router::new().fallback(post(move |uri: Uri, Json(body): Json<Value>| async move {
                let mut log = messages.lock().unwrap();
                log.push((uri, body));
                let status = match log.len() {
                    1 => StatusCode::INTERNAL_SERVER_ERROR,
                    3 => StatusCode::TEMPORARY_REDIRECT,
                    4 => StatusCode::BAD_GATEWAY,
                    _ => StatusCode::NO_CONTENT,
                };
                (status, [("location", format!("http://{addr}/redirect"))])
            }));
        let server = tokio::spawn(async move { axum::serve(listener, receiver).await.unwrap() });
        assert_eq!(webhook::send(&url, json!({})).await.unwrap_err(), "blocked address");
        let today: NaiveDate =
            sqlx::query_scalar("SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date")
                .fetch_one(&db)
                .await
                .unwrap();
        let project = app.project(&admin, "HOOK").await;
        let domain = app
            .call(
                &admin,
                "POST",
                "/domains",
                json!({"kind":"ssl","name":"example.org",
            "project_id":id(&project),"expires_on":today}),
            )
            .await
            .expect(StatusCode::CREATED);
        let scenario = async {
            for (enabled, webhook_enabled) in [(false, true), (true, false), (true, true)] {
                app.call(&admin,"PUT","/settings/alerts",json!({"enabled":enabled,"webhook_enabled":webhook_enabled,
                    "webhook_url":url,"warn_days":30,"smtp_enabled":false,"smtp_host":"","smtp_port":25,
                    "smtp_from":"","smtp_to":""})).await.expect(StatusCode::OK);
                if !enabled || !webhook_enabled {
                    tick(&state).await.unwrap();
                    assert!(received.lock().unwrap().is_empty());
                }
            }
            tokio::try_join!(tick(&state), tick(&state)).unwrap();
            tick(&state).await.unwrap();
            {
                let log = received.lock().unwrap();
                assert_eq!(log.len(), 1);
                let (uri, body) = &log[0];
                assert_eq!(uri, "/hooks/alerts?token=secret");
                assert_eq!(body["kind"], "domain_due");
                assert_eq!(body["record"]["name"], "example.org");
                assert_eq!(body["record"]["id"], id(&domain));
                assert_eq!(body["project_id"], id(&project));
                assert!(body["link"].is_null());
                assert!(!body.to_string().contains("secret"));
            }
            sqlx::query("UPDATE webhook_deliveries SET next_try=now()").execute(&db).await.unwrap();
            tick(&state).await.unwrap();
            sqlx::query("UPDATE webhook_deliveries SET next_try=now()").execute(&db).await.unwrap();
            tick(&state).await.unwrap();
            assert_eq!(received.lock().unwrap().len(), 2);
            for (status, ok) in [("307", false), ("502", false), ("204", true)] {
                let result = app
                    .call(&admin, "POST", "/settings/alerts/test", Value::Null)
                    .await
                    .expect(StatusCode::OK);
                assert_eq!(result["ok"], ok, "{result}");
                assert!(result["message"].as_str().unwrap().contains(status), "{result}");
                assert!(!result.to_string().contains("secret"));
            }
            assert_eq!(received.lock().unwrap().len(), 5);
            assert_eq!(received.lock().unwrap()[2].1["kind"], "test");

            let other = app.project(&admin, "OTHER").await;
            app.call(
                &admin,
                "POST",
                "/vulnerabilities",
                json!({"project_id":id(&other),
                "title":"Finding","due_date":today}),
            )
            .await
            .expect(StatusCode::CREATED);
            sqlx::query("UPDATE domains SET expires_on=expires_on+1").execute(&db).await.unwrap();
            schedule(&state).await.unwrap();
            let queued: i64 =
                sqlx::query_scalar("SELECT count(*) FROM webhook_deliveries WHERE NOT finished")
                    .fetch_one(&db)
                    .await
                    .unwrap();
            assert_eq!(queued, 1, "the certificate only, not the vulnerability");
            sqlx::query("UPDATE projects SET deleted_at=now() WHERE id=$1::text::uuid")
                .bind(id(&project))
                .execute(&db)
                .await
                .unwrap();
            sqlx::query("UPDATE vulnerabilities SET status='fixed'").execute(&db).await.unwrap();
            tick(&state).await.unwrap();
            assert_eq!(received.lock().unwrap().len(), 5);
            let skipped:i64 = sqlx::query_scalar(
                "SELECT count(*) FROM webhook_deliveries WHERE finished AND delivered_at IS NULL AND attempts=0")
                .fetch_one(&db).await.unwrap();
            assert_eq!(skipped, 1);
        };
        webhook::RECEIVER.scope(addr, scenario).await;
        server.abort();
    }
    fn setup(db: PgPool) -> (App, AppState) {
        let app = App::new(db.clone(), TwoFactorPolicy::Optional);
        let state = AppState {
            db,
            secure_cookies: true,
            trust_proxy: true,
            require_two_factor: TwoFactorPolicy::Optional,
            cipher: app.cipher.clone(),
            backup: None,
        };
        (app, state)
    }

    #[sqlx::test]
    async fn webhook_recovery(db: PgPool) {
        let (app, state) = setup(db.clone());
        let admin = app.admin().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let received = Arc::new(Mutex::new(Vec::new()));
        let messages = received.clone();
        let receiver = Router::new().fallback(post(move |uri: Uri| async move {
            let status = if uri.path() == "/broken" {
                StatusCode::BAD_GATEWAY
            } else {
                StatusCode::NO_CONTENT
            };
            messages.lock().unwrap().push(uri);
            status
        }));
        let server = tokio::spawn(async move { axum::serve(listener, receiver).await.unwrap() });
        let today: NaiveDate =
            sqlx::query_scalar("SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date")
                .fetch_one(&db)
                .await
                .unwrap();
        app.call(
            &admin,
            "POST",
            "/domains",
            json!({"kind":"ssl","name":"retry.example.org","expires_on":today}),
        )
        .await
        .expect(StatusCode::CREATED);
        let save = async |path: &str, enabled: bool, days: i32| {
            app.call(&admin,"PUT","/settings/alerts",json!({
                "enabled":enabled,"webhook_enabled":true,"webhook_url":format!("http://{addr}/{path}"),
                "warn_days":days,"smtp_enabled":false,"smtp_host":"","smtp_port":25,"smtp_from":"","smtp_to":""
            })).await.expect(StatusCode::OK);
        };
        let scenario = async {
            save("broken", true, 30).await;
            schedule(&state).await.unwrap();
            let leased = claim(&state).await.unwrap().unwrap();
            save("broken", false, 30).await;
            finish(&state, &leased, Outcome::Failed).await.unwrap();
            let attempts: i32 = sqlx::query_scalar("SELECT attempts FROM webhook_deliveries")
                .fetch_one(&db)
                .await
                .unwrap();
            assert_eq!(attempts, 0);
            save("broken", true, 30).await;
            for (i, minutes) in [1, 5, 15, 60, 180, 480, 720, 0].into_iter().enumerate() {
                sqlx::query("UPDATE webhook_deliveries SET next_try=now()")
                    .execute(&db)
                    .await
                    .unwrap();
                tick(&state).await.unwrap();
                let row: (i32, bool, bool, i32) = sqlx::query_as(
                    "SELECT attempts,finished,delivered_at IS NULL,
                     round(extract(epoch from next_try-now())/60)::int FROM webhook_deliveries",
                )
                .fetch_one(&db)
                .await
                .unwrap();
                assert_eq!(row, (i as i32 + 1, i == 7, true, minutes));
            }
            save("broken", true, 40).await;
            tick(&state).await.unwrap();
            assert_eq!(received.lock().unwrap().len(), 8);
            save("correct", true, 40).await;
            let leased = claim(&state).await.unwrap().unwrap();
            assert_eq!(leased.attempts, 1);
            let result = deliver(&state, &leased).await.unwrap();
            save("changed", true, 40).await;
            assert!(claim(&state).await.unwrap().is_none());
            finish(&state, &leased, result).await.unwrap();
            save("again", true, 40).await;
            tick(&state).await.unwrap();
            let delivered: bool =
                sqlx::query_scalar("SELECT delivered_at IS NOT NULL FROM webhook_deliveries")
                    .fetch_one(&db)
                    .await
                    .unwrap();
            assert!(delivered);
            let log = received.lock().unwrap();
            assert_eq!(log.len(), 9);
            assert_eq!(log[8], "/correct");
        };
        webhook::RECEIVER.scope(addr, scenario).await;
        server.abort();
    }

    #[sqlx::test]
    async fn webhook_certificates_and_outages(db: PgPool) {
        use crate::monitor::notices::fixture::{domain, event};
        let (app, state) = setup(db.clone());
        let admin = app.admin().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let received = Arc::new(Mutex::new(Vec::<Value>::new()));
        let messages = received.clone();
        let receiver = Router::new().fallback(post(move |Json(body): Json<Value>| async move {
            messages.lock().unwrap().push(body);
            StatusCode::NO_CONTENT
        }));
        let server = tokio::spawn(async move { axum::serve(listener, receiver).await.unwrap() });
        let switch = async |enabled: bool| {
            app.call(&admin,"PUT","/settings/alerts",json!({"enabled":enabled,"webhook_enabled":true,
                "webhook_url":format!("http://{addr}/"),"warn_days":30,"smtp_enabled":false,"smtp_host":"",
                "smtp_port":25,"smtp_from":"","smtp_to":""})).await.expect(StatusCode::OK);
        };
        // Everything new since the last call, after planning and two delivery rounds.
        let round = async || {
            notices::plan(&db).await.unwrap();
            schedule(&state).await.unwrap();
            // A virtual machine's clock may step back by a second. That must not make new rows wait.
            sqlx::query("UPDATE webhook_deliveries SET next_try=next_try-interval '5 seconds' WHERE NOT finished")
                .execute(&db)
                .await
                .unwrap();
            tick(&state).await.unwrap();
            tick(&state).await.unwrap();
            std::mem::take(&mut *received.lock().unwrap())
        };
        // Links need the address of this site, which comes from the default mailbox.
        let boss = id(&app.get(&admin, "/auth/me").await.body["user"]).to_owned();
        app.call(&admin, "PUT", "/mail/boxes", json!({"user_id":boss,"enabled":true,"is_default":true,
            "password":"x","config":{"email":"office@example.org","display_name":"","host":"127.0.0.1","port":587,
            "security":"starttls","username":"u","site_url":"https://infra.example.org"}})).await.expect(StatusCode::NO_CONTENT);
        let page = "https://infra.example.org/domains";
        let kinds = |log: &[Value]| {
            log.iter().map(|b| b["kind"].as_str().unwrap().to_owned()).collect::<Vec<_>>()
        };
        let scenario = async {
            // An uploaded certificate on a domain record gets its own single reminder, SSL records keep theirs.
            switch(true).await;
            for kind in ["domain", "ssl"] {
                let row = app
                    .call(
                        &admin,
                        "POST",
                        "/domains",
                        json!({"kind":kind,"name":format!("{kind}.example.org")}),
                    )
                    .await
                    .expect(StatusCode::CREATED);
                sqlx::query(
                    "INSERT INTO domain_files(id,domain_id,name,size,data,uploaded_by,parsed,cert_until)
                     VALUES(gen_random_uuid(),$1::text::uuid,'x',1,'x','x',true,current_date+5)",
                )
                .bind(id(&row))
                .execute(&db)
                .await
                .unwrap();
            }
            sqlx::query("UPDATE domains SET expires_on=current_date+5 WHERE kind='ssl'")
                .execute(&db)
                .await
                .unwrap();
            let log = round().await;
            let mut seen: Vec<_> = log
                .iter()
                .map(|b| {
                    (
                        b["kind"].as_str().unwrap(),
                        b["title"].as_str().unwrap(),
                        b["record"]["name"].as_str().unwrap(),
                    )
                })
                .collect();
            seen.sort();
            assert_eq!(
                seen,
                [
                    ("cert_soon", "TLS certificate due soon", "domain.example.org"),
                    ("domain_soon", "SSL certificate due soon", "ssl.example.org"),
                ]
            );
            for body in &log {
                assert_eq!(body["link"], format!("{page}?open={}", id(&body["record"])));
            }
            assert!(round().await.is_empty());

            // One outage: told once, with a key, then its recovery with the length.
            let a = domain(&state, "a.example.org", None).await;
            let down = event(&db, a, 1, 1).await;
            assert!(round().await.is_empty(), "waits to see whether others fail too");
            sqlx::query("UPDATE tls_events SET occurred_at=occurred_at-interval '4 minutes'")
                .execute(&db)
                .await
                .unwrap();
            let log = round().await;
            assert_eq!(kinds(&log), ["tls_down"]);
            assert_eq!(log[0]["event_id"], json!(down));
            assert_eq!(log[0]["record"]["name"], "a.example.org");
            assert_eq!(log[0]["link"], format!("{page}?open={a}"));
            assert_eq!(log[0]["records"][0]["reason"], "connection_failed");
            assert!(log[0]["records"][0]["since"].is_string());
            assert!(log[0]["text"].as_str().unwrap().contains("could not connect"));
            event(&db, a, 2, 0).await;
            event(&db, a, 3, 0).await;
            let log = round().await;
            let mut names = kinds(&log);
            names.sort();
            assert_eq!(names, ["cert_changed", "tls_recovered"]);
            let up = log.iter().find(|b| b["kind"] == "tls_recovered").unwrap();
            let seconds = up["records"][0]["down_seconds"].as_i64().unwrap();
            assert!((650..900).contains(&seconds), "{seconds}");
            assert!(round().await.is_empty());

            // A recovery never overtakes an outage message that is still being retried.
            let b = domain(&state, "b.example.org", None).await;
            event(&db, b, 1, 5).await;
            notices::plan(&db).await.unwrap();
            schedule(&state).await.unwrap();
            sqlx::query(
                "UPDATE webhook_deliveries SET next_try=now()+interval '1 hour' WHERE NOT finished",
            )
            .execute(&db)
            .await
            .unwrap();
            event(&db, b, 2, 0).await;
            assert!(round().await.is_empty());
            sqlx::query("UPDATE webhook_deliveries SET next_try=now()").execute(&db).await.unwrap();
            assert_eq!(kinds(&round().await), ["tls_down", "tls_recovered"]);

            // Skipped: older than a day, monitor stopped, project in the trash. So are their recoveries.
            let old = domain(&state, "old.example.org", None).await;
            event(&db, old, 1, 25 * 60).await;
            let off = domain(&state, "off.example.org", None).await;
            event(&db, off, 1, 40).await;
            sqlx::query("UPDATE tls_monitors SET enabled=false WHERE id=$1")
                .bind(off)
                .execute(&db)
                .await
                .unwrap();
            let project = app.project(&admin, "BIN").await;
            let gone =
                domain(&state, "gone.example.org", Some(id(&project).parse().unwrap())).await;
            event(&db, gone, 1, 80).await;
            sqlx::query("UPDATE projects SET deleted_at=now()").execute(&db).await.unwrap();
            assert!(round().await.is_empty());
            sqlx::query("UPDATE tls_monitors SET enabled=true").execute(&db).await.unwrap();
            sqlx::query("UPDATE projects SET deleted_at=NULL").execute(&db).await.unwrap();
            for domain in [old, off, gone] {
                event(&db, domain, 2, 0).await;
            }
            assert!(round().await.is_empty());

            // Six at the same moment make one message, also while the switch was off for a while.
            switch(false).await;
            let mut many = vec![];
            for i in 0..6 {
                let id = domain(&state, &format!("n{i}.example.org"), None).await;
                event(&db, id, 1, 200 + i).await;
                many.push(id);
            }
            assert!(round().await.is_empty());
            switch(true).await;
            let log = round().await;
            assert_eq!(kinds(&log), ["tls_down"]);
            assert!(log[0]["record"].is_null());
            assert_eq!(log[0]["records"].as_array().unwrap().len(), 6);
            assert_eq!(log[0]["title"], "6 domains down at the same time");
            assert_eq!(log[0]["link"], page);
            // Their recoveries wait for each other.
            for &id in &many[..5] {
                event(&db, id, 2, 1).await;
            }
            assert!(round().await.is_empty());
            event(&db, many[5], 2, 0).await;
            let log = round().await;
            assert_eq!(kinds(&log), ["tls_recovered"]);
            assert_eq!(log[0]["records"].as_array().unwrap().len(), 6);
            assert!(round().await.is_empty());
        };
        webhook::RECEIVER.scope(addr, scenario).await;
        server.abort();
    }

    #[sqlx::test]
    async fn corrected_settings_retry_outage_notices(db: PgPool) {
        use crate::monitor::notices::fixture::{domain, event};
        let (app, state) = setup(db.clone());
        let admin = app.admin().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let received = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let messages = received.clone();
        let receiver =
            Router::new().fallback(post(move |uri: Uri, Json(body): Json<Value>| async move {
                let text = |v: &Value| v.as_str().unwrap().to_owned();
                messages.lock().unwrap().push((text(&body["kind"]), text(&body["record"]["name"])));
                if uri.path() == "/broken" {
                    StatusCode::BAD_GATEWAY
                } else {
                    StatusCode::NO_CONTENT
                }
            }));
        let server = tokio::spawn(async move { axum::serve(listener, receiver).await.unwrap() });
        let save = async |path: &str, enabled: bool, webhook: bool| {
            app.call(&admin,"PUT","/settings/alerts",json!({
                "enabled":enabled,"webhook_enabled":webhook,"webhook_url":format!("http://{addr}/{path}"),
                "warn_days":30,"smtp_enabled":false,"smtp_host":"","smtp_port":25,"smtp_from":"","smtp_to":""
            })).await.expect(StatusCode::OK);
        };
        // One delivery round for whatever is due, sorted because its order depends on the clock.
        let round = async || {
            notices::plan(&db).await.unwrap();
            schedule(&state).await.unwrap();
            // Only rows due now, also when a virtual machine's clock stepped back by a second.
            sqlx::query("UPDATE webhook_deliveries SET next_try=next_try-interval '5 seconds' WHERE next_try<now()+interval '5 seconds'")
                .execute(&db).await.unwrap();
            tick(&state).await.unwrap();
            let mut log = std::mem::take(&mut *received.lock().unwrap());
            log.sort();
            log
        };
        let told = |kind: &str, name: &str| (kind.to_owned(), format!("{name}.example.org"));
        let give_up = async || {
            sqlx::query("UPDATE webhook_deliveries SET attempts=$1,finished=true WHERE delivered_at IS NULL")
                .bind(MAX_ATTEMPTS).execute(&db).await.unwrap();
        };
        let scenario = async {
            save("correct", true, true).await;
            let sent = domain(&state, "sent.example.org", None).await;
            event(&db, sent, 1, 60).await;
            assert_eq!(round().await, [told("tls_down", "sent")]);

            // Both messages about one domain and a certificate change fail at the wrong address.
            save("broken", true, true).await;
            assert!(round().await.is_empty(), "a delivered message is not sent again");
            let lost = domain(&state, "lost.example.org", None).await;
            event(&db, lost, 1, 200).await;
            event(&db, lost, 3, 200).await;
            let old = domain(&state, "old.example.org", None).await;
            event(&db, old, 1, 20 * 60).await;
            assert_eq!(
                round().await,
                [told("cert_changed", "lost"), told("tls_down", "lost"), told("tls_down", "old")]
            );
            give_up().await;
            event(&db, lost, 2, 100).await;
            assert!(round().await.is_empty(), "nobody heard of the outage, so no recovery");
            sqlx::query(
                "UPDATE tls_notices SET occurred_at=now()-interval '25 hours'
                         WHERE id IN (SELECT notice_id FROM tls_events WHERE domain_id=$1)",
            )
            .bind(old)
            .execute(&db)
            .await
            .unwrap();

            // Saving without a change to the address or the switches retries nothing.
            save("broken", true, true).await;
            assert!(round().await.is_empty());
            save("correct", true, true).await;
            let untouched: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM webhook_deliveries WHERE finished AND delivered_at IS NULL",
            )
            .fetch_one(&db)
            .await
            .unwrap();
            assert_eq!(untouched, 1, "older than a day");
            // The recovery follows its outage, which is delivered first.
            assert_eq!(
                round().await,
                [
                    told("cert_changed", "lost"),
                    told("tls_down", "lost"),
                    told("tls_recovered", "lost")
                ]
            );
            save("again", true, true).await;
            assert!(round().await.is_empty());

            // Turning either switch back on does the same.
            for (enabled, webhook) in [(false, true), (true, false)] {
                save("broken", true, true).await;
                let name = format!("switch{enabled}");
                let id = domain(&state, &format!("{name}.example.org"), None).await;
                event(&db, id, 1, if enabled { 400 } else { 600 }).await;
                assert_eq!(round().await, [told("tls_down", &name)]);
                give_up().await;
                save("correct", enabled, webhook).await;
                assert!(round().await.is_empty());
                give_up().await;
                save("correct", true, true).await;
                assert_eq!(round().await, [told("tls_down", &name)]);
            }
        };
        webhook::RECEIVER.scope(addr, scenario).await;
        server.abort();
    }
}
