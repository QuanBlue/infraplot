//! Mail routes use an intentionally blocked address. No external server is contacted.
mod common;

use axum::http::StatusCode as S;
use common::{App, PASSWORD, id};
use infraplot::{TwoFactorPolicy, crypto::Cipher, secrets::rotate_key};
use serde_json::{Value, json};
use sqlx::PgPool;

fn mailbox(uid: &str) -> Value {
    json!({"user_id":uid,"enabled":true,"is_default":true,"password":"test-smtp-password",
        "config":{"email":"office@example.org","display_name":"Office","host":"127.0.0.1","port":587,
                  "security":"starttls","username":"mail-user","site_url":"https://internal.example.org"}})
}

#[sqlx::test]
async fn mailboxes_are_superadmin_only_encrypted_and_fail_safely(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (uid, staff) = app.account(&admin, "itadmin@example.org", "office_admin").await;
    let (other, person) = app.account(&admin, "other@example.org", "user").await;
    let mut input = mailbox(&uid);
    let path = "/mail/boxes";
    for denied in [&staff, &person] {
        app.call(denied, "PUT", path, input.clone()).await.expect(S::FORBIDDEN);
        app.get(denied, path).await.expect(S::FORBIDDEN);
        app.get(denied, "/mail/logs").await.expect(S::FORBIDDEN);
    }
    app.call(&admin, "PUT", path, mailbox(&other)).await.expect(S::UNPROCESSABLE_ENTITY);
    app.call(&admin, "PUT", path, input.clone()).await.expect(S::NO_CONTENT);
    let boxes = app.get(&admin, path).await.expect(S::OK);
    assert_eq!(boxes[0]["has_password"], true);
    assert!(!boxes.to_string().contains("test-smtp-password"));
    let row = id(&boxes[0]);
    input["id"] = json!(row);
    input["password"] = json!("");
    app.call(&admin, "PUT", path, input.clone()).await.expect(S::NO_CONTENT);
    input["config"]["host"] = json!("other.example.org");
    app.call(&admin, "PUT", path, input).await.expect(S::UNPROCESSABLE_ENTITY);
    let endpoint = format!("{path}/{row}");
    let test = format!("{endpoint}/test");
    app.call(&staff, "POST", &test, Value::Null).await.expect(S::FORBIDDEN);
    app.call(&staff, "DELETE", &endpoint, Value::Null).await.expect(S::FORBIDDEN);
    app.call(&admin, "POST", &test, Value::Null).await.expect(S::UNPROCESSABLE_ENTITY);
    let reset = app
        .call(&staff, "POST", &format!("/users/{other}/reset-password"), Value::Null)
        .await
        .expect(S::OK);
    assert_eq!(reset["email_sent"], false);
    let pass = reset["one_time_password"].as_str().unwrap();
    assert!(!pass.is_empty());
    let logs = app.get(&admin, "/mail/logs").await.expect(S::OK);
    assert_eq!(logs[0]["kind"], "password_reset");
    assert!(!logs.to_string().contains(pass));
    let (config, password): (Value, String) =
        sqlx::query_as("SELECT config,password FROM mailboxes").fetch_one(&app.db).await.unwrap();
    assert!(config.get("_enc").is_some());
    assert!(password.starts_with("enc:v1:"));
    let new = Cipher::from_hex(&"ae".repeat(32)).unwrap();
    rotate_key(&app.db, &app.cipher, &new).await.unwrap();
    let rotated: String =
        sqlx::query_scalar("SELECT password FROM mailboxes").fetch_one(&app.db).await.unwrap();
    assert_eq!(
        new.decrypt_text(&format!("mailboxes.password:{row}"), &rotated).unwrap(),
        "test-smtp-password"
    );
}

#[sqlx::test]
async fn review_is_single_use_and_cannot_redirect_passwords(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (_, staff) = app.account(&admin, "staff@example.org", "project_admin").await;
    let (_, normal) = app.account(&admin, "dev@example.org", "user").await;
    app.get(&normal, "/mail/inbox").await.expect(S::FORBIDDEN);
    app.get("", "/mail/inbox").await.expect(S::UNAUTHORIZED);
    let request = |kind: &str, name: &str, email: &str| json!({"kind":kind,"name":"New","username":name,"email":email,"message":"Please review"});
    let approve = json!({"approve":true});
    for (body, expected) in [
        (request("account", "new", "new@example.org"), S::OK),
        (request("password_reset", "dev", "other@example.org"), S::UNPROCESSABLE_ENTITY),
        (request("password_reset", "boss", "boss@example.com"), S::FORBIDDEN),
        (request("password_reset", "dev", "dev@example.org"), S::OK),
    ] {
        app.call("", "POST", "/auth/requests", body).await.expect(S::ACCEPTED);
        let rows = app.get(&staff, "/mail/inbox").await.expect(S::OK);
        let path = format!("/mail/inbox/{}", id(&rows[0]));
        app.call(&normal, "POST", &path, approve.clone()).await.expect(S::FORBIDDEN);
        let result = app.call(&staff, "POST", &path, approve.clone()).await.expect(expected);
        if expected == S::OK {
            assert_eq!(result["account"]["must_change_password"], true);
            assert_eq!(result["account"]["role"], "user");
            assert_eq!(result["email_sent"], Value::Null);
        } else {
            app.call(&staff, "POST", &path, json!({"approve":false})).await.expect(S::OK);
            app.get(&normal, "/projects").await.expect(S::OK);
        }
        app.call(&admin, "POST", &path, approve.clone()).await.expect(S::CONFLICT);
    }
    app.get(&normal, "/projects").await.expect(S::UNAUTHORIZED);
    let encrypted: bool =
        sqlx::query_scalar("SELECT bool_and(details ? '_enc') FROM account_requests")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert!(encrypted);
}

