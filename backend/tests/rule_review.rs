//! Review of recorded Security Group and firewall rules, tested through the HTTP API.
mod common;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use common::{App, id};
use http_body_util::BodyExt;
use infraplot::{TwoFactorPolicy, crypto::Cipher, secrets};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

struct Setup {
    app: App,
    admin: String,
    project: String,
    base: Value,
}
impl Setup {
    async fn new(db: PgPool) -> Self {
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let make = async |path: &str, body: Value| {
            let row = app.call(&admin, "POST", path, body).await.expect(StatusCode::CREATED);
            row["id"].clone()
        };
        let catalog = |kind: &str| json!({"kind":kind,"name":kind,"cloud":false,"active":true});
        let source = make("/catalog", catalog("source")).await;
        let role = make("/catalog", catalog("server_role")).await;
        let owner = make("/contacts", json!({"kind":"person","name":"An","email":"an@example.com","phone":"","department":"","active":true})).await;
        let network = make("/networks", json!({"name":"LAN","note":""})).await;
        let project = id(&app.project(&admin, "P1").await).to_owned();
        let base = json!({"source_id":source,"role_id":role,"owner_id":owner,"bo_id":owner,"network":network});
        Self { app, admin, project, base }
    }
    async fn post(&self, path: &str, body: Value) -> Value {
        self.app.call(&self.admin, "POST", path, body).await.expect(StatusCode::CREATED)
    }
    async fn server(&self, name: &str, ip: &str, status: &str, groups: &[&Value]) -> Value {
        let b = &self.base;
        self.post("/servers", json!({
            "name":name,"vmid":format!("vm-{name}"),"source_id":b["source_id"],"project_id":self.project,
            "owner_id":b["owner_id"],"bo_id":b["bo_id"],"role_id":b["role_id"],"location_id":null,
            "environment":"production","status":status,"os":"","cpu":2,"ram_gb":null,"disk_gb":null,
            "access":"","note":"","security_group_ids":groups,"elastic_ip":"","ports":[],"depends_on":[],
            "ips":[{"network_id":b["network"],"address":ip,"is_primary":true,"note":""}],
        })).await
    }
    async fn sg(&self, name: &str, rules: Value) -> Value {
        let path = format!("/projects/{}/security-groups", self.project);
        self.post(&path, json!({"name":name,"sg_id":format!("sg-{name}"),"rules":rules})).await
    }
    async fn firewall(&self, project: Option<&str>, change: Value) -> Value {
        let mut input = json!({"project_id":project,"direction":"inbound","action":"allow","source":"0.0.0.0/0",
            "destination":"10.0.0.1","port":"443","protocol":"tcp","status":"active"});
        for (key, value) in change.as_object().unwrap() {
            input[key] = value.clone();
        }
        self.post("/firewall", input).await
    }
    async fn member(&self, name: &str, role: &str) -> String {
        let (uid, cookie) =
            self.app.account(&self.admin, &format!("{name}@example.com"), "project").await;
        let members = json!({"members":[{"user_id":uid,"role":role}]});
        self.app
            .call(&self.admin, "PUT", &format!("/projects/{}/members", self.project), members)
            .await
            .expect(StatusCode::NO_CONTENT);
        cookie
    }
    async fn findings(&self, cookie: &str) -> Vec<Value> {
        let rows = self.app.get(cookie, "/rule-review").await.expect(StatusCode::OK);
        rows.as_array().unwrap().clone()
    }
    /// The only finding of this kind on this record.
    async fn one(&self, record: &Value, kind: &str) -> Value {
        let mut rows = self.findings(&self.admin).await;
        rows.retain(|f| f["record_id"] == record["id"] && f["kind"] == kind);
        assert_eq!(rows.len(), 1, "{kind}: {rows:?}");
        rows.remove(0)
    }
    async fn export(&self, cookie: &str, query: &str) -> Vec<Vec<String>> {
        use calamine::{Reader, Xlsx};
        let request = Request::get(format!("/api/v1/rule-review/export{query}"))
            .header(header::COOKIE, cookie)
            .body(Body::empty())
            .unwrap();
        let response = self.app.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let mut book: Xlsx<_> = Xlsx::new(std::io::Cursor::new(bytes)).unwrap();
        let sheet = book.worksheet_range_at(0).unwrap().unwrap();
        sheet.rows().skip(1).map(|r| r.iter().map(ToString::to_string).collect()).collect()
    }
}
fn rule(direction: &str, protocol: &str, port: &str, target: &str) -> Value {
    json!({"direction":direction,"protocol":protocol,"port":port,"cidr_or_sg":target})
}
fn kinds(rows: &[Value], record: &Value) -> Vec<String> {
    let mut found: Vec<_> = rows
        .iter()
        .filter(|f| f["record_id"] == record["id"])
        .map(|f| format!("{} {}", f["kind"].as_str().unwrap(), f["severity"].as_str().unwrap()))
        .collect();
    found.sort();
    found
}

