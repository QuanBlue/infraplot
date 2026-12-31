mod common;
use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use common::{App, id};
use infraplot::{TwoFactorPolicy, crypto::Cipher, secrets::rotate_key};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

#[sqlx::test(migrations = false)]
async fn domain_protocol_backfills_legacy_ports_and_saved_web_checks(db: PgPool) {
    infraplot::MIGRATOR.run_to(49, &db).await.unwrap();
    let cipher = Cipher::from_hex(&"ab".repeat(32)).unwrap();
    let seed = async |name: &str, port: Option<i32>, scheme: Option<&str>| {
        let id = Uuid::now_v7();
        sqlx::query("INSERT INTO domains(id,name,port) VALUES($1,$2,$3)")
            .bind(id)
            .bind(name)
            .bind(port)
            .execute(&db)
            .await
            .unwrap();
        if let Some(scheme) = scheme {
            let config = cipher
                .encrypt_json(&format!("tls_monitors.config:{id}"), &json!({"scheme":scheme}))
                .unwrap();
            sqlx::query("INSERT INTO tls_monitors(id,check_type,config) VALUES($1,'http',$2)")
                .bind(id)
                .bind(config)
                .execute(&db)
                .await
                .unwrap();
        }
        id
    };
    let legacy = seed("legacy.test", Some(80), None).await;
    let http = seed("custom-http.test", Some(8443), Some("http")).await;
    let https = seed("custom-https.test", Some(8080), Some("https")).await;
    let no_check = seed("default.test", None, None).await;
    let config = async || -> Value {
        sqlx::query_scalar("SELECT config FROM tls_monitors WHERE id=$1")
            .bind(http)
            .fetch_one(&db)
            .await
            .unwrap()
    };
    let before = config().await;
    infraplot::MIGRATOR.run(&db).await.unwrap();
    let protocol = async |id| -> String {
        sqlx::query_scalar("SELECT protocol FROM domain_rows WHERE id=$1")
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap()
    };
    assert_eq!(protocol(legacy).await, "http");
    infraplot::crypto_migrate::encrypt_existing_rows(&db, &cipher).await.unwrap();
    assert_eq!(protocol(http).await, "http");
    assert_eq!(protocol(https).await, "https");
    assert_eq!(protocol(no_check).await, "https");
    assert_eq!(config().await, before);

    sqlx::query("UPDATE domains SET protocol='https' WHERE id=$1")
        .bind(http)
        .execute(&db)
        .await
        .unwrap();
    infraplot::crypto_migrate::encrypt_existing_rows(&db, &cipher).await.unwrap();
    assert_eq!(protocol(http).await, "https");
}

#[sqlx::test]
async fn domain_protocol_defaults_and_legacy_edits_preserve_http(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let create =
        async |body| app.call(&admin, "POST", "/domains", body).await.expect(StatusCode::CREATED);
    let row = create(json!({"kind":"domain","name":"default.test"})).await;
    assert_eq!(row["protocol"], "https");
    let row = create(json!({"kind":"domain","name":"explicit.test","protocol":"http"})).await;
    assert_eq!(row["protocol"], "http");
    let row = create(json!({"kind":"domain","name":"HTTP://app.test:8443/status"})).await;
    assert_eq!(row["protocol"], "http");
    assert_eq!(row["name"], "app.test");
    assert_eq!(row["port"], 8443);
    assert_eq!(row["path"], "/status");
    let path = format!("/domains/{}", id(&row));
    let monitor = format!("{path}/monitor");
    app.call(&admin, "PUT", &monitor, json!({"enabled":true,"check_type":"http"}))
        .await
        .expect(StatusCode::OK);
    let updated = app.call(&admin, "PATCH", &path, json!({
        "kind":"domain","name":"app.test","port":8443,"path":"/status","note":"legacy client","version":row["version"]
    })).await.expect(StatusCode::OK);
    assert_eq!(updated["protocol"], "http");
    let updated = app.call(&admin, "PATCH", &path, json!({
        "kind":"domain","name":"https://app.test","port":8443,"path":"/status","version":updated["version"]
    })).await.expect(StatusCode::OK);
    assert_eq!(updated["protocol"], "https");
    assert_eq!(updated["port"], 8443);
    assert_eq!(updated["path"], "/status");
    assert_eq!(app.get(&admin, &monitor).await.expect(StatusCode::OK)["web"]["scheme"], "http");
    app.call(&admin, "POST", "/domains", json!({"kind":"domain","name":"ftp://app.test"}))
        .await
        .expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_domain");
}