#[sqlx::test]
async fn email_otp_is_bound_to_one_pending_session_and_expires(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    for method in ["GET", "POST"] {
        app.call("", method, "/auth/2fa/email", Value::Null).await.expect(S::UNAUTHORIZED);
        app.call(&admin, method, "/auth/2fa/email", Value::Null).await.expect(S::FORBIDDEN);
    }
    let uid: uuid::Uuid =
        sqlx::query_scalar("SELECT id FROM users").fetch_one(&app.db).await.unwrap();
    let secret = app.cipher.encrypt(&infraplot::two_factor::context(uid), &[17; 20]).unwrap();
    sqlx::query("UPDATE users SET totp_secret=$1").bind(secret).execute(&app.db).await.unwrap();
    let a = app.login("boss", PASSWORD).await.cookie;
    assert_eq!(app.get(&a, "/auth/2fa/email").await.expect(S::OK), false);
    app.call(&admin, "PUT", "/mail/boxes", mailbox(&uid.to_string())).await.expect(S::NO_CONTENT);
    assert_eq!(app.get(&a, "/auth/2fa/email").await.expect(S::OK), true);
    let token: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM sessions WHERE NOT verified")
        .fetch_one(&app.db)
        .await
        .unwrap();
    let digest =
        app.cipher.blind_index(&format!("email-otp:{uid}:{}", hex::encode(&token)), "012345");
    sqlx::query("INSERT INTO email_challenges(user_id,token_hash,code_hash) VALUES($1,$2,$3)")
        .bind(uid)
        .bind(token)
        .bind(digest.as_slice())
        .execute(&app.db)
        .await
        .unwrap();
    app.call(&a, "POST", "/auth/2fa/email", Value::Null).await.expect(S::TOO_MANY_REQUESTS);
    let b = app.login("boss", PASSWORD).await.cookie;
    let payload = json!({"email":true,"code":"012345"});
    let path = "/auth/2fa/verify";
    app.call(&b, "POST", path, payload.clone()).await.expect(S::UNPROCESSABLE_ENTITY);
    sqlx::query("UPDATE email_challenges SET sent_at=now()-interval '6 minutes'")
        .execute(&app.db)
        .await
        .unwrap();
    app.call(&a, "POST", path, payload.clone()).await.expect(S::UNPROCESSABLE_ENTITY);
    sqlx::query("UPDATE email_challenges SET sent_at=now()").execute(&app.db).await.unwrap();
    app.call(&a, "POST", path, payload.clone()).await.expect(S::NO_CONTENT);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM email_challenges")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(count, 0);
    app.call(&b, "POST", path, payload).await.expect(S::UNPROCESSABLE_ENTITY);
    app.get(&a, "/projects").await.expect(S::OK);
    app.get(&b, "/projects").await.expect(S::UNAUTHORIZED);
}

