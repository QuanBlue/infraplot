mod common;
use axum::http::StatusCode;
use common::{App, id};
use infraplot::{TwoFactorPolicy, crypto::Cipher, secrets};
use serde_json::{Value, json};
use sqlx::PgPool;

struct World {
    app: App,
    admin: String,
    project: String,
    server: String,
}

impl World {
    /// One project with one fully described cloud server that lacks a VPC and security group.
    async fn new(db: PgPool) -> Self {
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let project = id(&app.project(&admin, "SCORE").await).to_owned();
        let make = async |path: &str, data: Value| {
            let made = app.call(&admin, "POST", path, data).await.expect(StatusCode::CREATED);
            id(made.get("server").unwrap_or(&made)).to_owned()
        };
        let catalog = |kind: &str, name: &str, cloud: bool| json!({"kind":kind,"name":name,"cloud":cloud,"active":true});
        let source = make("/catalog", catalog("source", "Cloud", true)).await;
        let role = make("/catalog", catalog("server_role", "Web", false)).await;
        let network = make("/networks", json!({"name":"LAN","note":""})).await;
        let person = make(
            "/contacts",
            json!({"kind":"person","name":"An","email":"an@example.com","phone":"","department":"","active":true}),
        )
        .await;
        let server = make(
            "/servers",
            json!({"name":"web","vmid":"vm-web","source_id":source,"project_id":project,
                "owner_id":person,"bo_id":person,"role_id":role,"environment":"production",
                "status":"active","os":"Linux","cpu":2,"ram_gb":4,"disk_gb":50,"access":"","note":"",
                "ips":[{"network_id":network,"address":"10.0.0.1","is_primary":true,"note":""}],
                "ports":[{"port":443,"protocol":"tcp","service":"HTTPS"}],"depends_on":[]}),
        )
        .await;
        Self { app, admin, project, server }
    }

    fn path(&self) -> String {
        format!("/projects/{}/completeness", self.project)
    }

    async fn report(&self, cookie: &str) -> Value {
        self.app.get(cookie, &self.path()).await.expect(StatusCode::OK)
    }

    async fn missing(&self) -> Vec<String> {
        let report = self.report(&self.admin).await;
        report["missing"]
            .as_array()
            .unwrap()
            .iter()
            .map(|gap| gap["field"].as_str().unwrap().to_owned())
            .collect()
    }

    fn total(report: &Value, section: &str) -> Option<(u64, u64)> {
        let row = report["sections"].as_array()?.iter().find(|s| s["section"] == section)?;
        Some((row["passed"].as_u64()?, row["applicable"].as_u64()?))
    }

    async fn sql(&self, sql: &'static str) {
        sqlx::raw_sql(sql).execute(&self.app.db).await.unwrap();
    }

    async fn member(&self, email: &str, role: &str) -> String {
        let (user, cookie) = self.app.account(&self.admin, email, "project").await;
        sqlx::query("INSERT INTO project_members (project_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3)")
            .bind(&self.project)
            .bind(&user)
            .bind(role)
            .execute(&self.app.db)
            .await
            .unwrap();
        cookie
    }

    async fn mark(&self, cookie: &str, body: Value) -> common::Reply {
        self.app.call(cookie, "PUT", &self.path(), body).await
    }
}

#[sqlx::test]
async fn every_check_can_fail_and_pass(db: PgPool) {
    let w = World::new(db).await;
    // No contact is set, so there is nobody who could be inactive.
    assert_eq!(w.missing().await, ["owner", "bo", "map", "docs", "cloud_network"]);
    let report = w.report(&w.admin).await;
    assert_eq!(World::total(&report, "project"), Some((0, 4)));
    assert_eq!(World::total(&report, "servers"), Some((6, 7)));
    assert_eq!(World::total(&report, "domains"), None);
    assert_eq!(report["score"], 43, "(0/4 + 6/7) / 2");
    let list = w.app.get(&w.admin, "/completeness").await.expect(StatusCode::OK);
    assert_eq!(list[&w.project], json!({"score":43,"missing":5}));

    w.sql(
        "UPDATE projects SET owner_id = (SELECT id FROM contacts), bo_id = (SELECT id FROM contacts);
         INSERT INTO maps (id, project_id, name) SELECT gen_random_uuid(), id, 'map' FROM projects;
         INSERT INTO project_docs (id, project_id, title) SELECT gen_random_uuid(), id, 'doc' FROM projects;
         INSERT INTO domains (id, project_id, kind, name, expires_on)
            SELECT gen_random_uuid(), p.id, k, 'record', current_date
            FROM projects p, unnest(ARRAY['domain','ssl','license']) k;
         UPDATE catalog SET cloud = false;",
    )
    .await;
    let report = w.report(&w.admin).await;
    assert_eq!(report["missing"], json!([]));
    assert_eq!(report["score"], 100);
    assert_eq!(World::total(&report, "project"), Some((5, 5)));
    assert_eq!(World::total(&report, "servers"), Some((6, 6)), "no VPC needed outside the cloud");
    assert_eq!(World::total(&report, "domains"), Some((2, 2)));

    w.sql(
        "UPDATE contacts SET active = false; UPDATE maps SET archived = true;
         UPDATE project_docs SET status = 'draft';
         UPDATE domains SET expires_on = NULL WHERE kind IN ('domain', 'license');
         UPDATE servers SET cpu = NULL, ram_gb = NULL, disk_gb = NULL,
            reviewed_at = now() - interval '3 years';
         DELETE FROM server_ports; DELETE FROM ip_addresses;",
    )
    .await;
    let os = w.app.cipher.encrypt_text(&format!("servers.os:{}", w.server), " ").unwrap();
    sqlx::query("UPDATE servers SET os = $1").bind(os).execute(&w.app.db).await.unwrap();
    assert_eq!(
        w.missing().await,
        ["map", "docs", "contacts", "ip", "os", "cpu", "ram", "disk", "ports", "expiry"]
    );
}