#[sqlx::test]
async fn expiry_access_and_rotation(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (_, viewer) = app.account(&admin, "viewer@example.com", "office_admin").await;
    let generated = rcgen::generate_simple_self_signed(vec!["sample.test".into()]).unwrap();
    let pem = generated.cert.pem() + &generated.signing_key.serialize_pem();
    for kind in ["domain", "ssl", "license"] {
        let row = app
            .call(
                &admin,
                "POST",
                "/domains",
                json!({"kind":kind,"name":"sample.test","expires_on":"2030-01-01"}),
            )
            .await
            .expect(StatusCode::CREATED);
        let domain = id(&row);
        let path = format!("/domains/{domain}/files");
        let request = Request::post(format!("/api/v1{path}?name=secret.pem"))
            .header(header::COOKIE, &admin)
            .body(Body::from(pem.clone()))
            .unwrap();
        let file = app.send(request).await.expect(StatusCode::CREATED);
        assert_eq!(file["certificate"]["sans"][0], "sample.test");
        assert!(!file.to_string().contains("PRIVATE KEY"));
        let expiry = &file["certificate"]["not_after"].as_str().unwrap()[..10];
        let rows = app.get(&admin, "/domains").await.expect(StatusCode::OK);
        let current = rows.as_array().unwrap().iter().find(|r| id(r) == domain).unwrap();
        assert_eq!(current["expires_on"], if kind == "ssl" { expiry } else { "2030-01-01" });
        assert_eq!(current["version"], 1);
        let public = app.get(&viewer, "/domains").await.expect(StatusCode::OK);
        assert!(
            public
                .as_array()
                .unwrap()
                .iter()
                .all(|r| r["file_until"].is_null() && r["file_count"] == 0)
        );
        app.get(&viewer, &path).await.expect(StatusCode::FORBIDDEN);
        let monitor = format!("/domains/{domain}/monitor");
        let settings = json!({"enabled":true,"threshold":2,"interval_seconds":60,"port":444,"paused":false,"allow_untrusted":true});
        app.call(&admin, "PUT", &monitor, settings.clone()).await.expect(if kind == "license" {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::OK
        });
        if kind != "license" {
            app.call(&viewer, "PUT", &monitor, settings).await.expect(StatusCode::FORBIDDEN);
            let info = app.get(&admin, &monitor).await.expect(StatusCode::OK);
            assert_eq!(info["port"], 444);
            assert_eq!(info["uptime"], json!([null, null]));
            let check = format!("/domains/{domain}/check");
            app.call(&admin, "POST", &check, Value::Null).await.expect(StatusCode::OK);
            app.call(&admin, "POST", &check, Value::Null)
                .await
                .expect(StatusCode::TOO_MANY_REQUESTS);
        }
        let other = Cipher::from_hex(&"08".repeat(32)).unwrap();
        rotate_key(&app.db, &app.cipher, &other).await.unwrap();
        rotate_key(&app.db, &other, &app.cipher).await.unwrap();
        assert_eq!(
            app.get(&admin, &path).await.expect(StatusCode::OK)[0]["certificate"],
            file["certificate"]
        );
        app.call(&admin, "DELETE", &format!("/domain-files/{}", id(&file)), Value::Null)
            .await
            .expect(StatusCode::NO_CONTENT);
        let rows = app.get(&admin, "/domains").await.expect(StatusCode::OK);
        assert_eq!(
            rows.as_array().unwrap().iter().find(|r| id(r) == domain).unwrap()["expires_on"],
            "2030-01-01"
        );
    }
}