#[sqlx::test]
async fn events_check_current_access_match_contacts_and_deduplicate_deadlines(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let boss = app.get(&admin, "/auth/me").await.body["user"]["id"].as_str().unwrap().to_owned();
    let (uid, _) = app.account(&admin, "staff@example.org", "user").await;
    let (blocked, _) = app.account(&admin, "inactive@example.org", "user").await;
    let (removed, _) = app.account(&admin, "removed@example.org", "user").await;
    let project = app.project(&admin, "SEC").await;
    let pid = id(&project);
    app.call(&admin, "PUT", "/mail/boxes", mailbox(&boss)).await.expect(S::NO_CONTENT);
    let members = format!("/projects/{pid}/members");
    app.call(
        &admin,
        "PUT",
        &members,
        json!({"members":[{"user_id":removed,"role":"member"},{"user_id":uid,"role":"owner"}]}),
    )
    .await
    .expect(S::NO_CONTENT);
    app.call(&admin, "PUT", &members, json!({"members":[{"user_id":uid,"role":"owner"}]}))
        .await
        .expect(S::NO_CONTENT);
    let contact=app.call(&admin,"POST","/contacts",json!({"kind":"person","name":"Employee","email":"Staff@example.org","phone":"","department":"","active":true})).await.expect(S::CREATED);
    let domain = app
        .call(
            &admin,
            "POST",
            "/domains",
            json!({"kind":"ssl","name":"test.example.org","project_id":pid}),
        )
        .await
        .expect(S::CREATED);
    app.call(
        &admin,
        "POST",
        "/vulnerabilities",
        json!({"project_id":pid,"title":"Example","assignee_contact_id":id(&contact),
         "watchers":[{"user_id":blocked},{"user_id":uid}],"assets":[{"domain_id":id(&domain)}]}),
    )
    .await
    .expect(S::CREATED);
    sqlx::query("UPDATE users SET active=false WHERE username='inactive'")
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("UPDATE domains SET expires_on=current_date+2").execute(&app.db).await.unwrap();
    sqlx::query("UPDATE vulnerabilities SET due_date=current_date+2")
        .execute(&app.db)
        .await
        .unwrap();
    let laptop = app
        .call(
            &admin,
            "POST",
            "/catalog",
            json!({"kind":"asset_type","name":"Laptop","cloud":false,"active":true}),
        )
        .await
        .expect(S::CREATED);
    let asset=app.call(&admin,"POST","/assets",json!({"tag":"PC1","type_id":id(&laptop),"model":"","serial":"1","status":"in_stock","location_id":null,"purchased_on":null,"price":null,"supplier":"","warranty_until":null,"note":""})).await.expect(S::CREATED);
    app.call(
        &admin,
        "POST",
        &format!("/assets/{}/hand-over", id(&asset)),
        json!({"contact_id":id(&contact),"note":"","version":1}),
    )
    .await
    .expect(S::NO_CONTENT);
    sqlx::query("UPDATE assets SET warranty_until=current_date+2").execute(&app.db).await.unwrap();
    let work = async || {
        let state = infraplot::AppState {
            db: app.db.clone(),
            cipher: app.cipher.clone(),
            secure_cookies: true,
            trust_proxy: false,
            require_two_factor: TwoFactorPolicy::Optional,
            backup: None,
        };
        let worker = tokio::spawn(infraplot::mail::run(state));
        // Usually done at once. Leaves room for a busy machine or a clock that steps back.
        for _ in 0..300 {
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
            let pending:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM mail_events WHERE NOT finished AND (attempts=0 OR next_try>now()+interval '10 minutes'))").fetch_one(&app.db).await.unwrap();
            if !pending {
                break;
            }
        }
        worker.abort();
        let _ = worker.await;
    };
    work().await;
    let logs = app.get(&admin, "/mail/logs").await.expect(S::OK);
    let logs = logs.as_array().unwrap();
    assert!(!logs.iter().any(
        |l| l["recipient"] == "inactive@example.org" || l["recipient"] == "removed@example.org"
    ));
    assert!(!logs.iter().any(|l| l["kind"] == "sla_soon" || l["kind"] == "warranty_soon"));
    for kind in ["vulnerability", "domain_soon", "handover", "project_role"] {
        assert_eq!(
            logs.iter()
                .filter(|l| l["recipient"] == "staff@example.org" && l["kind"] == kind)
                .count(),
            1,
            "{kind}: {logs:?}"
        );
    }
    app.call(
        &admin,
        "POST",
        &format!("/assets/{}/return", id(&asset)),
        json!({"status":"in_stock","note":"","version":2}),
    )
    .await
    .expect(S::NO_CONTENT);
    work().await;
    let logs = app.get(&admin, "/mail/logs").await.expect(S::OK);
    assert_eq!(logs[0]["kind"], "returned");
    assert_eq!(logs[0]["recipient"], "boss@example.com");
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM mail_events WHERE deadline IS NOT NULL")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(count, 1, "only the certificate has a reminder");
}

#[sqlx::test]
async fn manual_account_actions_auto_resolve_pending_inbox_requests(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    app.call(
        "",
        "POST",
        "/auth/requests",
        json!({"kind":"account","name":"Thong NM","username":"thongnm1","email":"thongnm1@example.org","message":"Need account"}),
    )
    .await
    .expect(S::ACCEPTED);
    let pending = app.get(&admin, "/mail/inbox").await.expect(S::OK);
    assert_eq!(pending[0]["status"], "pending");

    // Creating the account manually resolves the matching pending account request.
    let created = app
        .call(
            &admin,
            "POST",
            "/users",
            json!({"username":"thongnm1","email":"thongnm1@example.org","name":"Thong NM","role":"user"}),
        )
        .await
        .expect(S::CREATED);
    let uid = created["account"]["id"].as_str().unwrap().to_owned();
    let after_create = app.get(&admin, "/mail/inbox").await.expect(S::OK);
    assert_eq!(after_create[0]["status"], "approved");

    // Resetting the password manually resolves a pending password reset request.
    app.call(
        "",
        "POST",
        "/auth/requests",
        json!({"kind":"password_reset","name":"Thong NM","username":"thongnm1","email":"thongnm1@example.org","message":"Forgot"}),
    )
    .await
    .expect(S::ACCEPTED);
    let before_reset = app.get(&admin, "/mail/inbox").await.expect(S::OK);
    assert_eq!(before_reset[0]["status"], "pending");
    app.call(&admin, "POST", &format!("/users/{uid}/reset-password"), Value::Null)
        .await
        .expect(S::OK);
    let after_reset = app.get(&admin, "/mail/inbox").await.expect(S::OK);
    assert!(after_reset.as_array().unwrap().iter().all(|r| r["status"] == "approved"));
}