#[sqlx::test]
async fn security_groups_count_as_network_and_ports(db: PgPool) {
    let w = World::new(db).await;
    w.sql("DELETE FROM server_ports").await;
    let group = uuid::Uuid::now_v7();
    let rules = async |rules: Value| {
        w.app
            .cipher
            .encrypt_json(&format!("project_security_groups.rules:{group}"), &rules)
            .unwrap()
    };
    let name =
        w.app.cipher.encrypt_text(&format!("project_security_groups.name:{group}"), "web").unwrap();
    sqlx::query(
        "INSERT INTO project_security_groups (id, project_id, name, rules) VALUES ($1, $2::uuid, $3, $4)",
    )
    .bind(group)
    .bind(&w.project)
    .bind(name)
    .bind(rules(json!([])).await)
    .execute(&w.app.db)
    .await
    .unwrap();
    sqlx::query("UPDATE servers SET security_group_ids = ARRAY[$1]")
        .bind(group)
        .execute(&w.app.db)
        .await
        .unwrap();
    assert_eq!(w.missing().await[4..], ["ports"], "an empty group is a network but no rule");
    sqlx::query("UPDATE project_security_groups SET rules = $1")
        .bind(rules(json!([{"port":"443"}])).await)
        .execute(&w.app.db)
        .await
        .unwrap();
    assert_eq!(w.missing().await.len(), 4);
}

#[sqlx::test]
async fn only_visible_active_projects_and_servers_count(db: PgPool) {
    let w = World::new(db).await;
    let (_, outsider) = w.app.account(&w.admin, "outsider@example.com", "project").await;
    let list = async |cookie: &str| w.app.get(cookie, "/completeness").await.expect(StatusCode::OK);
    assert_eq!(list(&outsider).await, json!({}));
    w.app.get(&outsider, &w.path()).await.expect(StatusCode::NOT_FOUND);
    w.mark(&outsider, json!({"field":"owner","record":null,"not_applicable":true}))
        .await
        .expect(StatusCode::NOT_FOUND);

    w.sql("UPDATE servers SET status = 'retired'").await;
    let report = w.report(&w.admin).await;
    assert_eq!(World::total(&report, "servers"), None);
    w.mark(&w.admin, json!({"field":"ip","record":w.server,"not_applicable":true}))
        .await
        .expect(StatusCode::NOT_FOUND);

    for sql in [
        "UPDATE projects SET archived = true",
        "UPDATE projects SET archived = false, deleted_at = now()",
    ] {
        w.sql(sql).await;
        assert_eq!(list(&w.admin).await, json!({}));
        w.app.get(&w.admin, &w.path()).await.expect(StatusCode::NOT_FOUND);
        w.mark(&w.admin, json!({"field":"owner","record":null,"not_applicable":true}))
            .await
            .expect(StatusCode::NOT_FOUND);
    }
}

#[sqlx::test]
async fn restricted_docs_change_nothing_for_anyone(db: PgPool) {
    let w = World::new(db).await;
    let member = w.member("member@example.com", "member").await;
    let before = (w.report(&member).await, w.report(&w.admin).await);
    w.sql(
        "INSERT INTO project_docs (id, project_id, title, restricted)
         SELECT gen_random_uuid(), id, 'private', true FROM projects",
    )
    .await;
    assert_eq!((w.report(&member).await, w.report(&w.admin).await), before);
    w.sql("UPDATE project_docs SET restricted = false").await;
    assert_ne!(w.report(&member).await, before.0);
}