#[sqlx::test]
async fn monitor_changes_are_audited_and_check_explains_itself(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let row = app
        .call(&admin, "POST", "/domains", json!({"kind":"domain","name":"sample.test"}))
        .await
        .expect(StatusCode::CREATED);
    let path = format!("/domains/{}", id(&row));
    let check = async |status| {
        app.call(&admin, "POST", &format!("{path}/check"), Value::Null).await.expect(status)
    };
    let save = async |enabled: bool, paused: bool| {
        let body = json!({"enabled":enabled,"threshold":3,"interval_seconds":300,"port":null,"paused":paused,"allow_untrusted":false});
        app.call(&admin, "PUT", &format!("{path}/monitor"), body).await.expect(StatusCode::OK);
    };
    let entries = async || {
        let log = app.get(&admin, "/audit").await.expect(StatusCode::OK);
        let list = log
            .as_array()
            .or(log["items"].as_array())
            .or(log["entries"].as_array())
            .unwrap()
            .clone();
        list.into_iter().filter(|e| e["action"] == "update_monitor").collect::<Vec<_>>()
    };
    let refused = check(StatusCode::UNPROCESSABLE_ENTITY).await;
    assert!(refused["message"].as_str().unwrap().contains("đang tắt hoặc tạm dừng"));
    save(false, false).await;
    assert!(entries().await.is_empty(), "nothing changed");
    save(true, false).await;
    save(true, false).await;
    let log = entries().await;
    assert_eq!(log.len(), 1);
    assert_eq!(log[0]["entity"], "domain");
    assert_eq!(log[0]["detail"]["before"]["enabled"], false);
    assert_eq!(log[0]["detail"]["after"]["enabled"], true);
    assert_eq!(log[0]["detail"]["after"]["name"], "sample.test");
    check(StatusCode::OK).await;
    check(StatusCode::TOO_MANY_REQUESTS).await;
    save(true, true).await;
    check(StatusCode::UNPROCESSABLE_ENTITY).await;
    assert_eq!(entries().await.len(), 2);
}

#[sqlx::test]
async fn certificate_dates_reach_alerts_within_file_access(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let project = app.project(&admin, "TLS").await;
    let (uid, member) = app.account(&admin, "member@example.com", "user").await;
    app.call(
        &admin,
        "PUT",
        &format!("/projects/{}/members", id(&project)),
        json!({"members":[{"user_id":uid,"role":"member"}]}),
    )
    .await
    .expect(StatusCode::NO_CONTENT);
    for kind in ["domain", "ssl"] {
        app.call(
            &admin,
            "POST",
            "/domains",
            json!({"kind":kind,"name":format!("{kind}.test"),"project_id":id(&project)}),
        )
        .await
        .expect(StatusCode::CREATED);
    }
    sqlx::query(
        "INSERT INTO domain_files(id,domain_id,name,size,data,uploaded_by,parsed,cert_until)
         SELECT gen_random_uuid(),id,'x',1,'x','x',true,current_date+5 FROM domains",
    )
    .execute(&app.db)
    .await
    .unwrap();
    let alerts = async |who: &str| {
        let rows = app.get(who, "/issues").await.expect(StatusCode::OK);
        rows.as_array()
            .unwrap()
            .iter()
            .filter(|r| r["issue"] == "cert_expiring")
            .map(|r| {
                assert!(r.get("cert_source").is_none());
                r["name"].as_str().unwrap().to_owned()
            })
            .collect::<Vec<_>>()
    };
    let shown = async |who: &str| {
        let rows = app.get(who, "/domains").await.expect(StatusCode::OK);
        rows.as_array().unwrap().iter().find(|r| r["kind"] == "domain").unwrap().clone()
    };
    assert_eq!(alerts(&admin).await, ["domain.test"]);
    assert_eq!(shown(&admin).await["cert_source"], "file");
    assert!(alerts(&member).await.is_empty());
    let row = shown(&member).await;
    assert!(
        row["cert_source"].is_null() && row["cert_until"].is_null() && row["file_until"].is_null()
    );

    // The same date read from the public endpoint is no secret.
    sqlx::query(
        "INSERT INTO tls_monitors(id,enabled,live_until,read_at)
         SELECT id,true,current_date+3,now() FROM domains WHERE kind='domain'",
    )
    .execute(&app.db)
    .await
    .unwrap();
    assert_eq!(alerts(&member).await, ["domain.test"]);
    assert_eq!(shown(&member).await["cert_source"], "live");
}
