//! Accounts, sessions, projects and permissions, tested through the HTTP API.

mod common;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use common::{App, PASSWORD, id};
use infraplot::{TwoFactorPolicy, two_factor::code_at, users};
use serde_json::{Value, json};
use sqlx::PgPool;

#[sqlx::test]
async fn one_time_password_must_be_changed_first(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let one_time =
        users::create_first_admin(&app.cipher, &app.db, "a", "a@example.com", "A").await.unwrap();
    let session = app.login("A ", &one_time).await;
    assert!(session.cookie.starts_with("__Host-infraplot="));
    app.get(&session.cookie, "/projects")
        .await
        .expect_error(StatusCode::FORBIDDEN, "password_change_required");

    let weak = json!({ "current_password": one_time, "new_password": "short" });
    let error = app.call(&session.cookie, "POST", "/auth/password", weak).await;
    let error = error.expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
    assert_eq!(error["field"], "new_password");

    let good = json!({ "current_password": one_time, "new_password": PASSWORD });
    app.call(&session.cookie, "POST", "/auth/password", good).await.expect(StatusCode::NO_CONTENT);
    app.get(&session.cookie, "/projects").await.expect(StatusCode::OK);
    app.login("a", &one_time).await.expect(StatusCode::UNAUTHORIZED);
}

#[sqlx::test]
async fn changing_the_password_signs_out_other_devices(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let first = app.admin().await;
    let second = app.login("boss", PASSWORD).await.cookie;
    let change = json!({ "current_password": PASSWORD, "new_password": "Mat-khau-khac-2026" });
    app.call(&second, "POST", "/auth/password", change).await.expect(StatusCode::NO_CONTENT);
    app.get(&first, "/auth/me").await.expect(StatusCode::UNAUTHORIZED);
    app.get(&second, "/auth/me").await.expect(StatusCode::OK);
    app.call(&second, "POST", "/auth/logout", Value::Null).await.expect(StatusCode::NO_CONTENT);
    app.get(&second, "/auth/me").await.expect(StatusCode::UNAUTHORIZED);
}

#[sqlx::test]
async fn expired_and_idle_sessions_are_rejected(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    for change in ["expires_at = now()", "last_seen_at = now() - interval '9 hours'"] {
        sqlx::query("DELETE FROM users").execute(&app.db).await.unwrap();
        let cookie = app.admin().await;
        app.get(&cookie, "/auth/me").await.expect(StatusCode::OK);
        let sql = format!("UPDATE sessions SET {change}");
        sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&app.db).await.unwrap();
        app.get(&cookie, "/auth/me").await.expect(StatusCode::UNAUTHORIZED);
    }
}

#[sqlx::test]
async fn authenticated_reads_only_refresh_an_old_session(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let cookie = app.admin().await;
    let last_seen = || {
        sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>("SELECT last_seen_at FROM sessions")
            .fetch_one(&app.db)
    };
    let fresh = last_seen().await.unwrap();
    app.get(&cookie, "/projects").await.expect(StatusCode::OK);
    assert_eq!(last_seen().await.unwrap(), fresh);

    let old: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "UPDATE sessions SET last_seen_at=now()-interval '6 minutes' RETURNING last_seen_at",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    let (projects, servers) =
        tokio::join!(app.get(&cookie, "/projects"), app.get(&cookie, "/servers"));
    projects.expect(StatusCode::OK);
    servers.expect(StatusCode::OK);
    let refreshed = last_seen().await.unwrap();
    assert!(refreshed > old);
    app.get(&cookie, "/projects").await.expect(StatusCode::OK);
    assert_eq!(last_seen().await.unwrap(), refreshed);
}