#[sqlx::test]
async fn security_group_findings(db: PgPool) {
    let s = Setup::new(db).await;
    let quiet = s
        .sg(
            "quiet",
            json!([
                rule("inbound", "tcp", "80,443", "0.0.0.0/0"),
                rule("inbound", "tcp", "443", "::/0"),
                rule("inbound", "tcp", "22", "10.0.0.0/8"),
                rule("outbound", "all", "All", "0.0.0.0/0"),
            ]),
        )
        .await;
    let app = s
        .sg(
            "app, api",
            json!([
                rule("inbound", "tcp", "22", "0.0.0.0/0"),
                rule("inbound", "tcp", "22-22", "0.0.0.0/0"),
                rule("inbound", "tcp", "", "::/0"),
                rule("inbound", "udp", "53", "10.0.0.0/8"),
                rule("inbound", "udp", "53", "10.1.0.0/16"),
                rule("inbound", "tcp", "53", "10.1.0.0/16"),
                rule("inbound", "tcp", "8443", "quiet (sg-quiet)"),
            ]),
        )
        .await;
    // A group name may hold a comma and still be a valid reference.
    let refs = s.sg("refs", json!([rule("inbound", "tcp", "443", "app, api")])).await;
    s.server("web", "10.0.0.1", "active", &[&quiet["id"], &app["id"]]).await;
    s.server("old", "10.0.0.2", "retired", &[&refs["id"]]).await;
    let rows = s.findings(&s.admin).await;
    assert_eq!(kinds(&rows, &quiet), Vec::<String>::new());
    assert_eq!(
        kinds(&rows, &app),
        ["covered low", "duplicate low", "sensitive high", "wide critical"]
    );
    assert_eq!(kinds(&rows, &refs), ["unused info"], "a retired server does not count");
    let ssh = s.one(&app, "sensitive").await;
    assert_eq!((&ssh["servers"], &ssh["detail"]), (&json!(["web"]), &json!("SSH (22)")));
    assert_eq!(rows[0]["severity"], "critical", "most severe first");

    // Deleting a group leaves references behind. Imported rules may be malformed.
    let quiet_path = format!("/security-groups/{}", id(&quiet));
    s.app.call(&s.admin, "DELETE", &quiet_path, Value::Null).await.expect(StatusCode::NO_CONTENT);
    assert_eq!(s.one(&app, "missing").await["severity"], "medium");
    let context = format!("project_security_groups.rules:{}", id(&refs));
    for (rules, want) in [
        (json!([{"port":"22","cidr_or_sg":"0.0.0.0/0"}]), vec!["unknown info", "unused info"]),
        (json!([rule("inbound", "tcp", "ssh", "0.0.0.0/0")]), vec!["unknown info", "unused info"]),
        (json!([rule("inbound", "gre", "", "10.0.0.1")]), vec!["unknown info", "unused info"]),
        (json!({"odd":true}), vec!["unknown info", "unused info"]),
        (json!([rule("INBOUND", "TCP", "2375", "")]), vec!["sensitive critical", "unused info"]),
        (json!(null), vec!["unused info"]),
    ] {
        sqlx::query("UPDATE project_security_groups SET rules = $1 WHERE id = $2::text::uuid")
            .bind(s.app.cipher.encrypt_json(&context, &rules).unwrap())
            .bind(id(&refs))
            .execute(&s.app.db)
            .await
            .unwrap();
        assert_eq!(kinds(&s.findings(&s.admin).await, &refs), want, "{rules}");
    }
}