#[sqlx::test]
async fn marks_need_edit_rights_and_are_audited(db: PgPool) {
    let w = World::new(db).await;
    let member = w.member("member@example.com", "member").await;
    let bo = w.member("bo@example.com", "infra_bo").await;
    let owner = w.member("owner@example.com", "owner").await;
    let one = json!({"field":"cloud_network","record":w.server,"not_applicable":true,"reason":"legacy network"});
    for cookie in [&member, &bo] {
        w.mark(cookie, one.clone()).await.expect(StatusCode::FORBIDDEN);
    }
    w.mark(&owner, one.clone()).await.expect(StatusCode::NO_CONTENT);
    w.mark(&owner, one.clone()).await.expect(StatusCode::NO_CONTENT); // Same again: no new entry.
    w.mark(&owner, json!({"field":"docs","record":null,"not_applicable":true}))
        .await
        .expect(StatusCode::NO_CONTENT);
    let report = w.report(&owner).await;
    assert_eq!(World::total(&report, "servers"), Some((6, 6)));
    assert_eq!(World::total(&report, "project"), Some((0, 3)));
    assert_eq!(report["marks"][0]["reason"], "legacy network");
    assert_eq!(w.report(&member).await["marks"][0]["reason"], "");

    // The wrong kind of record, another project's record, and an unknown check.
    let other = id(&w.app.project(&w.admin, "OTHER").await).to_owned();
    for (path, body, status) in [
        (w.path(), json!({"field":"owner","record":w.server,"not_applicable":true}), 422),
        (w.path(), json!({"field":"expiry","record":w.server,"not_applicable":true}), 404),
        (w.path(), json!({"field":"nonsense","record":null,"not_applicable":true}), 422),
        (
            format!("/projects/{other}/completeness"),
            json!({"field":"ip","record":w.server,"not_applicable":true}),
            404,
        ),
    ] {
        let reply = w.app.call(&w.admin, "PUT", &path, body.clone()).await;
        assert_eq!(reply.status.as_u16(), status, "{body}");
    }

    let undo = json!({"field":"cloud_network","record":w.server,"not_applicable":false});
    w.mark(&owner, undo.clone()).await.expect(StatusCode::NO_CONTENT);
    w.mark(&owner, undo).await.expect(StatusCode::NO_CONTENT);
    let page =
        w.app.get(&w.admin, "/audit?entity=project&action=update").await.expect(StatusCode::OK);
    let entries = page["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 3, "{page}");
    assert_eq!(entries[0]["actor_email"], "owner@example.com");
    assert_eq!(entries[0]["detail"]["before"]["not_applicable"], "cloud_network");
    assert_eq!(entries[0]["detail"]["after"]["not_applicable"], Value::Null);
    assert_eq!(entries[2]["detail"]["after"]["record_name"], "web");
    assert_eq!(entries[2]["detail"]["after"]["name"], "SCORE");
}

#[sqlx::test]
async fn marks_follow_key_rotation_and_leave_with_the_record(db: PgPool) {
    let w = World::new(db).await;
    let mark = async |field: &str, record: Value| {
        w.mark(
            &w.admin,
            json!({"field":field,"record":record,"not_applicable":true,"reason":"why"}),
        )
        .await
        .expect(StatusCode::NO_CONTENT)
    };
    let count = async || -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM completeness_marks")
            .fetch_one(&w.app.db)
            .await
            .unwrap()
    };
    mark("ip", json!(w.server)).await;
    let next = Cipher::from_hex(&"09".repeat(32)).unwrap();
    secrets::rotate_key(&w.app.db, &w.app.cipher, &next).await.unwrap();
    let (mark_id, stored): (String, String) =
        sqlx::query_as("SELECT id::text, reason FROM completeness_marks")
            .fetch_one(&w.app.db)
            .await
            .unwrap();
    let context = format!("completeness_marks.reason:{mark_id}");
    assert_eq!(next.decrypt_text(&context, &stored).unwrap(), "why");
    assert!(w.app.cipher.decrypt_text(&context, &stored).is_err());
    secrets::rotate_key(&w.app.db, &next, &w.app.cipher).await.unwrap();

    // Moving a server drops its marks, so they do not come back if it returns.
    let other = id(&w.app.project(&w.admin, "OTHER").await).to_owned();
    for project in [&other, &w.project] {
        sqlx::query("UPDATE servers SET project_id = $1::uuid")
            .bind(project)
            .execute(&w.app.db)
            .await
            .unwrap();
    }
    assert_eq!(count().await, 0);

    mark("ip", json!(w.server)).await;
    w.sql("DELETE FROM ip_addresses; DELETE FROM servers;").await;
    assert_eq!(count().await, 0);
    mark("owner", Value::Null).await;
    sqlx::query("DELETE FROM projects WHERE id = $1::uuid")
        .bind(&w.project)
        .execute(&w.app.db)
        .await
        .unwrap();
    assert_eq!(count().await, 0);
}