#[sqlx::test]
async fn parallel_password_guesses_are_limited(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    app.admin().await;
    let guesses = (0..12).map(|_| app.login("boss", "sai"));
    let replies = futures_util::future::join_all(guesses).await;
    let checked = replies.iter().filter(|r| r.status == StatusCode::UNAUTHORIZED).count();
    assert!(checked <= 5, "{checked} guesses were checked");
    for _ in 0..6 {
        app.login("boss", "sai").await;
    }
    app.login("boss", PASSWORD)
        .await
        .expect_error(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts");

    // Someone else's failures must not lock the owner out at another address.
    let request = Request::post("/api/v1/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .header("x-forwarded-for", "1.1.1.1, 10.0.0.9")
        .body(Body::from(json!({ "username": "boss", "password": PASSWORD }).to_string()));
    app.send(request.unwrap()).await.expect(StatusCode::OK);
}

#[sqlx::test]
async fn unknown_and_wrong_logins_look_the_same(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    app.admin().await;
    let wrong = app.login("boss", "sai").await;
    let unknown = app.login("nobody", "sai").await;
    assert_eq!((wrong.status, wrong.body), (unknown.status, unknown.body));
}

#[sqlx::test]
async fn cross_site_requests_are_rejected(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let cookie = app.admin().await;
    for (name, value, allowed) in [
        ("sec-fetch-site", "cross-site", false),
        ("sec-fetch-site", "same-site", false),
        ("sec-fetch-site", "same-origin", true),
        ("origin", "https://evil.example", false),
        ("origin", "https://infraplot.local", true),
    ] {
        let request = Request::post("/api/v1/projects")
            .header(header::HOST, "infraplot.local")
            .header(header::COOKIE, &cookie)
            .header(header::CONTENT_TYPE, "application/json")
            .header(name, value)
            .body(Body::from(json!({ "code": value, "name": "x", "description": "" }).to_string()));
        let status = app.send(request.unwrap()).await.status;
        let expected = if allowed { StatusCode::CREATED } else { StatusCode::FORBIDDEN };
        assert_eq!(status, expected, "{name}: {value}");
    }
}

/// The promise of phase 0: a project team cannot see anything of another project.
#[sqlx::test]
async fn project_teams_only_see_their_own_projects(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (dev_id, dev) = app.account(&admin, "dev@example.com", "project").await;
    let (_, hr) = app.account(&admin, "hr@example.com", "hr").await;
    let mine = app.project(&admin, "MINE").await;
    let other = app.project(&admin, "OTHER").await;
    let members = format!("/projects/{}/members", id(&mine));
    app.call(&admin, "PUT", &members, json!({ "members": [{"user_id":dev_id,"role":"member"}] }))
        .await
        .expect(StatusCode::NO_CONTENT);

    let list = app.get(&dev, "/projects").await.expect(StatusCode::OK);
    assert_eq!(list.as_array().unwrap().iter().map(id).collect::<Vec<_>>(), [id(&mine)]);
    assert_eq!(app.get(&hr, "/projects").await.expect(StatusCode::OK), json!([]));
    app.get(&dev, &format!("/projects/{}", id(&mine))).await.expect(StatusCode::OK);

    // A hidden project must be indistinguishable from one that does not exist.
    let missing = "00000000-0000-0000-0000-000000000000";
    for suffix in ["", "/members"] {
        let hidden = app.get(&dev, &format!("/projects/{}{suffix}", id(&other))).await;
        let absent = app.get(&dev, &format!("/projects/{missing}{suffix}")).await;
        assert_eq!((hidden.status, &hidden.body), (absent.status, &absent.body));
        hidden.expect_error(StatusCode::NOT_FOUND, "not_found");
    }

    // Removing the member takes effect on the next request.
    app.call(&admin, "PUT", &members, json!({ "members": [] }))
        .await
        .expect(StatusCode::NO_CONTENT);
    app.get(&dev, &format!("/projects/{}", id(&mine))).await.expect(StatusCode::NOT_FOUND);
}

/// Every route, checked for every role. New routes belong in this table.
#[sqlx::test]
async fn every_route_enforces_its_role(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let project = app.project(&admin, "P").await;
    let mut cookies = vec![("superadmin", admin.clone())];
    for role in ["project_admin", "office_admin", "it", "project", "hr", "employee"] {
        let (_, cookie) = app.account(&admin, &format!("{role}@example.com"), role).await;
        cookies.push((role, cookie));
    }
    let user = "/users/00000000-0000-0000-0000-000000000000";
    let account =
        json!({ "username": "x", "name": "x", "role": "user", "active": true, "version": 1 });
    let update =
        json!({ "code": "P", "name": "P", "description": "", "archived": false, "version": 0 });
    let project_path = format!("/projects/{}", id(&project));
    let member_path = format!("{project_path}/members");
    let routes: [(&str, &str, Value, &[&str]); 12] = [
        ("GET", "/users", Value::Null, &["superadmin", "project_admin", "office_admin"]),
        (
            "POST",
            "/users",
            json!({ "username": "bad", "email": "bad", "name": "x", "role": "user" }),
            &["superadmin", "project_admin", "office_admin"],
        ),
        ("PATCH", user, account, &["superadmin", "project_admin", "office_admin"]),
        ("DELETE", user, Value::Null, &["superadmin", "project_admin", "office_admin"]),
        (
            "POST",
            &format!("{user}/reset-password"),
            Value::Null,
            &["superadmin", "project_admin", "office_admin"],
        ),
        (
            "POST",
            &format!("{user}/reset-2fa"),
            Value::Null,
            &["superadmin", "project_admin", "office_admin"],
        ),
        ("GET", "/audit", Value::Null, &["superadmin"]),
        ("GET", "/directory", Value::Null, &["superadmin", "project_admin", "it"]),
        (
            "POST",
            "/projects",
            json!({ "code": "", "name": "", "description": "" }),
            &["superadmin", "project_admin", "it"],
        ),
        ("PATCH", &project_path, update, &["superadmin", "project_admin", "it"]),
        ("PUT", &member_path, json!({ "members": [] }), &["superadmin", "project_admin", "it"]),
        (
            "GET",
            "/projects",
            Value::Null,
            &["superadmin", "project_admin", "office_admin", "it", "project", "hr", "employee"],
        ),
    ];
    for (method, path, body, allowed) in routes {
        app.call("", method, path, body.clone()).await.expect(StatusCode::UNAUTHORIZED);
        for (role, cookie) in &cookies {
            let status = app.call(cookie, method, path, body.clone()).await.status;
            let denied = status == StatusCode::FORBIDDEN;
            assert_eq!(!denied, allowed.contains(role), "{role} {method} {path}: {status}");
            assert!(!status.is_server_error(), "{role} {method} {path}: {status}");
        }
    }
}

#[sqlx::test]
async fn two_factor_guards_the_whole_session(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Staff);
    let cookie = app.admin().await;
    app.get(&cookie, "/projects")
        .await
        .expect_error(StatusCode::FORBIDDEN, "two_factor_setup_required");

    let wrong = json!({ "current_password": "sai" });
    app.call(&cookie, "POST", "/auth/2fa/setup", wrong)
        .await
        .expect(StatusCode::UNPROCESSABLE_ENTITY);
    let password = json!({ "current_password": PASSWORD });
    let setup = app.call(&cookie, "POST", "/auth/2fa/setup", password).await.expect(StatusCode::OK);
    let secret =
        data_encoding::BASE32_NOPAD.decode(setup["secret"].as_str().unwrap().as_bytes()).unwrap();
    let code = |offset| code_at(&secret, chrono::Utc::now().timestamp() / 30 + offset);
    let used = code(0);
    let enabled = app
        .call(&cookie, "POST", "/auth/2fa/enable", json!({ "code": used }))
        .await
        .expect(StatusCode::OK);
    app.get(&cookie, "/projects").await.expect(StatusCode::OK);

    // A new session with only the password can reach nothing that matters.
    let session = app.login("boss", PASSWORD).await;
    assert_eq!(session.body["next_step"], "enter_code");
    let session = session.cookie;
    let change = json!({ "current_password": PASSWORD, "new_password": "Mat-khau-khac-2026" });
    for (method, path, body) in [
        ("GET", "/projects", Value::Null),
        ("POST", "/auth/password", change),
        ("POST", "/auth/2fa/disable", json!({ "current_password": PASSWORD })),
        ("POST", "/auth/2fa/setup", json!({ "current_password": PASSWORD })),
    ] {
        app.call(&session, method, path, body)
            .await
            .expect_error(StatusCode::UNAUTHORIZED, "two_factor_required");
    }

    // The code used for enabling cannot be replayed; the next one works.
    let verify = |cookie: String, code: String| {
        let app = &app;
        async move { app.call(&cookie, "POST", "/auth/2fa/verify", json!({ "code": code })).await }
    };
    verify(session.clone(), used).await.expect(StatusCode::UNPROCESSABLE_ENTITY);
    verify(session.clone(), code(1)).await.expect(StatusCode::NO_CONTENT);
    app.get(&session, "/projects").await.expect(StatusCode::OK);

    // A recovery code works exactly once.
    let recovery = enabled["codes"][0].as_str().unwrap().to_uppercase();
    let session = app.login("boss", PASSWORD).await.cookie;
    verify(session, recovery.clone()).await.expect(StatusCode::NO_CONTENT);
    let session = app.login("boss", PASSWORD).await.cookie;
    verify(session.clone(), recovery).await.expect(StatusCode::UNPROCESSABLE_ENTITY);

    // Guessing stops after five wrong codes, even from a fresh session.
    for _ in 0..4 {
        verify(session.clone(), "000000".into()).await.expect(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let session = app.login("boss", PASSWORD).await.cookie;
    verify(session, "000000".into())
        .await
        .expect_error(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts");

    let stored: Vec<u8> =
        sqlx::query_scalar("SELECT totp_secret FROM users").fetch_one(&app.db).await.unwrap();
    assert!(!stored.windows(secret.len()).any(|window| window == secret), "stored in plain text");
}

#[sqlx::test]
async fn locking_an_account_ends_its_sessions(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (dev_id, dev) = app.account(&admin, "dev@example.com", "project").await;
    let lock =
        json!({ "username": "dev", "name": "Dev", "role": "user", "active": false, "version": 1 });
    let path = format!("/users/{dev_id}");
    app.call(&admin, "PATCH", &path, lock.clone()).await.expect(StatusCode::OK);
    app.get(&dev, "/auth/me").await.expect(StatusCode::UNAUTHORIZED);
    app.login("dev", PASSWORD).await.expect(StatusCode::UNAUTHORIZED);
    // The version was already used.
    app.call(&admin, "PATCH", &path, lock).await.expect_error(StatusCode::CONFLICT, "stale");
}

#[sqlx::test]
async fn two_admins_cannot_remove_each_other(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let first = app.admin().await;
    let (second_id, second) = app.account(&first, "two@example.com", "superadmin").await;
    let first_id =
        app.get(&first, "/auth/me").await.body["user"]["id"].as_str().unwrap().to_owned();
    let demote = |username: &str| json!({ "username": username, "name": "x", "role": "user", "active": true, "version": 1 });
    let (path_a, path_b) = (format!("/users/{second_id}"), format!("/users/{first_id}"));
    tokio::join!(
        app.call(&first, "PATCH", &path_a, demote("two")),
        app.call(&second, "PATCH", &path_b, demote("boss")),
    );
    let admins: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE role = 'superadmin'")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(admins, 1);
}

#[sqlx::test]
async fn projects_reject_duplicates_and_stale_edits(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let project = app.project(&admin, "Web").await;
    let duplicate = json!({ "code": " web ", "name": "x", "description": "" });
    let error = app.call(&admin, "POST", "/projects", duplicate).await;
    assert_eq!(error.expect(StatusCode::UNPROCESSABLE_ENTITY)["field"], "code");

    let path = format!("/projects/{}", id(&project));
    let edit = |name| json!({ "code": "Web", "name": name, "description": "", "archived": false, "version": 1 });
    let (a, b) = tokio::join!(
        app.call(&admin, "PATCH", &path, edit("A")),
        app.call(&admin, "PATCH", &path, edit("B")),
    );
    let mut statuses = [a.status, b.status];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT]);
}

#[sqlx::test]
async fn history_is_complete_and_cannot_be_rewritten(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    app.project(&admin, "P").await;
    let page = app.get(&admin, "/audit").await.expect(StatusCode::OK);
    let actions: Vec<_> =
        page["entries"].as_array().unwrap().iter().map(|e| e["action"].as_str().unwrap()).collect();
    assert_eq!(actions, ["create", "change_password", "login", "create"]);
    assert_eq!(page["entries"][0]["actor_email"], "boss@example.com");
    assert_eq!(page["entries"][3]["actor_email"], "system");
    assert!(!page.to_string().contains("argon2"));
    for sql in ["DELETE FROM audit_log", "UPDATE audit_log SET action = 'x'", "TRUNCATE audit_log"]
    {
        assert!(sqlx::query(sql).execute(&app.db).await.is_err(), "{sql}");
    }
}

#[sqlx::test]
async fn bad_input_is_a_client_error(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    for body in [json!({}), json!({ "code": "a\u{0}b", "name": "x", "description": "" }), json!([])]
    {
        let status = app.call(&admin, "POST", "/projects", body).await.status;
        assert!(status.is_client_error(), "{status}");
    }
    app.get(&admin, "/nope").await.expect_error(StatusCode::NOT_FOUND, "not_found");
    app.call(&admin, "DELETE", "/projects", Value::Null)
        .await
        .expect_error(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed");
}

#[sqlx::test]
async fn people_can_end_their_own_sessions(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (id, first) = app.account(&admin, "it@example.com", "it").await;
    let second = app.login("it", PASSWORD).await.cookie;
    let list = app.get(&second, "/auth/sessions").await.expect(StatusCode::OK);
    let list = list.as_array().unwrap();
    assert_eq!((list.len(), &list[0]["current"]), (2, &json!(true)));
    let path = format!("/auth/sessions/{}", list[1]["id"].as_str().unwrap());
    // Someone else's session is left alone.
    app.call(&admin, "DELETE", &path, Value::Null).await.expect(StatusCode::NO_CONTENT);
    app.get(&first, "/auth/me").await.expect(StatusCode::OK);
    app.call(&second, "DELETE", &path, Value::Null).await.expect(StatusCode::NO_CONTENT);
    app.get(&first, "/auth/me").await.expect(StatusCode::UNAUTHORIZED);

    let project = app.project(&admin, "P1").await;
    let path = format!("/users/{id}/projects");
    let body = json!({ "project_ids": [project["id"]] });
    app.call(&second, "PUT", &path, body.clone()).await.expect(StatusCode::FORBIDDEN);
    app.call(&admin, "PUT", &path, body).await.expect(StatusCode::NO_CONTENT);
    let users = app.get(&admin, "/users").await.expect(StatusCode::OK);
    let user = users.as_array().unwrap().iter().find(|user| user["id"] == json!(id)).unwrap();
    assert_eq!(user["project_ids"], json!([project["id"]]));
    assert!(user["last_login_at"].is_string());
}

#[sqlx::test]
async fn people_sign_in_with_their_username_or_email(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    for login in [" BOSS ", " Boss@Example.com "] {
        assert_eq!(app.login(login, PASSWORD).await.body["user"]["username"], "boss");
    }
    app.login("boss@other.com", PASSWORD)
        .await
        .expect_error(StatusCode::UNAUTHORIZED, "bad_credentials");

    let (id, _) = app.account(&admin, "dev@example.com", "user").await;
    let create = async |username: &str, email: &str| {
        let input = json!({ "username": username, "email": email, "name": "x", "role": "user" });
        app.call(&admin, "POST", "/users", input).await
    };
    for (username, email, field) in [
        ("Dev", "other@example.com", "username"),
        ("other", "dev@example.com", "email"),
        ("", "other@example.com", "username"),
        ("a b", "other@example.com", "username"),
        ("a@b", "other@example.com", "username"),
        ("trần", "other@example.com", "username"),
        ("-dev", "other@example.com", "username"),
    ] {
        let error = create(username, email).await;
        let error = error.expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
        assert_eq!(error["field"], field, "{username} {email}");
    }

    // An administrator can rename an account; the old name stops working.
    let path = format!("/users/{id}");
    let rename = |username: &str| json!({ "username": username, "name": "Dev", "role": "user", "active": true, "version": 1 });
    let taken = app.call(&admin, "PATCH", &path, rename("boss")).await;
    let taken = taken.expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
    assert_eq!(taken["field"], "username");
    app.call(&admin, "PATCH", &path, rename("Dev.Two")).await.expect(StatusCode::OK);
    app.login("dev", PASSWORD).await.expect(StatusCode::UNAUTHORIZED);
    app.login("dev.two", PASSWORD).await.expect(StatusCode::OK);
    app.login("dev@example.com", PASSWORD).await.expect(StatusCode::OK);
}

#[sqlx::test]
async fn username_and_email_share_one_guess_limit(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    app.admin().await;
    let mut attempts = 0;
    while app.login("boss", "wrong").await.status != StatusCode::TOO_MANY_REQUESTS {
        attempts += 1;
        assert!(attempts < 50, "guessing is never blocked");
    }
    app.login("boss@example.com", PASSWORD)
        .await
        .expect_error(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts");
}

#[sqlx::test(migrations = false)]
async fn existing_accounts_get_a_username_from_their_email(db: PgPool) {
    infraplot::MIGRATOR.run_to(19, &db).await.unwrap();
    for email in ["an@a.com", "an@b.com", "an2@a.com", "+x y@a.com", "+@a.com", "trần.b@a.com"] {
        sqlx::query(
            "INSERT INTO users (id, email, name, role, password_hash, created_at)
             VALUES (gen_random_uuid(), $1, 'x', 'user', 'hash', clock_timestamp())",
        )
        .bind(email)
        .execute(&db)
        .await
        .unwrap();
    }
    infraplot::MIGRATOR.run(&db).await.unwrap();
    let names: Vec<String> = sqlx::query_scalar("SELECT username FROM users ORDER BY created_at")
        .fetch_all(&db)
        .await
        .unwrap();
    assert_eq!(names, ["an", "an2", "an22", "x-y", "user", "tr-n.b"]);
}

#[sqlx::test]
async fn deleting_an_account_removes_its_access_but_not_its_history(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let admin = app.admin().await;
    let (dev_id, dev) = app.account(&admin, "dev@example.com", "it").await;
    app.project(&dev, "P1").await;
    let path = format!("/users/{dev_id}");
    app.call(&admin, "DELETE", &path, Value::Null).await.expect(StatusCode::NO_CONTENT);
    app.get(&dev, "/auth/me").await.expect(StatusCode::UNAUTHORIZED);
    app.login("dev", PASSWORD).await.expect(StatusCode::UNAUTHORIZED);
    app.call(&admin, "DELETE", &path, Value::Null).await.expect(StatusCode::NOT_FOUND);

    let page = app.get(&admin, "/audit").await.expect(StatusCode::OK);
    let entries = page["entries"].as_array().unwrap();
    assert_eq!(entries[0]["action"], "delete");
    assert_eq!(entries[0]["detail"]["username"], "dev");
    assert!(entries.iter().any(|entry| entry["actor_email"] == "dev@example.com"));

    // The username and email are free again.
    app.account(&admin, "dev@example.com", "user").await;
}

#[sqlx::test]
async fn an_administrator_always_remains(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let first = app.admin().await;
    let (second_id, second) = app.account(&first, "two@example.com", "superadmin").await;
    let first_id =
        app.get(&first, "/auth/me").await.body["user"]["id"].as_str().unwrap().to_owned();
    let (path_a, path_b) = (format!("/users/{second_id}"), format!("/users/{first_id}"));
    app.call(&first, "DELETE", &path_b, Value::Null)
        .await
        .expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
    tokio::join!(
        app.call(&first, "DELETE", &path_a, Value::Null),
        app.call(&second, "DELETE", &path_b, Value::Null),
    );
    let admins: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE role = 'superadmin'")
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(admins, 1);
}

#[sqlx::test]
async fn an_admin_manages_only_ordinary_accounts(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let boss = app.admin().await;
    let (admin_id, admin) = app.account(&boss, "admin@example.com", "project_admin").await;
    let (peer_id, _) = app.account(&boss, "peer@example.com", "project_admin").await;
    let (dev_id, _) = app.account(&boss, "dev@example.com", "user").await;
    let boss_id = app.get(&boss, "/auth/me").await.body["user"]["id"].as_str().unwrap().to_owned();
    let change = |username: &str, role: &str| json!({ "username": username, "name": "x", "role": role, "active": true, "version": 1 });

    for (id, name) in [(&boss_id, "boss"), (&peer_id, "peer"), (&admin_id, "admin")] {
        let path = format!("/users/{id}");
        for (method, path, body) in [
            ("PATCH", path.clone(), change(name, "user")),
            ("PUT", format!("{path}/projects"), json!({ "project_ids": [] })),
            ("POST", format!("{path}/reset-password"), Value::Null),
            ("POST", format!("{path}/reset-2fa"), Value::Null),
        ] {
            app.call(&admin, method, &path, body).await.expect(StatusCode::FORBIDDEN);
        }
        if id != &admin_id {
            app.call(&admin, "DELETE", &path, Value::Null).await.expect(StatusCode::FORBIDDEN);
        }
    }
    // Nobody is raised above an ordinary user.
    let dev = format!("/users/{dev_id}");
    for role in ["project_admin", "office_admin", "superadmin"] {
        app.call(&admin, "PATCH", &dev, change("dev", role)).await.expect(StatusCode::FORBIDDEN);
        let input =
            json!({ "username": "new", "email": "new@example.com", "name": "x", "role": role });
        app.call(&admin, "POST", "/users", input).await.expect(StatusCode::FORBIDDEN);
    }

    let (_, office) = app.account(&boss, "office@example.com", "office_admin").await;
    let project = app.project(&boss, "P").await;
    let members = format!("/projects/{}/members", id(&project));
    let reset = format!("{dev}/reset-password");
    let reset_2fa = format!("{dev}/reset-2fa");
    for role in ["owner", "infra_bo", "app_bo"] {
        let team = json!({ "members": [{ "user_id": dev_id, "role": role }] });
        app.call(&boss, "PUT", &members, team).await.expect(StatusCode::NO_CONTENT);
        for path in [&reset, &reset_2fa] {
            app.call(&office, "POST", path, Value::Null)
                .await
                .expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
        }
        for actor in [&admin, &boss] {
            app.call(actor, "POST", &reset, Value::Null).await.expect(StatusCode::OK);
            app.call(actor, "POST", &reset_2fa, Value::Null).await.expect(StatusCode::NO_CONTENT);
        }
    }
    let none = json!({ "project_ids": [] });
    app.call(&admin, "PUT", &format!("{dev}/projects"), none).await.expect(StatusCode::NO_CONTENT);

    // Legacy group permissions are inert, including during account recovery.
    let group = app
        .call(&boss, "POST", "/groups", json!({"name":"Legacy","permissions":[]}))
        .await
        .expect(StatusCode::CREATED);
    sqlx::query("UPDATE permission_groups SET permissions = ARRAY['secrets.view','secrets.edit'] WHERE id = $1")
        .bind(id(&group).parse::<uuid::Uuid>().unwrap()).execute(&app.db).await.unwrap();
    let path = format!("/groups/{}/members", id(&group));
    app.call(&boss, "PUT", &path, json!({"user_ids":[dev_id]}))
        .await
        .expect(StatusCode::NO_CONTENT);
    app.call(&office, "POST", &reset, Value::Null).await.expect(StatusCode::OK);
    app.call(&admin, "PATCH", &dev, change("dev", "user")).await.expect(StatusCode::OK);
    app.call(&admin, "DELETE", &dev, Value::Null).await.expect(StatusCode::NO_CONTENT);
    for path in ["/backups", "/audit"] {
        app.get(&admin, path).await.expect(StatusCode::FORBIDDEN);
    }
    app.call(&admin, "PATCH", "/settings/appearance", json!({ "theme_color": "blue" }))
        .await
        .expect(StatusCode::FORBIDDEN);
}

#[sqlx::test]
async fn membership_changes_recheck_ownership_after_waiting_for_the_project(db: PgPool) {
    use tokio::time::{Duration, sleep, timeout};

    let app = App::new(db, TwoFactorPolicy::Optional);
    let boss = app.admin().await;
    let project = app.project(&boss, "P1").await;
    let path = format!("/projects/{}/members", id(&project));
    let (owner_id, owner) = app.account(&boss, "owner@example.com", "user").await;
    let (editor_id, editor) = app.account(&boss, "editor@example.com", "it").await;
    let (target, _) = app.account(&boss, "target@example.com", "user").await;

    for (caller, cookie, before, after) in [
        (&owner_id, &owner, None, Some("member")),
        (&editor_id, &editor, None, Some("infra_bo")),
        (&editor_id, &editor, Some("app_bo"), None),
        (&editor_id, &editor, Some("infra_bo"), Some("member")),
    ] {
        let team = |caller_role: &str, target_role: Option<&str>| {
            let mut members = vec![json!({"user_id":caller,"role":caller_role})];
            if let Some(role) = target_role {
                members.push(json!({"user_id":target,"role":role}));
            }
            json!({"members":members})
        };
        app.call(&boss, "PUT", &path, team("owner", before)).await.expect(StatusCode::NO_CONTENT);
        let mut tx = app.db.begin().await.unwrap();
        sqlx::query("SELECT 1 FROM projects WHERE id = $1 FOR UPDATE")
            .bind(id(&project).parse::<uuid::Uuid>().unwrap())
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE project_members SET role = 'member' WHERE project_id = $1 AND user_id = $2",
        )
        .bind(id(&project).parse::<uuid::Uuid>().unwrap())
        .bind(caller.parse::<uuid::Uuid>().unwrap())
        .execute(&mut *tx)
        .await
        .unwrap();

        // Authentication still sees Owner. Commit the demotion only once the handler is blocked.
        let demote = async {
            while !sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM pg_locks
                 WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))",
            )
            .fetch_one(&mut *tx)
            .await
            .unwrap()
            {
                sleep(Duration::from_millis(5)).await;
            }
            tx.commit().await.unwrap();
        };
        let request = app.call(cookie, "PUT", &path, team("member", after));
        let (reply, ()) = tokio::join!(request, async {
            timeout(Duration::from_secs(5), demote).await.expect("membership update never blocked")
        });
        reply.expect(StatusCode::FORBIDDEN);
    }
}