#[sqlx::test]
async fn firewall_findings(db: PgPool) {
    let s = Setup::new(db).await;
    let p = Some(s.project.as_str());
    let group = s.sg("web", json!([])).await;
    s.server("web-01", "10.0.0.1", "active", &[&group["id"]]).await;
    let redis = json!({"port":"6379","destination":"web-01 (10.0.0.1)"});
    let active = s.firewall(p, redis.clone()).await;
    let twin = s.firewall(p, json!({"port":"6379-6379","destination":"10.0.0.1/32"})).await;
    let mut draft = redis.clone();
    draft["status"] = json!("draft");
    let draft = s.firewall(p, draft).await;
    let mut closed = redis.clone();
    closed["status"] = json!("closed");
    let closed = s.firewall(p, closed).await;
    let mut deny = redis;
    deny["action"] = json!("deny");
    let deny = s.firewall(p, deny).await;
    let normal = s.firewall(p, json!({"destination":"VIP 10.0.0.1","port":"80, 443,"})).await;
    let wide = s.firewall(p, json!({"source":"vpc-a (10.0.0.0/16)","destination":"web"})).await;
    let narrow = s.firewall(p, json!({"source":"10.0.3.0/24","destination":"web"})).await;
    let natted = s
        .firewall(p, json!({"source":"10.0.3.0/24","destination":"web","nat_private":"10.0.0.1"}))
        .await;
    let zone = s.firewall(p, json!({"source":"DMZ","port":"22"})).await;
    let egress = s.firewall(p, json!({"direction":"outbound","source":"any","destination":"any","port":"","protocol":"any"})).await;
    let shared = s.firewall(None, json!({"port":"3306","destination":"sg-far"})).await;
    let rows = s.findings(&s.admin).await;
    for (record, want) in [
        (&active, vec!["sensitive critical"]),
        (&twin, vec!["duplicate low", "sensitive critical"]),
        (&draft, vec!["sensitive critical"]),
        (&closed, vec![]),
        (&deny, vec![]),
        (&normal, vec![]),
        (&wide, vec![]),
        (&narrow, vec!["covered low"]),
        (&natted, vec![]),
        (&zone, vec!["unknown info"]),
        (&egress, vec![]),
        (&shared, vec!["missing info", "sensitive high"]),
    ] {
        assert_eq!(kinds(&rows, record), want, "{record}");
    }
    let status =
        |r: &Value| rows.iter().find(|f| f["record_id"] == r["id"]).unwrap()["status"].clone();
    assert_eq!((status(&draft), status(&active)), (json!("draft"), json!("active")));
    let of =
        |r: &Value| rows.iter().find(|f| f["record_id"] == r["id"]).unwrap()["servers"].clone();
    assert_eq!(
        (of(&active), of(&narrow), of(&shared)),
        (json!(["web-01"]), json!(["web-01"]), json!([]))
    );
}