#[sqlx::test]
async fn account_project_removals_protect_owners_and_bos_per_project(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let boss = app.admin().await;
    let (_, admin) = app.account(&boss, "admin@example.com", "project_admin").await;
    let (office_id, office) = app.account(&boss, "office@example.com", "office_admin").await;
    let (target, _) = app.account(&boss, "target@example.com", "user").await;
    let group = app
        .call(&boss, "POST", "/groups", json!({"name":"Managers","permissions":["projects.edit"]}))
        .await
        .expect(StatusCode::CREATED);
    app.call(
        &boss,
        "PUT",
        &format!("/groups/{}/members", id(&group)),
        json!({"user_ids":[office_id]}),
    )
    .await
    .expect(StatusCode::NO_CONTENT);

    let first = app.project(&boss, "P1").await;
    let second = app.project(&boss, "P2").await;
    let path = format!("/users/{target}/projects");
    let set_team = async |project: &Value, caller_role: &str, role: &str| {
        let members = json!({"members":[{"user_id":office_id,"role":caller_role},{"user_id":target,"role":role}]});
        app.call(&boss, "PUT", &format!("/projects/{}/members", id(project)), members)
            .await
            .expect(StatusCode::NO_CONTENT);
    };
    let none = json!({"project_ids":[]});
    set_team(&first, "owner", "owner").await;
    app.call(&office, "PUT", &path, none.clone()).await.expect(StatusCode::FORBIDDEN);

    for role in ["infra_bo", "app_bo"] {
        for actor in [&admin, &boss] {
            set_team(&first, "owner", role).await;
            set_team(&second, "member", role).await;
            app.call(&office, "PUT", &path, none.clone()).await.expect(StatusCode::FORBIDDEN);
            for project in [&first, &second] {
                let members = app
                    .get(&boss, &format!("/projects/{}/members", id(project)))
                    .await
                    .expect(StatusCode::OK);
                assert!(
                    members
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|m| m["id"] == target && m["role"] == role)
                );
            }
            let keep_second = json!({"project_ids":[second["id"]]});
            app.call(&office, "PUT", &path, keep_second).await.expect(StatusCode::NO_CONTENT);
            let users = app.get(&boss, "/users").await.expect(StatusCode::OK);
            let account = users.as_array().unwrap().iter().find(|u| u["id"] == target).unwrap();
            assert_eq!(account["project_ids"], json!([second["id"]]));
            app.call(actor, "PUT", &path, none.clone()).await.expect(StatusCode::NO_CONTENT);
        }
    }
}

#[sqlx::test]
async fn superadmin_views_the_app_as_another_account(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let boss = app.admin().await;
    let shown = app.project(&boss, "SHOWN").await;
    app.project(&boss, "HIDDEN").await;
    let (an, an_cookie) = app.account(&boss, "an@example.com", "user").await;
    let (_, manager) = app.account(&boss, "manager@example.com", "project_admin").await;
    let projects = json!({ "project_ids": [id(&shown)] });
    app.call(&boss, "PUT", &format!("/users/{an}/projects"), projects)
        .await
        .expect(StatusCode::NO_CONTENT);
    let me = app.get(&boss, "/auth/me").await.expect(StatusCode::OK);
    let boss_id = id(&me["user"]).to_owned();
    assert!(me.get("viewer").is_none());

    let view = json!({ "user_id": an });
    for cookie in [&an_cookie, &manager] {
        app.call(cookie, "POST", "/auth/view-as", view.clone())
            .await
            .expect_error(StatusCode::FORBIDDEN, "forbidden");
    }
    app.call(&boss, "POST", "/auth/view-as", json!({ "user_id": boss_id }))
        .await
        .expect(StatusCode::UNPROCESSABLE_ENTITY);
    app.call(&boss, "POST", "/auth/view-as", json!({ "user_id": uuid::Uuid::nil() }))
        .await
        .expect(StatusCode::NOT_FOUND);

    // What the viewed person still has to do does not stop the viewer.
    sqlx::query("UPDATE users SET must_change_password = true WHERE id = $1::uuid")
        .bind(&an)
        .execute(&app.db)
        .await
        .unwrap();
    app.call(&boss, "POST", "/auth/view-as", view.clone()).await.expect(StatusCode::NO_CONTENT);
    let me = app.get(&boss, "/auth/me").await.expect(StatusCode::OK);
    assert_eq!(me["user"]["id"], an.as_str());
    assert_eq!(me["viewer"]["id"], boss_id.as_str());
    assert_eq!(me["next_step"], Value::Null);
    assert_eq!(me["permissions"], json!([]));
    let seen = app.get(&boss, "/projects").await.expect(StatusCode::OK);
    assert_eq!(seen.as_array().unwrap().len(), 1, "{seen}");
    app.get(&boss, "/users").await.expect(StatusCode::FORBIDDEN);

    // Nothing can be changed in someone else's name, not even by starting another view.
    for (method, path, body) in [
        ("PATCH", "/auth/profile", json!({ "name": "X" })),
        ("POST", "/auth/password", json!({ "current_password": "a", "new_password": "b" })),
        ("POST", "/auth/view-as", json!({ "user_id": boss_id })),
        ("POST", "/projects", json!({ "code": "X", "name": "X", "description": "" })),
        ("DELETE", "/auth/avatar", Value::Null),
    ] {
        app.call(&boss, method, path, body).await.expect_error(StatusCode::FORBIDDEN, "view_only");
    }

    app.call(&boss, "DELETE", "/auth/view-as", Value::Null).await.expect(StatusCode::NO_CONTENT);
    let me = app.get(&boss, "/auth/me").await.expect(StatusCode::OK);
    assert_eq!(me["user"]["id"], boss_id.as_str());
    let log: Vec<(String, uuid::Uuid)> = sqlx::query_as(
        "SELECT action, actor_id FROM audit_log WHERE action LIKE '%view_as' ORDER BY id",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    let names: Vec<_> = log.iter().map(|(action, _)| action.as_str()).collect();
    assert_eq!(names, ["view_as", "end_view_as"]);
    assert!(log.iter().all(|(_, actor)| actor.to_string() == boss_id));

    // Locking the viewed account ends the view, and a locked account cannot be viewed.
    app.call(&boss, "POST", "/auth/view-as", view.clone()).await.expect(StatusCode::NO_CONTENT);
    sqlx::query("UPDATE users SET active = false WHERE id = $1::uuid")
        .bind(&an)
        .execute(&app.db)
        .await
        .unwrap();
    let me = app.get(&boss, "/auth/me").await.expect(StatusCode::OK);
    assert_eq!(me["user"]["id"], boss_id.as_str());
    app.call(&boss, "POST", "/auth/view-as", view.clone())
        .await
        .expect(StatusCode::UNPROCESSABLE_ENTITY);

    // Losing the role ends it too, and signing out works during a view.
    sqlx::query("UPDATE users SET active = true WHERE id = $1::uuid")
        .bind(&an)
        .execute(&app.db)
        .await
        .unwrap();
    app.call(&boss, "POST", "/auth/view-as", view.clone()).await.expect(StatusCode::NO_CONTENT);
    for role in ["user", "superadmin"] {
        sqlx::query("UPDATE users SET role = $1 WHERE id = $2::uuid")
            .bind(role)
            .bind(&boss_id)
            .execute(&app.db)
            .await
            .unwrap();
        let me = app.get(&boss, "/auth/me").await.expect(StatusCode::OK);
        assert_eq!(me["user"]["id"], boss_id.as_str());
    }
    app.call(&boss, "POST", "/auth/view-as", view).await.expect(StatusCode::NO_CONTENT);
    app.call(&boss, "POST", "/auth/logout", Value::Null).await.expect(StatusCode::NO_CONTENT);
    app.get(&boss, "/auth/me").await.expect(StatusCode::UNAUTHORIZED);
}