#[sqlx::test]
async fn visibility_and_permission_follow_the_records(db: PgPool) {
    let s = Setup::new(db).await;
    let open = json!([rule("inbound", "tcp", "22", "0.0.0.0/0")]);
    let group = s.sg("web", open.clone()).await;
    let hidden = id(&s.app.project(&s.admin, "HIDDEN").await).to_owned();
    s.post(&format!("/projects/{hidden}/security-groups"), json!({"name":"secret","rules":open}))
        .await;
    s.firewall(Some(&hidden), json!({"port":"22"})).await;
    let shared = s.firewall(None, json!({"port":"22"})).await;
    let member = s.member("reader", "member").await;
    let path =
        format!("/rule-review/{}", s.one(&group, "sensitive").await["key"].as_str().unwrap());
    let reason = json!({"reason":"bastion"});

    let rows = s.findings(&member).await;
    assert!(rows.iter().all(|f| f["project_id"] != json!(hidden) && f["editable"] == false));
    assert!(rows.iter().any(|f| f["project_id"] == json!(s.project)));
    assert!(
        rows.iter().any(|f| f["record_id"] == shared["id"]),
        "shared records are listed for everyone"
    );
    assert_eq!(s.export(&member, "").await.len(), rows.len());
    s.app.call(&member, "POST", &path, reason.clone()).await.expect(StatusCode::FORBIDDEN);
    let secret =
        s.findings(&s.admin).await.into_iter().find(|f| f["project_id"] == json!(hidden)).unwrap();
    let secret = format!("/rule-review/{}", secret["key"].as_str().unwrap());
    s.app.call(&member, "POST", &secret, reason.clone()).await.expect(StatusCode::NOT_FOUND);

    // The project owner edits its records, but not the shared ones.
    let owner = s.member("owner", "owner").await;
    s.app.call(&owner, "POST", &path, reason.clone()).await.expect(StatusCode::NO_CONTENT);
    s.app.call(&owner, "DELETE", &path, Value::Null).await.expect(StatusCode::NO_CONTENT);
    let key = s.one(&shared, "sensitive").await["key"].as_str().unwrap().to_owned();
    s.app
        .call(&owner, "POST", &format!("/rule-review/{key}"), reason)
        .await
        .expect(StatusCode::FORBIDDEN);
    s.app.get("", "/rule-review").await.expect(StatusCode::UNAUTHORIZED);

    s.app
        .call(&s.admin, "DELETE", &format!("/projects/{}", s.project), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
    assert!(s.findings(&s.admin).await.iter().all(|f| f["project_id"] != json!(s.project)));
    s.app.call(&s.admin, "POST", &path, json!({"reason":"x"})).await.expect(StatusCode::NOT_FOUND);
}

#[sqlx::test]
async fn exceptions_end_on_time_and_on_change(db: PgPool) {
    let s = Setup::new(db).await;
    let group = s.sg("web", json!([rule("inbound", "tcp", "22", "0.0.0.0/0")])).await;
    let path =
        format!("/rule-review/{}", s.one(&group, "sensitive").await["key"].as_str().unwrap());
    let post = async |body: Value| s.app.call(&s.admin, "POST", &path, body).await;
    let accepted = async || s.one(&group, "sensitive").await["accepted"].clone();
    post(json!({"reason":"  "})).await.expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
    post(json!({"reason":"x","expires":"2020-01-01"}))
        .await
        .expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
    s.app.call(&s.admin, "DELETE", &path, Value::Null).await.expect(StatusCode::NOT_FOUND);

    post(json!({"reason":"Bastion only","expires":"2999-01-01"}))
        .await
        .expect(StatusCode::NO_CONTENT);
    let saved = accepted().await;
    assert_eq!((&saved["reason"], &saved["accepted_by"]), (&json!("Bastion only"), &json!("boss")));
    assert_eq!(saved["expires"], "2999-01-01");
    post(json!({"reason":"again"})).await.expect(StatusCode::UNPROCESSABLE_ENTITY);

    // Nothing readable at rest, and the decision survives a new key.
    let stored: String = sqlx::query_scalar("SELECT to_jsonb(e)::text FROM rule_exceptions e")
        .fetch_one(&s.app.db)
        .await
        .unwrap();
    assert!(
        !stored.contains("Bastion") && !stored.contains("sensitive") && !stored.contains("boss")
    );
    let next = Cipher::from_hex(&"09".repeat(32)).unwrap();
    secrets::rotate_key(&s.app.db, &s.app.cipher, &next).await.unwrap();
    let (rid, sealed, index): (String, String, Vec<u8>) =
        sqlx::query_as("SELECT id::text, reason, identity_key_bidx FROM rule_exceptions")
            .fetch_one(&s.app.db)
            .await
            .unwrap();
    assert_eq!(
        next.decrypt_text(&format!("rule_exceptions.reason:{rid}"), &sealed).unwrap(),
        "Bastion only"
    );
    assert!(!path.ends_with(&hex::encode(index)), "the lookup key is derived from the new key");
    secrets::rotate_key(&s.app.db, &next, &s.app.cipher).await.unwrap();
    assert_eq!(accepted().await["reason"], "Bastion only");

    // Expired: listed again, nothing left to undo, and it can be accepted anew.
    sqlx::query("UPDATE rule_exceptions SET expires = (now() AT TIME ZONE 'UTC')::date")
        .execute(&s.app.db)
        .await
        .unwrap();
    assert_eq!(accepted().await, Value::Null);
    s.app.call(&s.admin, "DELETE", &path, Value::Null).await.expect(StatusCode::NOT_FOUND);
    post(json!({"reason":"Still needed"})).await.expect(StatusCode::NO_CONTENT);
    assert_eq!(accepted().await["reason"], "Still needed");

    // A note or an equal spelling is not a change. A new source is.
    let mut version = group["version"].clone();
    for (port, target, kept) in [("22-22", "0.0.0.0/0", true), ("22", "::/0", false)] {
        let mut changed = rule("inbound", "tcp", port, target);
        changed["note"] = json!("reviewed");
        let input = json!({"version":version,"name":"web","sg_id":"sg-web","rules":[changed]});
        let row = s
            .app
            .call(&s.admin, "PATCH", &format!("/security-groups/{}", id(&group)), input)
            .await
            .expect(StatusCode::OK);
        version = row["version"].clone();
        assert_eq!(accepted().await.is_null(), !kept, "{port} {target}");
    }

    let details: Vec<(String, String, Value)> = sqlx::query_as(
        "SELECT id::text, action, detail FROM audit_log WHERE entity = 'rule_exception' ORDER BY id",
    )
    .fetch_all(&s.app.db)
    .await
    .unwrap();
    assert_eq!(details.iter().map(|d| d.1.as_str()).collect::<Vec<_>>(), ["accept", "accept"]);
    let context = format!("audit_log.detail:{}", details[0].0);
    let first = s.app.cipher.decrypt_json(&context, &details[0].2).unwrap();
    assert_eq!((&first["reason"], &first["kind"]), (&json!("Bastion only"), &json!("sensitive")));
}

#[sqlx::test]
async fn export_follows_filters_and_neutralizes_formulas(db: PgPool) {
    let s = Setup::new(db).await;
    let p = Some(s.project.as_str());
    s.firewall(p, json!({"source":"=HYPERLINK(\"http://x\")","port":"443"})).await;
    let ssh = s.firewall(p, json!({"port":"22","ticket":"CHG-7"})).await;
    s.firewall(None, json!({"port":"23"})).await;
    let all = s.export(&s.admin, "").await;
    assert_eq!(all.len(), 3);
    assert_eq!((all[0][0].as_str(), all[0][3].as_str()), ("Nghiêm trọng", "Chung"));
    let formula = all.iter().find(|r| r[0] == "Thông tin").unwrap();
    assert!(formula[2].starts_with("'="), "{formula:?}");
    for (query, count) in [
        ("?severity=high", 1),
        ("?severity=", 3),
        ("?kind=unknown", 1),
        ("?project=shared", 1),
        ("?q=chg-7", 1),
        ("?q=nothing", 0),
        ("?status=accepted", 0),
    ] {
        assert_eq!(s.export(&s.admin, query).await.len(), count, "{query}");
    }
    assert_eq!(s.export(&s.admin, &format!("?project={}", s.project)).await.len(), 2);
    let key = s.one(&ssh, "sensitive").await["key"].as_str().unwrap().to_owned();
    s.app
        .call(
            &s.admin,
            "POST",
            &format!("/rule-review/{key}"),
            json!({"reason":"+1 approved","expires":"2999-01-01"}),
        )
        .await
        .expect(StatusCode::NO_CONTENT);
    let accepted = s.export(&s.admin, "?status=accepted").await;
    assert_eq!(accepted.len(), 1);
    assert_eq!(
        (accepted[0][8].as_str(), accepted[0][9].as_str(), accepted[0][11].as_str()),
        ("'+1 approved", "boss", "2999-01-01")
    );
}
