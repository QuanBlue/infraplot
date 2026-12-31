//! Servers, addresses, maps, assets, reports and credentials, tested through the HTTP API.

mod common;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use common::{App, PASSWORD, id};
use http_body_util::BodyExt;
use infraplot::{TwoFactorPolicy, crypto::Cipher, demo, secrets, two_factor::code_at};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;

/// An installation with an administrator and the records a server needs.
struct Setup {
    app: App,
    admin: String,
    cloud: String,
    vcenter: String,
    role: String,
    owner: String,
    network: String,
    project: String,
}

impl Setup {
    async fn new(db: PgPool) -> Self {
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let make = async |path: &str, body: Value| {
            let row = app.call(&admin, "POST", path, body).await.expect(StatusCode::CREATED);
            id(&row).to_owned()
        };
        let catalog = |kind: &str, name: &str, cloud: bool| json!({ "kind": kind, "name": name, "cloud": cloud, "active": true });
        let cloud = make("/catalog", catalog("source", "Cloud", true)).await;
        let vcenter = make("/catalog", catalog("source", "vCenter", false)).await;
        let role = make("/catalog", catalog("server_role", "Web", false)).await;
        let owner = make("/contacts", contact("An", "an@example.com")).await;
        let network = make("/networks", json!({ "name": "LAN", "note": "" })).await;
        let project = id(&app.project(&admin, "P1").await).to_owned();
        Self { app, admin, cloud, vcenter, role, owner, network, project }
    }

    fn server(&self, name: &str, ip: &str) -> Value {
        json!({
            "name": name, "vmid": format!("vm-{name}"), "source_id": self.cloud,
            "project_id": self.project, "owner_id": self.owner, "bo_id": self.owner,
            "role_id": self.role, "location_id": null, "environment": "production",
            "status": "active", "os": "", "cpu": 2, "ram_gb": null, "disk_gb": null,
            "access": "", "note": "",
            "ips": [{ "network_id": self.network, "address": ip, "is_primary": true, "note": "" }],
            "ports": [{ "port": 443, "protocol": "tcp", "service": "HTTPS" }], "depends_on": [],
        })
    }

    async fn post(&self, path: &str, body: Value) -> common::Reply {
        self.app.call(&self.admin, "POST", path, body).await
    }

    async fn enable_two_factor_for(&self, cookie: &str) -> (Vec<u8>, i64) {
        let setup = self
            .app
            .call(cookie, "POST", "/auth/2fa/setup", json!({ "current_password": PASSWORD }))
            .await
            .expect(StatusCode::OK);
        let key = data_encoding::BASE32_NOPAD
            .decode(setup["secret"].as_str().unwrap().as_bytes())
            .unwrap();
        let step = chrono::Utc::now().timestamp() / 30;
        self.app
            .call(cookie, "POST", "/auth/2fa/enable", json!({ "code": code_at(&key, step) }))
            .await
            .expect(StatusCode::OK);
        (key, step)
    }

    async fn add_server(&self, name: &str, ip: &str) -> String {
        let row = self.post("/servers", self.server(name, ip)).await.expect(StatusCode::CREATED);
        id(&row["server"]).to_owned()
    }

    /// A project team member who may only see `self.project`.
    async fn member(&self) -> String {
        let (user, cookie) = self.app.account(&self.admin, "dev@example.com", "project").await;
        let path = format!("/projects/{}/members", self.project);
        self.app
            .call(
                &self.admin,
                "PUT",
                &path,
                json!({ "members": [{"user_id":user,"role":"member"}] }),
            )
            .await
            .expect(StatusCode::NO_CONTENT);
        cookie
    }

    async fn download(&self, cookie: &str, body: Value) -> (StatusCode, Vec<u8>) {
        let request = Request::post("/api/v1/reports/export")
            .header(header::COOKIE, cookie)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = self.app.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        (status, response.into_body().collect().await.unwrap().to_bytes().to_vec())
    }
}

fn contact(name: &str, email: &str) -> Value {
    json!({ "kind": "person", "name": name, "email": email, "phone": "", "department": "", "active": true })
}

fn field(reply: common::Reply) -> Value {
    reply.expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid")["field"].clone()
}

#[sqlx::test]
async fn addresses_and_vmids_are_unique_where_they_must_be(db: PgPool) {
    let s = Setup::new(db).await;
    s.add_server("web", "10.0.0.5").await;
    assert_eq!(field(s.post("/servers", s.server("b", "10.0.0.5")).await), "ips");

    let mut same_vmid = s.server("c", "10.0.0.6");
    same_vmid["vmid"] = json!("vm-web");
    assert_eq!(field(s.post("/servers", same_vmid.clone()).await), "vmid");
    same_vmid["source_id"] = json!(s.vcenter);
    s.post("/servers", same_vmid).await.expect(StatusCode::CREATED);

    // Another isolated network may use the same address.
    let other = s.post("/networks", json!({ "name": "VPC 2", "note": "" })).await;
    let mut elsewhere = s.server("d", "10.0.0.5");
    elsewhere["ips"][0]["network_id"] = other.body["id"].clone();
    s.post("/servers", elsewhere).await.expect(StatusCode::CREATED);

    // A failed save leaves nothing behind.
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM servers").fetch_one(&s.app.db).await.unwrap();
    assert_eq!(count, 3);

    let mut no_vmid = s.server("e", "10.0.0.9");
    no_vmid["vmid"] = json!("");
    assert_eq!(field(s.post("/servers", no_vmid).await), "vmid");
    let mut no_ip = s.server("f", "10.0.0.9");
    no_ip["ips"] = json!([]);
    assert_eq!(field(s.post("/servers", no_ip).await), "ips");
}

#[sqlx::test]
async fn simultaneous_saves_cannot_share_an_address(db: PgPool) {
    let s = Setup::new(db).await;
    let names: Vec<String> = (0..6).map(|n| format!("s{n}")).collect();
    let saves = names.iter().map(|name| s.post("/servers", s.server(name, "10.0.0.7")));
    let replies = futures_util::future::join_all(saves).await;
    let saved = replies.iter().filter(|r| r.status == StatusCode::CREATED).count();
    assert_eq!(saved, 1);
    assert!(replies.iter().all(|r| !r.status.is_server_error()));
}

#[sqlx::test]
async fn servers_can_change_addresses_and_be_retired(db: PgPool) {
    let s = Setup::new(db).await;
    let server = s.add_server("web", "10.0.0.5").await;
    let path = format!("/servers/{server}");
    // Swap which address is the main one, which the database only allows step by step.
    let mut edit = s.server("web", "10.0.0.5");
    edit["ips"][0]["is_primary"] = json!(false);
    edit["ips"].as_array_mut().unwrap().push(
        json!({ "network_id": s.network, "address": "10.0.0.6", "is_primary": true, "note": "" }),
    );
    edit["version"] = json!(1);
    let changed = s.app.call(&s.admin, "PATCH", &path, edit.clone()).await.expect(StatusCode::OK);
    assert_eq!(changed["server"]["primary_ip"], "10.0.0.6");
    assert_eq!(changed["server"]["version"], 2);
    s.app
        .call(&s.admin, "PATCH", &path, edit.clone())
        .await
        .expect_error(StatusCode::CONFLICT, "stale");

    let release = format!("{path}/release-ips");
    assert_eq!(field(s.post(&release, Value::Null).await), "status");
    let bulk = json!({ "ids": [server], "status": "retired" });
    s.post("/servers/bulk", bulk).await.expect(StatusCode::NO_CONTENT);
    let issues = s.app.get(&s.admin, "/issues").await.expect(StatusCode::OK);
    assert!(issues.as_array().unwrap().iter().any(|i| i["issue"] == "retired_with_ip"));
    s.post(&release, Value::Null).await.expect(StatusCode::NO_CONTENT);
    s.add_server("new", "10.0.0.6").await;
    // Without an address it cannot simply come back.
    let bulk = json!({ "ids": [server], "status": "active" });
    assert_eq!(field(s.post("/servers/bulk", bulk).await), "status");
}

#[sqlx::test]
async fn free_addresses_skip_gateway_reservations_and_used_ones(db: PgPool) {
    let s = Setup::new(db).await;
    let prefix = json!({ "network_id": s.network, "cidr": "10.0.0.0/28", "vlan": 10, "gateway": "10.0.0.1", "note": "" });
    let prefix = s.post("/prefixes", prefix).await.expect(StatusCode::CREATED);
    s.add_server("web", "10.0.0.2").await;
    let reserve = json!({ "network_id": s.network, "address": "10.0.0.3", "note": "sắp dùng" });
    s.post("/ips", reserve.clone()).await.expect(StatusCode::CREATED);
    assert_eq!(field(s.post("/ips", reserve).await), "address");
    let free = s.app.get(&s.admin, &format!("/prefixes/{}/free", id(&prefix))).await;
    assert_eq!(free.expect(StatusCode::OK)[0], "10.0.0.4");
    assert_eq!(field(s.post("/servers", s.server("b", "10.0.0.3")).await), "ips");
    for (bad, name) in [
        (
            json!({ "network_id": s.network, "cidr": "10.0.0.1/28", "vlan": null, "gateway": null, "note": "" }),
            "cidr",
        ),
        (
            json!({ "network_id": s.network, "cidr": "10.1.0.0/28", "vlan": null, "gateway": "10.2.0.1", "note": "" }),
            "gateway",
        ),
    ] {
        assert_eq!(field(s.post("/prefixes", bad).await), name);
    }
}

#[sqlx::test]
async fn project_scoped_updates_require_both_projects(db: PgPool) {
    let s = Setup::new(db).await;
    let (uid, editor) = s.app.account(&s.admin, "editor@example.com", "user").await;
    let members = json!({ "members": [{"user_id": uid, "role": "infra_bo"}] });
    let path = format!("/projects/{}/members", s.project);
    s.app.call(&s.admin, "PUT", &path, members).await.expect(StatusCode::NO_CONTENT);
    let hidden = s.app.project(&s.admin, "HIDDEN").await;
    let inputs = [
        ("/domains", json!({"kind":"domain", "name":"app.example.org"})),
        (
            "/firewall",
            json!({
                "direction":"inbound", "action":"allow", "source":"LAN", "destination":"web",
                "port":"443", "protocol":"tcp", "status":"active"
            }),
        ),
    ];
    for (route, mut input) in inputs {
        input["project_id"] = hidden["id"].clone();
        let row = s.post(route, input.clone()).await.expect(StatusCode::CREATED);
        let path = format!("{route}/{}", id(&row));
        input["version"] = row["version"].clone();
        input["project_id"] = json!(s.project);
        s.app.call(&editor, "PATCH", &path, input.clone()).await.expect(StatusCode::FORBIDDEN);
        // An authorized move with the same version succeeds. The editor can now update in place.
        let moved =
            s.app.call(&s.admin, "PATCH", &path, input.clone()).await.expect(StatusCode::OK);
        input["version"] = moved["version"].clone();
        let edited =
            s.app.call(&editor, "PATCH", &path, input.clone()).await.expect(StatusCode::OK);
        input["version"] = edited["version"].clone();
        input["project_id"] = hidden["id"].clone();
        s.app.call(&editor, "PATCH", &path, input.clone()).await.expect(StatusCode::FORBIDDEN);
        // Global server edit rights still require visibility of the destination.
        let group = s
            .post("/groups", json!({"name": route, "permissions": ["servers.edit"]}))
            .await
            .expect(StatusCode::CREATED);
        let members = format!("/groups/{}/members", id(&group));
        s.app
            .call(&s.admin, "PUT", &members, json!({"user_ids": [uid]}))
            .await
            .expect(StatusCode::NO_CONTENT);
        s.app.call(&editor, "PATCH", &path, input).await.expect(StatusCode::NOT_FOUND);
        s.app
            .call(&s.admin, "PUT", &members, json!({"user_ids": []}))
            .await
            .expect(StatusCode::NO_CONTENT);
    }
}

#[sqlx::test]
async fn server_edit_permission_is_limited_to_visible_projects(db: PgPool) {
    let s = Setup::new(db).await;
    let (uid, editor) = s.app.account(&s.admin, "editor@example.com", "user").await;
    let group = s
        .post("/groups", json!({"name":"Editors", "permissions":["servers.edit"]}))
        .await
        .expect(StatusCode::CREATED);
    let members = format!("/groups/{}/members", id(&group));
    s.app
        .call(&s.admin, "PUT", &members, json!({"user_ids":[uid]}))
        .await
        .expect(StatusCode::NO_CONTENT);
    let project = format!("/projects/{}", s.project);
    let groups = format!("{project}/server-groups");
    let input = json!({"name":"Web"});
    let group = s.post(&groups, input.clone()).await.expect(StatusCode::CREATED);
    let path = format!("/server-groups/{}", id(&group));
    for (method, route, body) in [
        ("POST", groups, input.clone()),
        ("PATCH", path.clone(), input.clone()),
        ("DELETE", path.clone(), Value::Null),
        ("POST", format!("{project}/vpcs"), input),
        (
            "POST",
            format!("{project}/services"),
            json!({"kind":"nas","name":"Disk","status":"active"}),
        ),
    ] {
        s.app.call(&editor, method, &route, body).await.expect(StatusCode::NOT_FOUND);
    }
    s.app.call(&s.admin, "DELETE", &path, Value::Null).await.expect(StatusCode::NO_CONTENT);

    let server = s.add_server("web", "10.0.0.5").await;
    let mut domain = json!({"kind":"domain","name":"web.example.org","server_id":server});
    s.app.call(&editor, "POST", "/domains", domain.clone()).await.expect(StatusCode::NOT_FOUND);
    domain["project_id"] = s.app.project(&s.admin, "OTHER").await["id"].clone();
    assert_eq!(field(s.post("/domains", domain.clone()).await), "server_id");
    domain["project_id"] = json!(s.project);
    s.post("/domains", domain).await.expect(StatusCode::CREATED);
}

#[sqlx::test]
async fn infra_bo_cannot_create_directory_entries_by_import(db: PgPool) {
    let s = Setup::new(db).await;
    let (uid, editor) = s.app.account(&s.admin, "editor@example.com", "user").await;
    let members = json!({ "members": [{"user_id": uid, "role": "infra_bo"}] });
    let path = format!("/projects/{}/members", s.project);
    s.app.call(&s.admin, "PUT", &path, members).await.expect(StatusCode::NO_CONTENT);
    for (owner, role, allowed) in [("New", "Web", false), ("An", "New", false), ("An", "Web", true)]
    {
        let csv = format!(
            "name,vmid,source,project,owner,bo,role,network,ips\nweb,vm1,Cloud,P1,{owner},An,{role},LAN,10.0.0.1"
        );
        let request = json!({"csv":csv,"create_missing":true,"commit":true});
        let result =
            s.app.call(&editor, "POST", "/import/servers", request).await.expect(StatusCode::OK);
        assert_eq!(result["saved"], allowed, "{result}");
    }
}

#[sqlx::test]
async fn cloud_exports_accept_only_known_sections(db: PgPool) {
    let s = Setup::new(db).await;
    let base = format!("/projects/{}/cloud-network/export?section=", s.project);
    for section in ["all", "vpcs", "subnets", "peerings", "sgs", "services", "load_balancer", "nas"]
    {
        s.app.get(&s.admin, &format!("{base}{section}")).await.expect(StatusCode::OK);
    }
    assert_eq!(field(s.app.get(&s.admin, &format!("{base}bad%22name")).await), "section");
}

#[sqlx::test]
async fn nested_input_limits(db: PgPool) {
    let s = Setup::new(db).await;
    let server = s.server("web", "10.0.0.5");
    for (key, item, limit) in [
        ("ips", server["ips"][0].clone(), 64),
        ("ports", server["ports"][0].clone(), 256),
        ("disks", json!({"size_gb": 1}), 64),
        ("depends_on", json!({"server_id": s.project, "note": ""}), 200),
    ] {
        let mut input = server.clone();
        input[key] = Value::Array(vec![item; limit + 1]);
        assert_eq!(field(s.post("/servers", input).await), key);
    }
    let groups = format!("/projects/{}/security-groups", s.project);
    let rules = vec![json!({"direction":"inbound","protocol":"tcp"}); 501];
    assert_eq!(field(s.post(&groups, json!({"name":"sg", "rules": rules})).await), "rules");
    let services = format!("/projects/{}/services", s.project);
    let listeners = vec![json!({"protocol":"tcp","port":"443"}); 101];
    let input = json!({"kind":"load_balancer","name":"LB","status":"active","details":{"listeners":listeners}});
    assert_eq!(field(s.post(&services, input).await), "listeners");
}

#[sqlx::test]
async fn domain_files_survive_rotation(db: PgPool) {
    let s = Setup::new(db).await;
    let domain =
        s.post("/domains", json!({"kind":"ssl","name":"cert"})).await.expect(StatusCode::CREATED);
    let url = format!("/api/v1/domains/{}/files?name=dir%2Fcert.pem", id(&domain));
    let request = Request::post(url)
        .header(header::COOKIE, &s.admin)
        .body(Body::from("certificate"))
        .unwrap();
    let file = s.app.send(request).await.expect(StatusCode::CREATED);
    let old = Cipher::from_hex(&"07".repeat(32)).unwrap();
    let new = Cipher::from_hex(&"08".repeat(32)).unwrap();
    let rotated = secrets::rotate_key(&s.app.db, &old, &new).await.unwrap();
    assert!(rotated >= 1);
    let data: Vec<u8> =
        sqlx::query_scalar("SELECT data FROM domain_files").fetch_one(&s.app.db).await.unwrap();
    assert_eq!(new.decrypt(&format!("cert-file:{}", id(&file)), &data).unwrap(), b"certificate");
    assert!(secrets::rotate_key(&s.app.db, &new, &old).await.unwrap() >= 1);
    let request = Request::get(format!("/api/v1/domain-files/{}", id(&file)))
        .header(header::COOKIE, &s.admin)
        .body(Body::empty())
        .unwrap();
    let response = s.app.router.oneshot(request).await.unwrap();
    assert_eq!(
        response.headers()[header::CONTENT_DISPOSITION],
        "attachment; filename=\"dir_cert.pem\""
    );
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(response.into_body().collect().await.unwrap().to_bytes(), "certificate");
}

/// A project team must not learn anything about other projects, on any path.
#[sqlx::test]
async fn project_teams_see_nothing_of_other_projects(db: PgPool) {
    let mut s = Setup::new(db).await;
    let mine = s.add_server("mine-web", "10.0.0.5").await;
    let first = s.project.clone();
    s.project = id(&s.app.project(&s.admin, "HIDDEN").await).to_owned();
    let hidden = s.add_server("hidden-db", "10.0.0.66").await;
    let hidden_map = s
        .post(&format!("/projects/{}/maps", s.project), json!({ "name": "Kín" }))
        .await
        .expect(StatusCode::CREATED);
    s.project = first;

    // My server depends on the hidden one, and my map shows it.
    let mut edit = s.server("mine-web", "10.0.0.5");
    edit["version"] = json!(1);
    edit["depends_on"] = json!([{ "server_id": hidden, "note": "" }]);
    s.app.call(&s.admin, "PATCH", &format!("/servers/{mine}"), edit).await.expect(StatusCode::OK);
    let map =
        s.post(&format!("/projects/{}/maps", s.project), json!({ "name": "Tổng quan" })).await;
    let map = format!("/maps/{}", id(&map.expect(StatusCode::CREATED)));
    let node = |key: &str, server: &str| json!({ "id": key, "kind": "server", "server_id": server, "label": "hidden-db", "note": "", "x": 0, "y": 0, "width": null, "height": null });
    let data = json!({ "nodes": [node("a", &mine), node("b", &hidden)], "edges": [{ "id": "e", "source": "a", "target": "b", "label": "5432", "both_ways": false }] });
    let save = json!({ "name": "Tổng quan", "version": 1, "data": data });
    s.app.call(&s.admin, "PUT", &map, save).await.expect(StatusCode::OK);

    let dev = s.member().await;
    let report = json!({ "format": "csv", "definition": { "dataset": "servers", "columns": [{ "field": "name", "title": "Tên" }], "filters": [], "split_by": null } });
    let (status, csv) = s.download(&dev, report).await;
    assert_eq!(status, StatusCode::OK);
    let mut seen = vec![String::from_utf8(csv).unwrap()];
    for path in [
        "/servers",
        "/issues",
        "/search?q=hidden",
        "/search?q=10.0.0.66",
        &map,
        &format!("/servers/{mine}"),
    ] {
        seen.push(s.app.get(&dev, path).await.expect(StatusCode::OK).to_string());
    }
    for text in &seen {
        assert!(!text.contains("hidden-db") && !text.contains("10.0.0.66"), "{text}");
    }
    assert!(seen.iter().any(|text| text.contains("mine-web")));
    for path in [
        format!("/servers/{hidden}"),
        format!("/maps/{}", id(&hidden_map)),
        format!("/attachments?server_id={hidden}"),
    ] {
        s.app.get(&dev, &path).await.expect_error(StatusCode::NOT_FOUND, "not_found");
    }
    for path in ["/ips", "/networks", "/assets", "/contacts", "/inventories", "/groups", "/backups"]
    {
        s.app.get(&dev, path).await.expect(StatusCode::FORBIDDEN);
    }
}

/// Changing data needs the matching permission. New routes belong in this table.
#[sqlx::test]
async fn writes_need_the_matching_permission(db: PgPool) {
    let s = Setup::new(db).await;
    let server = s.add_server("web", "10.0.0.5").await;
    let none = "00000000-0000-0000-0000-000000000000";
    let mut cookies = vec![("superadmin", s.admin.clone())];
    for role in ["project_admin", "office_admin", "it", "project", "hr", "employee"] {
        let (uid, cookie) = s.app.account(&s.admin, &format!("{role}@example.com"), role).await;
        // Make the server visible so these probes test edit rights, not a hidden record's 404.
        s.app
            .call(
                &s.admin,
                "PUT",
                &format!("/users/{uid}/projects"),
                json!({"project_ids":[s.project]}),
            )
            .await
            .expect(StatusCode::NO_CONTENT);
        cookies.push((role, cookie));
    }
    let infra: &[&str] = &["superadmin", "project_admin", "it"];
    let office: &[&str] = &["superadmin", "office_admin", "it"];
    let assets: &[&str] = &["superadmin", "office_admin", "it", "hr"];
    let shared: &[&str] = &["superadmin", "project_admin", "office_admin", "it", "hr"];
    let asset = json!({ "tag": "", "type_id": none, "model": "", "serial": "", "status": "in_stock", "location_id": null, "purchased_on": null, "price": null, "supplier": "", "warranty_until": null, "note": "" });
    let import = json!({ "csv": "name\n", "create_missing": false, "commit": false });
    let definition =
        json!({ "dataset": "servers", "columns": [], "filters": [], "split_by": null });
    let secret = json!({ "kind": "password", "label": "test", "username": "", "value": "test" });
    let secret_id = uuid::Uuid::now_v7();
    let cipher = &s.app.cipher;
    sqlx::query("INSERT INTO secrets(id,server_id,kind,label,username,value) VALUES($1,$2,'password',$3,$4,$5)")
        .bind(secret_id).bind(uuid::Uuid::parse_str(&server).unwrap())
        .bind(cipher.encrypt_text(&format!("secrets.label:{secret_id}"),"test").unwrap())
        .bind(cipher.encrypt_text(&format!("secrets.username:{secret_id}"),"").unwrap())
        .bind(cipher.encrypt(&format!("secret:{secret_id}"),b"test").unwrap()).execute(&s.app.db).await.unwrap();
    // Backfill the new encrypted columns on this legacy credential as at startup.
    infraplot::crypto_migrate::encrypt_existing_rows(&s.app.db, cipher).await.unwrap();
    let routes: Vec<(&str, String, Value, &[&str])> = vec![
        ("POST", "/servers".into(), s.server("", ""), infra),
        ("POST", "/servers/bulk".into(), json!({ "ids": [] }), infra),
        ("POST", format!("/servers/{server}/review"), Value::Null, infra),
        ("POST", format!("/servers/{server}/release-ips"), Value::Null, infra),
        ("POST", "/import/servers".into(), import.clone(), infra),
        ("POST", "/networks".into(), json!({ "name": "", "note": "" }), office),
        ("POST", "/ips".into(), json!({ "network_id": none, "address": "", "note": "" }), office),
        ("DELETE", format!("/ips/{none}"), Value::Null, office),
        ("GET", "/ips".into(), Value::Null, office),
        ("GET", "/assets".into(), Value::Null, assets),
        ("GET", "/inventories".into(), Value::Null, assets),
        ("POST", "/assets".into(), asset, assets),
        ("POST", "/import/assets".into(), import, assets),
        (
            "POST",
            format!("/assets/{none}/hand-over"),
            json!({ "contact_id": none, "note": "", "version": 1 }),
            assets,
        ),
        (
            "POST",
            format!("/assets/{none}/return"),
            json!({ "status": "in_stock", "note": "", "version": 1 }),
            assets,
        ),
        ("PUT", format!("/assets/{none}/ips"), json!([]), office),
        ("POST", "/inventories".into(), json!({ "name": "", "location_id": null }), assets),
        ("POST", format!("/inventories/{none}/close"), Value::Null, assets),
        ("POST", "/contacts".into(), contact("", ""), shared),
        (
            "POST",
            "/report-templates".into(),
            json!({ "name": "", "definition": definition }),
            shared,
        ),
        ("POST", "/groups".into(), json!({ "name": "", "permissions": [] }), &["superadmin"]),
        ("PUT", format!("/groups/{none}/members"), json!({ "user_ids": [] }), &["superadmin"]),
        ("GET", "/backups".into(), Value::Null, &["superadmin"]),
        ("POST", "/backups".into(), Value::Null, &["superadmin"]),
        (
            "GET",
            format!("/servers/{server}/secrets"),
            Value::Null,
            &["superadmin", "project_admin"],
        ),
        (
            "GET",
            format!("/servers/{server}/secret-log"),
            Value::Null,
            &["superadmin", "project_admin"],
        ),
        ("POST", format!("/servers/{server}/secrets"), secret, &["superadmin", "project_admin"]),
        (
            "POST",
            format!("/secrets/{secret_id}/reveal"),
            json!({ "code": "000000" }),
            &["superadmin", "project_admin"],
        ),
    ];
    for (method, path, body, allowed) in routes {
        s.app.call("", method, &path, body.clone()).await.expect(StatusCode::UNAUTHORIZED);
        for (role, cookie) in &cookies {
            let reply = s.app.call(cookie, method, &path, body.clone()).await;
            let denied = reply.body["code"] == "forbidden";
            assert_eq!(!denied, allowed.contains(role), "{role} {method} {path}: {}", reply.status);
            assert!(!reply.status.is_server_error(), "{role} {method} {path}: {}", reply.status);
        }
    }
    // Members may look at their project but not change it.
    let dev = s.member().await;
    let mut edit = s.server("web", "10.0.0.5");
    edit["version"] = json!(1);
    s.app
        .call(&dev, "PATCH", &format!("/servers/{server}"), edit)
        .await
        .expect(StatusCode::FORBIDDEN);
    let maps = format!("/projects/{}/maps", s.project);
    s.app.call(&dev, "POST", &maps, json!({ "name": "x" })).await.expect(StatusCode::FORBIDDEN);
}

#[sqlx::test]
async fn groups_extend_a_role_within_visible_projects(db: PgPool) {
    let s = Setup::new(db).await;
    let dev = s.member().await;
    let dev_id = s.app.get(&dev, "/auth/me").await.body["user"]["id"].clone();
    let maps = format!("/projects/{}/maps", s.project);
    s.app.call(&dev, "POST", &maps, json!({ "name": "A" })).await.expect(StatusCode::FORBIDDEN);
    let group =
        s.post("/groups", json!({ "name": "Trưởng dự án", "permissions": ["maps.edit"] })).await;
    let path = format!("/groups/{}/members", id(&group.expect(StatusCode::CREATED)));
    let members = json!({ "user_ids": [dev_id] });
    s.app.call(&s.admin, "PUT", &path, members).await.expect(StatusCode::NO_CONTENT);
    s.app.call(&dev, "POST", &maps, json!({ "name": "A" })).await.expect(StatusCode::CREATED);
    let other = s.app.project(&s.admin, "OTHER").await;
    let maps = format!("/projects/{}/maps", id(&other));
    s.app.call(&dev, "POST", &maps, json!({ "name": "A" })).await.expect(StatusCode::NOT_FOUND);
    let me = s.app.get(&dev, "/auth/me").await.body;
    assert_eq!(me["permissions"], json!(["maps.edit"]));
    s.post("/groups", json!({ "name": "x", "permissions": ["everything"] }))
        .await
        .expect(StatusCode::UNPROCESSABLE_ENTITY);
}

/// People who maintain servers through a group read the change log of their own projects only.
#[sqlx::test]
async fn server_changes_stay_within_visible_projects(db: PgPool) {
    let mut s = Setup::new(db).await;
    let mine = s.add_server("mine-web", "10.0.0.5").await;
    let dev = s.member().await;
    let first = s.project.clone();
    s.project = id(&s.app.project(&s.admin, "HIDDEN").await).to_owned();
    let hidden = s.add_server("hidden-db", "10.0.0.66").await;
    s.project = first;

    s.app.get(&dev, "/changes").await.expect(StatusCode::FORBIDDEN);
    let dev_id = s.app.get(&dev, "/auth/me").await.body["user"]["id"].clone();
    let group = s.post("/groups", json!({ "name": "Vận hành", "permissions": ["servers.edit"] }));
    let path = format!("/groups/{}/members", id(&group.await.expect(StatusCode::CREATED)));
    let members = json!({ "user_ids": [dev_id] });
    s.app.call(&s.admin, "PUT", &path, members).await.expect(StatusCode::NO_CONTENT);

    let seen = s.app.get(&dev, "/changes").await.expect(StatusCode::OK);
    let ids: Vec<_> = seen.as_array().unwrap().iter().map(|entry| &entry["entity_id"]).collect();
    assert_eq!(ids, [&json!(mine)]);
    let path = format!("/changes?server_id={hidden}");
    assert_eq!(s.app.get(&dev, &path).await.expect(StatusCode::OK), json!([]));
    let all = s.app.get(&s.admin, "/changes").await.expect(StatusCode::OK);
    assert_eq!(all.as_array().unwrap().len(), 2);
}

#[sqlx::test]
async fn servers_keep_their_review_cycle_and_port_sources(db: PgPool) {
    let s = Setup::new(db).await;
    let mut input = s.server("web", "10.0.0.5");
    input["ports"][0]["allowed_from"] = json!(" 10.0.0.0/24 ");
    input["review_months"] = json!(6);
    let row = s.post("/servers", input.clone()).await.expect(StatusCode::CREATED);
    let saved = s.app.get(&s.admin, &format!("/servers/{}", id(&row["server"]))).await.body;
    assert_eq!(saved["server"]["review_months"], 6);
    assert_eq!(saved["ports"][0]["allowed_from"], "10.0.0.0/24");
    for months in [0, 25] {
        input["review_months"] = json!(months);
        assert_eq!(field(s.post("/servers", input.clone()).await), "review_months");
    }
}

#[sqlx::test]
async fn running_services_are_encrypted_searchable_and_importable(db: PgPool) {
    let s = Setup::new(db).await;
    let mut input = s.server("edge", "10.0.0.5");
    input["services"] = json!(" HAProxy;Keepalived, haproxy");
    let saved = s.post("/servers", input.clone()).await.expect(StatusCode::CREATED);
    let server = &saved["server"];
    assert_eq!(server["services"], "HAProxy, Keepalived");
    let raw: String =
        sqlx::query_scalar("SELECT services FROM servers").fetch_one(&s.app.db).await.unwrap();
    assert!(raw.starts_with("enc:v1:"));
    let found = s.app.get(&s.admin, "/search?q=haproxy").await.expect(StatusCode::OK);
    assert_eq!(found[0]["id"], server["id"]);
    assert!(found[0]["detail"].as_str().unwrap().contains("HAProxy, Keepalived"));

    input["version"] = server["version"].clone();
    input["services"] = json!("Nginx");
    let path = format!("/servers/{}", id(server));
    let updated = s.app.call(&s.admin, "PATCH", &path, input).await.expect(StatusCode::OK);
    assert_eq!(updated["server"]["services"], "Nginx");
    assert_eq!(s.app.get(&s.admin, "/search?q=haproxy").await.expect(StatusCode::OK), json!([]));

    let csv = "name,vmid,source,project,owner,bo,role,network,ips,services\n\
               data,db1,Cloud,p1,An,An,Web,LAN,10.0.0.6,\"MariaDB, MongoDB\"";
    let body = json!({ "csv": csv, "commit": true, "create_missing": false });
    let result = s.post("/import/servers", body).await.expect(StatusCode::OK);
    assert_eq!(result["errors"], json!([]));
    let found = s.app.get(&s.admin, "/search?q=mongodb").await.expect(StatusCode::OK);
    assert_eq!(found[0]["name"], "data");
    assert!(found[0]["detail"].as_str().unwrap().contains("MariaDB, MongoDB"));
}

#[sqlx::test]
async fn elastic_ips_need_no_network(db: PgPool) {
    let s = Setup::new(db).await;
    let mut input = s.server("web", "10.0.0.5");
    input["elastic_ip"] = json!("203.0.113.10,203.0.113.11 ");
    input["elastic_ip_id"] = json!("eip-1, eip-2");
    let saved = s.post("/servers", input.clone()).await.expect(StatusCode::CREATED);
    let server = id(&saved["server"]).to_owned();
    assert_eq!(saved["server"]["elastic_ip"], "203.0.113.10, 203.0.113.11");
    assert_eq!(saved["server"]["elastic_ip_id"], "eip-1, eip-2");
    assert_eq!(saved["ips"].as_array().unwrap().len(), 1);
    let found = s.app.get(&s.admin, "/search?q=203.0.113.11").await.expect(StatusCode::OK);
    assert_eq!(found[0]["id"], server);

    // Servers from before the upgrade have a plain empty value until the app starts.
    sqlx::query("UPDATE servers SET elastic_ip = '', elastic_ip_id = ''")
        .execute(&s.app.db)
        .await
        .unwrap();
    infraplot::crypto_migrate::encrypt_existing_rows(&s.app.db, &s.app.cipher).await.unwrap();
    let old = s.app.get(&s.admin, &format!("/servers/{server}")).await.expect(StatusCode::OK);
    assert_eq!(old["server"]["elastic_ip"], "");

    input["elastic_ip"] = json!("203.0.113.999");
    assert_eq!(field(s.post("/servers", input.clone()).await), "elastic_ip");

    // Releasing the addresses of a retired server frees the elastic ones too.
    input["elastic_ip"] = saved["server"]["elastic_ip"].clone();
    input["status"] = json!("retired");
    input["version"] = saved["server"]["version"].clone();
    let path = format!("/servers/{server}");
    s.app.call(&s.admin, "PATCH", &path, input).await.expect(StatusCode::OK);
    s.post(&format!("{path}/release-ips"), json!({})).await.expect(StatusCode::NO_CONTENT);
    let after = s.app.get(&s.admin, &path).await.expect(StatusCode::OK);
    assert_eq!(after["server"]["elastic_ip"], "");
    assert_eq!(after["server"]["elastic_ip_id"], "");

    let csv = "name,vmid,source,project,owner,bo,role,network,ips,vip_ip,elastic_ip,elastic_ip_id,bandwidth,zone,gpu,gpu_ram_gb\n\
               db,db1,Cloud,p1,An,An,Web,LAN,10.0.0.6,10.0.0.100,203.0.113.10,eip-1,1 Gbps,zone-a,1,24";
    let body = json!({ "csv": csv, "commit": true, "create_missing": false });
    let result = s.post("/import/servers", body).await.expect(StatusCode::OK);
    assert_eq!((&result["errors"], &result["saved"]), (&json!([]), &json!(true)));
    let listed = s.app.get(&s.admin, "/servers").await.expect(StatusCode::OK);
    let db = listed.as_array().unwrap().iter().find(|r| r["name"] == "db").unwrap();
    assert_eq!((&db["elastic_ip"], &db["zone"]), (&json!("203.0.113.10"), &json!("zone-a")));
}

#[sqlx::test]
async fn csv_import_checks_everything_before_saving(db: PgPool) {
    let s = Setup::new(db).await;
    let count = async || -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM servers").fetch_one(&s.app.db).await.unwrap()
    };
    let import = |csv: String, commit: bool, create: bool| {
        s.post("/import/servers", json!({ "csv": csv, "commit": commit, "create_missing": create }))
    };
    let header = "name,vmid,source,project,owner,bo,role,network,ips,ports";
    let good: Vec<String> = (1..=20)
        .map(|n| {
            format!("srv-{n},{n:03},Cloud,p1,An,an@example.com,Web,LAN,10.0.1.{n},\"443,53/udp\"")
        })
        .collect();
    let file = format!("{header}\n{}", good.join("\n"));
    let bad = format!(
        "{file}\nx,1,Cloud,NOPE,An,An,Web,LAN,10.0.1.99,\ny,2x,Cloud,p1,An,An,Web,LAN,10.0.1.1,\nz,9x,Cloud,p1,Ai đó,An,Web,LAN,10.0.1.98,"
    );
    let result = import(bad, true, false).await.expect(StatusCode::OK);
    let lines: Vec<_> =
        result["errors"].as_array().unwrap().iter().map(|e| e["line"].as_i64().unwrap()).collect();
    assert_eq!((lines, &result["saved"]), (vec![22, 23, 24], &json!(false)));
    assert_eq!(count().await, 0);

    let preview = import(file.clone(), false, false).await.expect(StatusCode::OK);
    assert_eq!((&preview["errors"], &preview["saved"]), (&json!([]), &json!(false)));
    assert_eq!(count().await, 0);
    let saved = import(file, true, false).await.expect(StatusCode::OK);
    assert_eq!(saved["saved"], true);
    assert_eq!(count().await, 20);
    // Raw DB stores encrypted names/VMIDs; HTTP API returns decrypted values.
    let raw_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT name, vmid FROM servers").fetch_all(&s.app.db).await.unwrap();
    assert!(raw_rows.iter().all(|(n, v)| n.starts_with("enc:v1:") && v.starts_with("enc:v1:")));
    let listed = s.app.get(&s.admin, "/servers").await.expect(StatusCode::OK);
    let srv1 = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "srv-1")
        .expect("srv-1 in /servers");
    assert_eq!(srv1["vmid"], "001");

    let new = format!("{header}\nq,q1,Cloud,p1,Người Mới,An,Vai trò mới,LAN,10.0.1.200,");
    assert_eq!(import(new, true, true).await.expect(StatusCode::OK)["saved"], true);
    assert_eq!(count().await, 21);
}

#[sqlx::test]
async fn maps_follow_servers_and_keep_versions(db: PgPool) {
    let s = Setup::new(db).await;
    let server = s.add_server("web", "10.0.0.5").await;
    let map = s.post(&format!("/projects/{}/maps", s.project), json!({ "name": "A" })).await;
    let path = format!("/maps/{}", id(&map.expect(StatusCode::CREATED)));
    let node = json!({ "id": "a", "kind": "server", "server_id": server, "label": "", "note": "", "x": 1, "y": 2, "width": null, "height": null });
    let save = json!({ "name": "A", "version": 1, "data": { "nodes": [node], "edges": [] } });
    let (a, b) = tokio::join!(
        s.app.call(&s.admin, "PUT", &path, save.clone()),
        s.app.call(&s.admin, "PUT", &path, save.clone()),
    );
    let mut statuses = [a.status, b.status];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT]);

    let mut edit = s.server("web", "10.0.0.77");
    edit["version"] = json!(1);
    s.app.call(&s.admin, "PATCH", &format!("/servers/{server}"), edit).await.expect(StatusCode::OK);
    let now = s.app.get(&s.admin, &path).await.expect(StatusCode::OK);
    assert_eq!(now["servers"][0]["primary_ip"], "10.0.0.77");
    let old = s.app.get(&s.admin, &format!("{path}?version=1")).await.expect(StatusCode::OK);
    assert_eq!(old["data"]["nodes"], json!([]));

    let mut broken = save;
    broken["version"] = json!(2);
    broken["data"]["edges"] =
        json!([{ "id": "e", "source": "a", "target": "gone", "label": "", "both_ways": false }]);
    assert_eq!(field(s.app.call(&s.admin, "PUT", &path, broken).await), "data");
}

#[sqlx::test]
async fn devices_are_handed_over_returned_and_counted(db: PgPool) {
    let s = Setup::new(db).await;
    let (_, hr) = s.app.account(&s.admin, "hr@example.com", "hr").await;
    let (_, an) = s.app.account(&s.admin, "an@example.com", "employee").await;
    let laptop = s
        .app
        .call(
            &hr,
            "POST",
            "/catalog",
            json!({ "kind": "asset_type", "name": "Laptop", "cloud": false, "active": true }),
        )
        .await;
    let mut asset = json!({ "tag": "PC-1", "type_id": laptop.body["id"], "model": "", "serial": "S1", "status": "in_stock", "location_id": null, "purchased_on": "2026-01-02", "price": 20000000, "supplier": "", "warranty_until": null, "note": "" });
    let created =
        s.app.call(&hr, "POST", "/assets", asset.clone()).await.expect(StatusCode::CREATED);
    let path = format!("/assets/{}", id(&created));
    asset["tag"] = json!("pc-1");
    assert_eq!(field(s.app.call(&hr, "POST", "/assets", asset.clone()).await), "tag");
    // "In use" only comes from handing over.
    asset["status"] = json!("in_use");
    asset["version"] = json!(1);
    assert_eq!(field(s.app.call(&hr, "PATCH", &path, asset).await), "status");

    let hand =
        |version: i32| json!({ "contact_id": s.owner, "note": "kèm sạc", "version": version });
    let hand_over = format!("{path}/hand-over");
    let (a, b) = tokio::join!(
        s.app.call(&hr, "POST", &hand_over, hand(1)),
        s.app.call(&hr, "POST", &hand_over, hand(1)),
    );
    let mut statuses = [a.status, b.status];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::NO_CONTENT, StatusCode::CONFLICT]);

    let mine = s.app.get(&an, "/my/assets").await.expect(StatusCode::OK);
    let confirm = format!("/my/assets/{}/confirm", mine[0]["assignment_id"].as_str().unwrap());
    // A copied lookup index must never grant access to another person's devices.
    let set_lookup = async |email: &str| {
        sqlx::query("UPDATE contacts SET email_bidx=$1 WHERE id=$2")
            .bind(s.app.cipher.blind_index("contacts.email", email).to_vec())
            .bind(s.owner.parse::<uuid::Uuid>().unwrap())
            .execute(&s.app.db)
            .await
            .unwrap();
    };
    set_lookup("hr@example.com").await;
    assert_eq!(s.app.get(&hr, "/my/assets").await.expect(StatusCode::OK), json!([]));
    s.app.call(&hr, "POST", &confirm, Value::Null).await.expect(StatusCode::NOT_FOUND);
    set_lookup("an@example.com").await;
    s.app.call(&hr, "POST", &confirm, Value::Null).await.expect(StatusCode::NOT_FOUND);
    s.app.call(&an, "POST", &confirm, Value::Null).await.expect(StatusCode::NO_CONTENT);

    let inventory = s
        .app
        .call(&hr, "POST", "/inventories", json!({ "name": "Quý 4", "location_id": null }))
        .await;
    let inventory = format!("/inventories/{}", id(&inventory.expect(StatusCode::CREATED)));
    let item = format!("{inventory}/items/{}", id(&created));
    s.app
        .call(&hr, "PUT", &item, json!({ "result": "found", "note": "" }))
        .await
        .expect(StatusCode::NO_CONTENT);
    s.app
        .call(&hr, "POST", &format!("{inventory}/close"), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
    assert_eq!(
        field(s.app.call(&hr, "PUT", &item, json!({ "result": "missing", "note": "" })).await),
        "result"
    );

    let back = json!({ "status": "repair", "note": "", "version": 2 });
    s.app.call(&hr, "POST", &format!("{path}/return"), back).await.expect(StatusCode::NO_CONTENT);
    let detail = s.app.get(&hr, &path).await.expect(StatusCode::OK);
    assert_eq!(detail["asset"]["status"], "repair");
    assert_eq!(detail["assignments"][0]["returned_by"], "hr@example.com");
    assert_eq!(s.app.get(&an, "/my/assets").await.expect(StatusCode::OK), json!([]));
}

#[sqlx::test]
async fn reports_are_filtered_safe_and_logged(db: PgPool) {
    let s = Setup::new(db).await;
    let mut evil = s.server("=HYPERLINK(1)", "10.0.0.5");
    evil["vmid"] = json!("00042");
    s.post("/servers", evil).await.expect(StatusCode::CREATED);
    s.add_server("other", "10.0.0.6").await;
    let request = |format: &str, columns: Value, split: Value| {
        json!({ "format": format, "definition": {
        "dataset": "servers", "columns": columns, "split_by": split,
        "filters": [{ "field": "name", "operator": "contains", "value": "hyper" }],
    } })
    };
    let columns = json!([{ "field": "vmid", "title": "Mã VM" }, { "field": "name", "title": "Tên" }, { "field": "status", "title": "Trạng thái" }]);
    let (_, csv) = s.download(&s.admin, request("csv", columns.clone(), Value::Null)).await;
    assert_eq!(
        String::from_utf8(csv).unwrap(),
        "\u{feff}Mã VM,Tên,Trạng thái\n00042,'=HYPERLINK(1),Đang chạy\n"
    );
    let (status, xlsx) = s.download(&s.admin, request("xlsx", columns, json!("project"))).await;
    assert!(status == StatusCode::OK && xlsx.starts_with(b"PK"));
    let (status, _) = s
        .download(
            &s.admin,
            request("csv", json!([{ "field": "value", "title": "x" }]), Value::Null),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let log = s.app.get(&s.admin, "/audit?entity=report").await.expect(StatusCode::OK);
    assert_eq!(log["entries"].as_array().unwrap().len(), 2);
}

#[sqlx::test]
async fn exporting_chosen_rows_cannot_reach_hidden_ones(db: PgPool) {
    let mut s = Setup::new(db).await;
    let chosen = s.add_server("chosen", "10.0.0.5").await;
    s.add_server("skipped", "10.0.0.6").await;
    let dev = s.member().await;
    s.project = id(&s.app.project(&s.admin, "HIDDEN").await).to_owned();
    let hidden = s.add_server("hidden-db", "10.0.0.66").await;
    let request = json!({ "format": "csv", "ids": [chosen, hidden], "definition": {
        "dataset": "servers", "columns": [{ "field": "name", "title": "Tên" }],
        "filters": [], "split_by": null,
    } });
    // Rows are sorted by project code first.
    for (cookie, expected) in
        [(&dev, "\u{feff}Tên\nchosen\n"), (&s.admin, "\u{feff}Tên\nhidden-db\nchosen\n")]
    {
        let (status, csv) = s.download(cookie, request.clone()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(String::from_utf8(csv).unwrap(), expected);
    }
}

#[sqlx::test]
async fn files_are_checked_and_only_downloaded(db: PgPool) {
    let s = Setup::new(db).await;
    let server = s.add_server("web", "10.0.0.5").await;
    let upload = async |name: &str, data: Vec<u8>| {
        let request = Request::post(format!("/api/v1/attachments?server_id={server}&name={name}"))
            .header(header::COOKIE, &s.admin)
            .body(Body::from(data));
        s.app.send(request.unwrap()).await.status
    };
    assert_eq!(upload("so-do.pdf", b"%PDF-1.7 test".to_vec()).await, StatusCode::CREATED);
    assert_eq!(upload("page.html", b"<script>".to_vec()).await, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(upload("fake.pdf", b"<script>".to_vec()).await, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(upload("big.txt", vec![b'a'; 11 << 20]).await, StatusCode::PAYLOAD_TOO_LARGE);
    let list = s.app.get(&s.admin, &format!("/attachments?server_id={server}")).await;
    let file = id(&list.expect(StatusCode::OK)[0]).to_owned();
    let request = Request::get(format!("/api/v1/attachments/{file}"))
        .header(header::COOKIE, &s.admin)
        .body(Body::empty());
    let response = s.app.router.clone().oneshot(request.unwrap()).await.unwrap();
    assert_eq!(
        response.headers()[header::CONTENT_DISPOSITION],
        "attachment; filename=\"so-do.pdf\""
    );
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
}

#[sqlx::test]
async fn credentials_need_permission_and_a_fresh_code(db: PgPool) {
    const VALUE: &str = "Bi-mat-cua-server";
    let s = Setup::new(db).await;
    let server = s.add_server("web", "10.0.0.5").await;
    let path = format!("/servers/{server}/secrets");
    let input = json!({ "kind": "password", "label": "root", "username": "root", "value": VALUE });
    s.post(&path, input.clone())
        .await
        .expect_error(StatusCode::FORBIDDEN, "two_factor_setup_required");

    let (key, step) = s.enable_two_factor_for(&s.admin).await;
    s.post(&path, input).await.expect(StatusCode::CREATED);

    let list = s.app.get(&s.admin, &path).await.expect(StatusCode::OK);
    assert!(!list.to_string().contains(VALUE));
    let reveal = format!("/secrets/{}/reveal", id(&list[0]));
    assert_eq!(field(s.post(&reveal, json!({ "code": "000000" })).await), "code");
    let code = json!({ "code": code_at(&key, step + 1) });
    let shown = s.post(&reveal, code.clone()).await.expect(StatusCode::OK);
    assert_eq!(shown["value"], VALUE);
    assert_eq!(field(s.post(&reveal, code).await), "code");

    // Editing every server through a group does not grant access to credentials.
    let (_, it) = s.app.account(&s.admin, "it@example.com", "it").await;
    s.app.get(&it, &path).await.expect(StatusCode::FORBIDDEN);
    s.app
        .call(&it, "POST", &reveal, json!({ "code": "000000" }))
        .await
        .expect(StatusCode::FORBIDDEN);

    let log =
        s.app.get(&s.admin, &format!("/servers/{server}/secret-log")).await.expect(StatusCode::OK);
    assert_eq!(log.as_array().unwrap().len(), 1);
    assert!(sqlx::query("DELETE FROM secret_access_log").execute(&s.app.db).await.is_err());
    // The value appears nowhere in the database, including the history.
    let audit: String = sqlx::query_scalar("SELECT string_agg(detail::text, '') FROM audit_log")
        .fetch_one(&s.app.db)
        .await
        .unwrap();
    let stored: Vec<u8> =
        sqlx::query_scalar("SELECT value FROM secrets").fetch_one(&s.app.db).await.unwrap();
    assert!(!audit.contains(VALUE));
    assert!(!stored.windows(VALUE.len()).any(|w| w == VALUE.as_bytes()));

    let (old, new) =
        (Cipher::from_hex(&"07".repeat(32)).unwrap(), Cipher::from_hex(&"08".repeat(32)).unwrap());
    let changed = secrets::rotate_key(&s.app.db, &old, &new).await.unwrap();
    assert!(changed > 2);
    let (secret_id, rotated): (uuid::Uuid, Vec<u8>) =
        sqlx::query_as("SELECT id,value FROM secrets").fetch_one(&s.app.db).await.unwrap();
    assert_eq!(new.decrypt(&format!("secret:{secret_id}"), &rotated).unwrap(), VALUE.as_bytes());
    assert!(old.decrypt(&format!("secret:{secret_id}"), &rotated).is_err());
    assert!(secrets::rotate_key(&s.app.db, &old, &new).await.is_err());
    // Rotation added one encrypted audit entry (actor and detail).
    assert_eq!(secrets::rotate_key(&s.app.db, &new, &old).await.unwrap(), changed + 2);
}

#[sqlx::test]
async fn credentials_encrypt_details_and_reveal_passphrases_only_with_a_fresh_code(db: PgPool) {
    let s = Setup::new(db).await;
    let server = s.add_server("db", "10.0.0.8").await;
    let path = format!("/servers/{server}/secrets");
    let (key, step) = s.enable_two_factor_for(&s.admin).await;
    let database = json!({
        "kind": "db_account", "label": "DB", "username": "reader", "value": "db-password",
        "db_engine": "Apache Doris", "database_name": "dms_prod", "host": "db.example.com",
        "port": "9030", "note": "read-only"
    });
    s.post(&path, database.clone()).await.expect(StatusCode::CREATED);
    let pem =
        format!("-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n", "a".repeat(24_000));
    let passphrase = "  keep spaces  ";
    s.post(
        &path,
        json!({
            "kind": "ssh_key", "label": "SSH", "username": "root", "port": "22",
            "file_name": "prod.pem", "value": pem, "passphrase": passphrase
        }),
    )
    .await
    .expect(StatusCode::CREATED);
    let list = s.app.get(&s.admin, &path).await.expect(StatusCode::OK);
    for name in ["kind", "db_engine", "database_name", "host", "port", "note"] {
        assert_eq!(list[0][name], database[name]);
    }
    assert_eq!(list[0]["has_passphrase"], false);
    assert_eq!(list[1]["has_passphrase"], true);
    for entry in list.as_array().unwrap() {
        assert!(entry.get("value").is_none());
        assert!(entry.get("passphrase").is_none());
    }
    let stored: Vec<Value> =
        sqlx::query_scalar("SELECT to_jsonb(s) FROM secrets s").fetch_all(&s.app.db).await.unwrap();
    for row in stored {
        for name in
            ["db_engine", "database_name", "host", "port", "file_name", "note", "passphrase"]
        {
            assert!(row[name].as_str().unwrap().starts_with("enc:v1:"));
        }
    }
    let ssh = format!("/secrets/{}", id(&list[1]));
    let mut edit =
        json!({"label": "SSH", "username": "root", "file_name": "renamed.pem", "version": 1});
    s.app.call(&s.admin, "PATCH", &ssh, edit.clone()).await.expect(StatusCode::NO_CONTENT);
    let shown = s
        .post(&format!("{ssh}/reveal"), json!({"code": code_at(&key, step + 1)}))
        .await
        .expect(StatusCode::OK);
    assert_eq!(shown, json!({"value": pem, "passphrase": passphrase, "file_name": "renamed.pem"}));

    edit["version"] = json!(2);
    edit["passphrase"] = json!("");
    s.app.call(&s.admin, "PATCH", &ssh, edit.clone()).await.expect(StatusCode::NO_CONTENT);
    let list = s.app.get(&s.admin, &path).await.expect(StatusCode::OK);
    assert_eq!(list[1]["has_passphrase"], false);
    assert_eq!(list[1]["port"], "22"); // omitted by older clients
    edit["version"] = json!(3);
    edit["passphrase"] = json!("new-passphrase");
    s.app.call(&s.admin, "PATCH", &ssh, edit).await.expect(StatusCode::NO_CONTENT);
    let list = s.app.get(&s.admin, &path).await.expect(StatusCode::OK);
    assert_eq!(list[1]["has_passphrase"], true);

    let audit: Vec<(i64, Value)> =
        sqlx::query_as("SELECT id, detail FROM audit_log WHERE entity = 'secret'")
            .fetch_all(&s.app.db)
            .await
            .unwrap();
    assert_eq!(audit.len(), 5);
    for (id, detail) in audit {
        let detail = s.app.cipher.decrypt_json(&format!("audit_log.detail:{id}"), &detail).unwrap();
        assert!(detail.get("passphrase").is_none());
        assert!(detail.get("value").is_none());
    }
}

#[sqlx::test]
async fn tokens_are_read_only_limited_and_revocable(db: PgPool) {
    let s = Setup::new(db).await;
    s.add_server("web", "10.0.0.5").await;
    let create = |ips: Value| {
        s.post("/tokens", json!({ "name": "script", "days": 30, "allowed_ips": ips, "current_password": PASSWORD }))
    };
    let token = create(json!(["10.9.0.0/16"])).await.expect(StatusCode::CREATED);
    let token = format!("Bearer {}", token["token"].as_str().unwrap());
    let send = async |method: &str, path: &str, ip: &str| {
        let request = Request::builder()
            .method(method)
            .uri(format!("/api/v1{path}"))
            .header(header::AUTHORIZATION, &token)
            .header("x-forwarded-for", ip)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"));
        s.app.send(request.unwrap()).await.status
    };
    assert_eq!(send("GET", "/servers", "10.9.1.1").await, StatusCode::OK);
    assert_eq!(send("GET", "/servers", "10.8.1.1").await, StatusCode::FORBIDDEN);
    assert_eq!(send("POST", "/tokens", "10.9.1.1").await, StatusCode::FORBIDDEN);
    assert_eq!(send("GET", "/auth/me", "10.9.1.1").await, StatusCode::UNAUTHORIZED);
    let mut last = StatusCode::OK;
    for _ in 0..301 {
        last = send("GET", "/tokens", "10.9.1.1").await;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    let list = s.app.get(&s.admin, "/tokens").await.expect(StatusCode::OK);
    s.app
        .call(&s.admin, "DELETE", &format!("/tokens/{}", id(&list[0])), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
    assert_eq!(send("GET", "/servers", "10.9.1.1").await, StatusCode::UNAUTHORIZED);
    assert_eq!(field(create(json!(["nonsense"])).await), "allowed_ips");
}

#[sqlx::test]
async fn records_in_use_cannot_be_deleted(db: PgPool) {
    let s = Setup::new(db).await;
    s.add_server("web", "10.0.0.5").await;
    for path in [
        format!("/contacts/{}", s.owner),
        format!("/catalog/{}", s.role),
        format!("/networks/{}", s.network),
    ] {
        s.app
            .call(&s.admin, "DELETE", &format!("{path}?version=1"), Value::Null)
            .await
            .expect_error(StatusCode::CONFLICT, "in_use");
    }
    s.app
        .call(&s.admin, "DELETE", &format!("/catalog/{}?version=1", s.vcenter), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
}

#[sqlx::test]
async fn demo_data_loads_once(db: PgPool) {
    let cipher = infraplot::crypto::Cipher::from_hex(&"11".repeat(32)).unwrap();
    demo::load(&cipher, &db).await.unwrap();
    assert!(demo::load(&cipher, &db).await.is_err());
    let servers: i64 =
        sqlx::query_scalar("SELECT count(*) FROM server_rows").fetch_one(&db).await.unwrap();
    assert!(servers > 80);
    // Raw server names and map canvases are stored encrypted at rest (no plaintext).
    let raw_name: String =
        sqlx::query_scalar("SELECT name FROM servers LIMIT 1").fetch_one(&db).await.unwrap();
    assert!(raw_name.starts_with("enc:v1:"));
    // The demo shows every kind of reminder about servers, and a map for each project.
    let issues: i64 =
        sqlx::query_scalar("SELECT count(DISTINCT issue) FROM issue_rows WHERE entity = 'server'")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(issues, 4);
    let rows: Vec<(uuid::Uuid, i32, Value)> =
        sqlx::query_as("SELECT map_id, version, data FROM map_versions")
            .fetch_all(&db)
            .await
            .unwrap();
    let mut max_blocks = 0usize;
    for (map_id, version, raw_data) in rows {
        assert!(raw_data.get("_enc").is_some(), "map_versions.data must be encrypted at rest");
        let plain = cipher
            .decrypt_json(&format!("map_versions.data:{map_id}:{version}"), &raw_data)
            .unwrap();
        let count = plain["nodes"].as_array().map_or(0, Vec::len);
        max_blocks = max_blocks.max(count);
    }
    assert!(max_blocks > 10);
    let without_map: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM projects p WHERE NOT EXISTS (SELECT FROM maps WHERE project_id = p.id)",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(without_map, 0);
}

#[sqlx::test]
async fn encrypted_storage_round_trips_through_http(db: PgPool) {
    use infraplot::crypto::{is_encrypted_json, is_encrypted_text};
    let s = Setup::new(db.clone()).await;
    let project = format!("/projects/{}", s.project);
    let create =
        async |path: &str, body: Value| s.post(path, body).await.expect(StatusCode::CREATED);
    let get = async |path: &str| s.app.get(&s.admin, path).await.expect(StatusCode::OK);
    let vpcs = format!("{project}/vpcs");
    let vpc =
        create(&vpcs, json!({"name":"private-vpc","cidr":"10.32.0.0/16","provider":"test-cloud"}))
            .await;
    let groups = format!("{project}/security-groups");
    let sg=create(&groups,json!({"name":"private-sg","vpc_name":"private-vpc","rules":[{"direction":"inbound","protocol":"tcp","port":"443","cidr_or_sg":"10.32.0.0/16","note":"internal rule"}]})).await;
    let mut input = s.server("private-web", "10.0.0.5");
    input["vpc_id"] = vpc["id"].clone();
    input["security_group_ids"] = json!([sg["id"]]);
    input["disks"] =
        json!([{"disk_id":"disk-main","partition":"root","note":"disk note","size_gb":32}]);
    input["access"] = json!("access via vpn");
    input["elastic_ip"] = json!("203.0.113.10");
    input["elastic_ip_id"] = json!("eip-1");
    let saved = create("/servers", input).await;
    let server = id(&saved["server"]);
    let domain=create("/domains",json!({"kind":"domain","name":"private.example.org","project_id":s.project,"server_id":server,"provider":"registrar"})).await;
    let rule=create("/firewall",json!({"direction":"inbound","action":"allow","source":"office","destination":"private-web","port":"443","protocol":"tcp","status":"active","project_id":s.project,"ticket":"ticket-403"})).await;
    let maps = format!("{project}/maps");
    let data = json!({"nodes":[{"id":"node1","kind":"note","label":"private canvas","note":"","x":2.0,"y":1.0,"width":null,"height":null,"server_id":null}],"edges":[]});
    let map = create(&maps, json!({"name":"private-map","data":data})).await;
    let files = format!("/attachments?server_id={server}");
    let upload = Request::post(format!("/api/v1{files}&name=private.txt"))
        .header(header::COOKIE, &s.admin)
        .body(Body::from("private bytes"))
        .unwrap();
    s.app.send(upload).await.expect(StatusCode::CREATED);
    let raw:Vec<String>=sqlx::query_scalar(
        "SELECT unnest(ARRAY[p.code,p.name,p.description,p.category,p.summary,s.name,s.vmid,s.os,
         s.access,s.note,s.vip_ip,s.elastic_ip,s.elastic_ip_id,s.zone,s.bandwidth,d.name,d.target,d.provider,d.note,f.source,
         f.destination,f.port,f.ticket,f.nat_private,f.nat_public,f.requester,f.note,v.name,v.cidr,
         v.provider,v.note,g.name,g.sg_id,g.vpc_name,g.description,a.name,a.mime,a.uploaded_by,
         m.name,mv.saved_by,sd.disk_id,sd.partition,sd.note,sp.service,sp.allowed_from])
         FROM projects p,servers s,domains d,firewall_rules f,project_vpcs v,project_security_groups g,
         attachments a,maps m,map_versions mv,server_disks sd,server_ports sp"
    ).fetch_all(&db).await.unwrap();
    assert!(!raw.is_empty() && raw.iter().all(|v| is_encrypted_text(v)));
    let json_fields:Vec<Value>=sqlx::query_scalar("SELECT links FROM projects UNION ALL SELECT rules FROM project_security_groups UNION ALL SELECT data FROM map_versions UNION ALL SELECT detail FROM audit_log").fetch_all(&db).await.unwrap();
    assert!(json_fields.len() > 3 && json_fields.iter().all(is_encrypted_json));
    let (file_id, bytes, size): (uuid::Uuid, Vec<u8>, i32) =
        sqlx::query_as("SELECT id,data,size FROM attachments").fetch_one(&db).await.unwrap();
    assert_eq!(size, 13);
    assert_eq!(bytes[0], 1);
    assert!(!bytes.windows(13).any(|part| part == b"private bytes"));
    let index: Vec<u8> =
        sqlx::query_scalar("SELECT vmid_bidx FROM servers").fetch_one(&db).await.unwrap();
    assert_eq!(index, s.app.cipher.blind_index("servers.vmid", "vm-private-web"));
    let check = async || {
        assert_eq!(get(&project).await["name"], "P1");
        assert_eq!(get(&vpcs).await[0], vpc);
        assert_eq!(get(&groups).await[0], sg);
        assert_eq!(sg["rules"][0]["note"], "internal rule");
        assert_eq!(get("/domains").await[0], domain);
        assert_eq!(domain["server"], "private-web");
        assert_eq!(get("/firewall").await[0], rule);
        assert_eq!(rule["ticket"], "ticket-403");
        let detail = get(&format!("/servers/{server}")).await;
        assert_eq!(detail["server"]["access"], "access via vpn");
        assert_eq!(detail["server"]["vpc_name"], "private-vpc");
        assert_eq!(detail["disks"][0]["disk_id"], "disk-main");
        assert_eq!(detail["ports"][0]["service"], "HTTPS");
        assert_eq!(get(&maps).await[0]["name"], "private-map");
        assert_eq!(get(&format!("/maps/{}", id(&map))).await["data"], data);
        let file = get(&files).await;
        assert_eq!(file[0]["size"], 13);
        assert_eq!(file[0]["name"], "private.txt");
        let request = Request::get(format!("/api/v1/attachments/{file_id}"))
            .header(header::COOKIE, &s.admin)
            .body(Body::empty())
            .unwrap();
        let response = s.app.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.into_body().collect().await.unwrap().to_bytes(), "private bytes");
        assert_eq!(get("/search?q=PRIVATE-W").await[0]["id"], server);
        assert!(get("/search?q=p1").await.as_array().unwrap().iter().any(|h| h["id"] == s.project));
        for path in
            ["/projects", "/servers", "/ips", "/contacts", "/audit", "/changes", "/settings/alerts"]
        {
            let response = get(path).await.to_string();
            assert!(!response.contains("enc:v1:") && !response.contains("_bidx"), "{path}");
        }
    };
    check().await;
    let next = Cipher::from_hex(&"42".repeat(32)).unwrap();
    secrets::rotate_key(&db, &s.app.cipher, &next).await.unwrap();
    let updated: Vec<u8> =
        sqlx::query_scalar("SELECT vmid_bidx FROM servers").fetch_one(&db).await.unwrap();
    assert_eq!(updated, next.blind_index("servers.vmid", "vm-private-web"));
    assert_ne!(updated, index);
    infraplot::crypto_migrate::encrypt_existing_rows(&db, &next).await.unwrap();
    secrets::rotate_key(&db, &next, &s.app.cipher).await.unwrap();
    check().await;
}

#[sqlx::test]
async fn cloud_lookups_and_issue_views_use_decrypted_values(db: PgPool) {
    let s = Setup::new(db.clone()).await;
    let create = async |resource: &str, body: Value| {
        s.post(&format!("/projects/{}/{resource}", s.project), body)
            .await
            .expect(StatusCode::CREATED)
    };
    let list = async |resource: &str| {
        s.app
            .get(&s.admin, &format!("/projects/{}/{resource}", s.project))
            .await
            .expect(StatusCode::OK)
    };
    let vpc = create("vpcs", json!({"name":"cloud-east","cidr":"10.41.0.0/16"})).await;
    create(
        "subnets",
        json!({
            "vpc_id": vpc["id"], "name":"workloads", "external_id":"sub-1", "cidr":"10.41.8.0/24"
        }),
    )
    .await;
    let subnets = list("subnets").await;
    assert_eq!(subnets[0]["name"], "workloads");
    assert_eq!(subnets[0]["vpc_name"], "cloud-east");
    let peering = create(
        "peerings",
        json!({
            "name":"vpn-east", "kind":"vpn", "status":"active", "local_vpc":"cloud-east",
            "remote_vpc":"headquarters", "remote_cidr":"10.42.0.0/16"
        }),
    )
    .await;
    assert_eq!(list("peerings").await[0], peering);
    let service = json!({
        "name":"gateway", "kind":"load_balancer", "status":"active", "endpoint":"10.41.8.5",
        "vpc_id":vpc["id"], "subnet_id":subnets[0]["id"],
        "details":{"listeners":[{"protocol":"https","port":"443"}]}
    });
    let created = create("services", service.clone()).await;
    assert_eq!(list("services").await[0], created);
    let mut duplicate = service;
    duplicate["name"] = json!("GATEWAY");
    assert_eq!(
        field(s.post(&format!("/projects/{}/services", s.project), duplicate).await),
        "name"
    );
    let group = create("server-groups", json!({"name":"web tier","note":"internal"})).await;
    assert_eq!(list("server-groups").await[0], group);
    let protected: bool = sqlx::query_scalar(
        "SELECT p.name LIKE 'enc:v1:%' AND p.external_id LIKE 'enc:v1:%' AND p.cidr::text='10.41.8.0/24'
           AND s.endpoint LIKE 'enc:v1:%' AND s.details->>'_enc' LIKE 'enc:v1:%'
           AND x.remote_cidr LIKE 'enc:v1:%' AND g.name LIKE 'enc:v1:%'
         FROM prefixes p, project_services s, project_peerings x, project_server_groups g"
    ).fetch_one(&db).await.unwrap();
    assert!(protected);

    let mut server = s.server("issue-web", "10.0.0.8");
    server["server_group_id"] = group["id"].clone();
    let saved = s.post("/servers", server).await.expect(StatusCode::CREATED);
    assert_eq!(saved["server"]["server_group_name"], "web tier");
    s.post(
        "/domains",
        json!({
            "kind":"domain","name":"expired.example.org","project_id":s.project,
            "provider":"registrar","expires_on":"2020-01-01"
        }),
    )
    .await
    .expect(StatusCode::CREATED);
    sqlx::query("UPDATE contacts SET active=false WHERE id=$1")
        .bind(s.owner.parse::<uuid::Uuid>().unwrap())
        .execute(&db)
        .await
        .unwrap();
    let issues = s.app.get(&s.admin, "/issues").await.expect(StatusCode::OK);
    let rows = issues.as_array().unwrap();
    assert!(
        rows.iter()
            .any(|r| r["name"] == "issue-web" && r["detail"] == "An, An" && r["project"] == "P1")
    );
    assert!(rows.iter().any(|r| r["name"] == "expired.example.org" && r["owner"] == "registrar"));
    assert!(!issues.to_string().contains("enc:v1:"));
    assert!(rows.iter().all(|r| r.get("owner_id").is_none() && r.get("bo_inactive").is_none()));
}

#[sqlx::test]
async fn project_list_preserves_directory_names_when_a_contact_is_an_alias(db: PgPool) {
    let s = Setup::new(db).await;
    let mut full = contact("Directory Owner", "full@example.com");
    full["username"] = json!("directoryowner");
    let full = s.post("/contacts", full).await.expect(StatusCode::CREATED);

    let create_project = async |code: &str, owner: &Value| {
        s.post("/projects", json!({"code":code,"name":code,"description":"","owner_id":id(owner)}))
            .await
            .expect(StatusCode::CREATED)
    };
    let listed_owner = async |project: &Value| {
        let rows = s.app.get(&s.admin, "/projects").await.expect(StatusCode::OK);
        rows.as_array().unwrap().iter().find(|row| row["id"] == project["id"]).unwrap()["owner"]
            .clone()
    };
    let project = create_project("FULL-NAME", &full).await;
    assert_eq!(listed_owner(&project).await, "Directory Owner");

    let mut alias = contact("directoryowner", "alias@example.com");
    alias["username"] = json!("directoryowner");
    let alias = s.post("/contacts", alias).await.expect(StatusCode::CREATED);
    let alias_project = create_project("ALIAS", &alias).await;
    assert_eq!(listed_owner(&project).await, "Directory Owner");
    assert_eq!(listed_owner(&alias_project).await, "Directory Owner");
}

#[sqlx::test]
async fn issues_use_the_contacts_inherited_from_the_project(db: PgPool) {
    let s = Setup::new(db.clone()).await;
    let mut new_owner = contact("Project Owner", "new-owner@example.com");
    new_owner["active"] = json!(false);
    let owner = s.post("/contacts", new_owner).await.expect(StatusCode::CREATED);
    let mut new_bo = contact("Project BO", "new-bo@example.com");
    new_bo["active"] = json!(false);
    let bo = s.post("/contacts", new_bo).await.expect(StatusCode::CREATED);

    let legacy = s.add_server("legacy", "10.0.0.5").await;
    let inherited = s.add_server("inherited", "10.0.0.6").await;
    // Older servers retained their own contacts. New servers can have neither override.
    sqlx::query("UPDATE servers SET owner_id=NULL, bo_id=NULL WHERE id=$1")
        .bind(inherited.parse::<uuid::Uuid>().unwrap())
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE projects SET owner_id=$2, bo_id=$3 WHERE id=$1")
        .bind(s.project.parse::<uuid::Uuid>().unwrap())
        .bind(id(&owner).parse::<uuid::Uuid>().unwrap())
        .bind(id(&bo).parse::<uuid::Uuid>().unwrap())
        .execute(&db)
        .await
        .unwrap();

    let member = s.member().await;
    let (_, outsider) = s.app.account(&s.admin, "outsider@example.com", "user").await;
    for cookie in [&s.admin, &member] {
        let issues = s.app.get(cookie, "/issues").await.expect(StatusCode::OK);
        for server in [&legacy, &inherited] {
            let issue = issues
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == server.as_str() && row["issue"] == "inactive_contact")
                .unwrap();
            assert_eq!(issue["owner"], "Project Owner");
            assert_eq!(issue["detail"], "Project Owner, Project BO");
        }
    }
    assert_eq!(s.app.get(&outsider, "/issues").await.expect(StatusCode::OK), json!([]));
}

#[sqlx::test]
async fn project_roles_separate_ownership_from_resource_edits(db: PgPool) {
    let s = Setup::new(db).await;
    let app = &s.app;
    let (_, admin) = app.account(&s.admin, "projects@example.com", "project_admin").await;
    let (owner_id, owner) = app.account(&s.admin, "owner@example.com", "user").await;
    let (bo_id, bo) = app.account(&s.admin, "bo@example.com", "user").await;
    let project = format!("/projects/{}", s.project);
    let members = format!("{project}/members");
    let server = s.add_server("web", "10.0.0.5").await;
    let secrets = format!("/servers/{server}/secrets");
    let team = |role: &str| json!({"members":[{"user_id":owner_id,"role":"owner"},{"user_id":bo_id,"role":role}]});
    app.call(&admin, "PUT", &members, team("member")).await.expect(StatusCode::NO_CONTENT);
    assert_eq!(app.get(&owner, "/auth/me").await.body["owner_projects"], json!([s.project]));
    app.get(&owner, "/directory").await.expect(StatusCode::OK);
    for invalid in [
        team("owner"),
        json!({"members":[]}),
        json!({"members":[{"user_id":owner_id,"role":"member"}]}),
    ] {
        app.call(&owner, "PUT", &members, invalid).await.expect(StatusCode::FORBIDDEN);
    }
    let mut edit = json!({"code":"P1","name":"P1","description":"","archived":true,"version":1});
    for archived in [true, false] {
        edit["archived"] = json!(archived);
        let saved = app.call(&owner, "PATCH", &project, edit.clone()).await.expect(StatusCode::OK);
        assert_eq!(saved["archived"], archived);
        edit["version"] = saved["version"].clone();
    }
    edit["archived"] = json!(true);
    s.enable_two_factor_for(&bo).await;
    for role in ["infra_bo", "app_bo"] {
        app.call(&owner, "PUT", &members, team(role)).await.expect(StatusCode::NO_CONTENT);
        assert_eq!(app.get(&bo, "/auth/me").await.body["bo_projects"], json!([s.project]));
        app.get(&bo, "/directory").await.expect(StatusCode::FORBIDDEN);
        app.call(&bo, "PUT", &members, team("member")).await.expect(StatusCode::FORBIDDEN);
        app.call(&bo, "PATCH", &project, edit.clone()).await.expect(StatusCode::FORBIDDEN);
        let secret = json!({"kind":"password","label":role,"username":"dev","value":"test"});
        app.call(&bo, "POST", &secrets, secret).await.expect(StatusCode::CREATED);
        app.get(&bo, &secrets).await.expect(StatusCode::OK);
    }
    app.call(&owner, "PUT", &members, team("member")).await.expect(StatusCode::NO_CONTENT);
    app.get(&bo, &secrets).await.expect(StatusCode::FORBIDDEN);
    app.get(&admin, &secrets).await.expect(StatusCode::OK);
}

#[sqlx::test]
async fn catalog_checks_existing_and_requested_kinds(db: PgPool) {
    let app = App::new(db, TwoFactorPolicy::Optional);
    let boss = app.admin().await;
    let (_, project) = app.account(&boss, "projects@example.com", "project_admin").await;
    let (uid, _) = app.account(&boss, "ordinary@example.com", "user").await;
    let (_, office) = app.account(&boss, "office@example.com", "office_admin").await;
    app.project(&project, "PRIVATE").await;
    assert_eq!(app.get(&office, "/projects").await.body, json!([]));
    app.call(&office, "PUT", &format!("/users/{uid}/projects"), json!({"project_ids":[]}))
        .await
        .expect(StatusCode::FORBIDDEN);
    for (kind, allowed, denied, other) in [
        ("source", &project, &office, "asset_type"),
        ("server_role", &project, &office, "asset_type"),
        ("asset_type", &office, &project, "source"),
    ] {
        let mut item = json!({"kind":kind,"name":kind,"cloud":false,"active":true});
        app.call(denied, "POST", "/catalog", item.clone()).await.expect(StatusCode::FORBIDDEN);
        let saved =
            app.call(allowed, "POST", "/catalog", item.clone()).await.expect(StatusCode::CREATED);
        let path = format!("/catalog/{}", id(&saved));
        item["version"] = saved["version"].clone();
        item["kind"] = json!(other);
        for cookie in [allowed, denied] {
            app.call(cookie, "PATCH", &path, item.clone()).await.expect(StatusCode::FORBIDDEN);
        }
        let delete = format!("{path}?version={}", saved["version"]);
        app.call(denied, "DELETE", &delete, Value::Null).await.expect(StatusCode::FORBIDDEN);
        app.call(allowed, "DELETE", &delete, Value::Null).await.expect(StatusCode::NO_CONTENT);
    }
    for (name, cookie) in [("office", &office), ("project", &project)] {
        let location = json!({"kind":"location","name":name,"cloud":false,"active":true});
        app.call(cookie, "POST", "/catalog", location).await.expect(StatusCode::CREATED);
    }
}

#[sqlx::test]
async fn profiles_scope_related_resources(db: PgPool) {
    let s = Setup::new(db).await;
    let member = s.member().await;
    let (id, own) = s.app.account(&s.admin, "an@example.com", "user").await;
    let (_, office) = s.app.account(&s.admin, "hr@example.com", "office_admin").await;
    let (_, project) = s.app.account(&s.admin, "pm@example.com", "project_admin").await;
    let user_path = format!("/profiles/user/{id}");
    let contact_path = format!("/profiles/contact/{}", s.owner);
    s.app.get(&member, &user_path).await.expect(StatusCode::NOT_FOUND);
    s.app.get(&member, &contact_path).await.expect(StatusCode::NOT_FOUND);
    let visible = s.add_server("Visible", "10.0.0.1").await;
    let hidden = s.app.project(&s.admin, "Hidden").await;
    let mut other = s.server("Private", "10.0.0.2");
    other["project_id"] = hidden["id"].clone();
    s.post("/servers", other).await.expect(StatusCode::CREATED);
    let get = async |cookie: &str, path: &str| s.app.get(cookie, path).await.expect(StatusCode::OK);
    // A server relationship alone suffices for the hover.
    let card = get(&member, &user_path).await;
    assert_eq!(card["contact_id"], s.owner);
    assert_eq!(card["servers"], json!([]));
    assert_eq!(card["contact_kind"], "person");
    for pid in [&s.project, hidden["id"].as_str().unwrap()] {
        sqlx::query("INSERT INTO project_members(project_id,user_id,role) VALUES($1::text::uuid,$2::text::uuid,'member')")
            .bind(pid).bind(&id).execute(&s.app.db).await.unwrap();
        sqlx::query("UPDATE projects SET pm_id=$1::text::uuid WHERE id=$2::text::uuid")
            .bind(&s.owner)
            .bind(pid)
            .execute(&s.app.db)
            .await
            .unwrap();
    }
    let card = get(&member, &format!("{contact_path}?project_id={}", s.project)).await;
    assert_eq!(card["user_id"], id);
    assert_eq!(card["username"], "an");
    assert_eq!(card["project_role"], "member");
    let laptop = s
        .post("/catalog", json!({"kind":"asset_type","name":"Laptop","cloud":false,"active":true}))
        .await
        .expect(StatusCode::CREATED);
    let asset = s
        .post(
            "/assets",
            json!({
                "tag":"PC-1","type_id":laptop["id"],"model":"Air","serial":"S1",
                "status":"in_stock","supplier":"","note":""
            }),
        )
        .await
        .expect(StatusCode::CREATED);
    s.post(
        &format!("/assets/{}/hand-over", asset["id"].as_str().unwrap()),
        json!({"contact_id":s.owner,"note":"","version":1}),
    )
    .await
    .expect(StatusCode::NO_CONTENT);
    let detail =
        format!("{user_path}?include_related=true&project_id={}", hidden["id"].as_str().unwrap());
    for (cookie, count, assets) in
        [(&member, 1, false), (&office, 0, true), (&project, 2, false), (&own, 2, true)]
    {
        let p = get(cookie, &detail).await;
        assert_eq!(p["projects"].as_array().unwrap().len(), count);
        assert_eq!(p["servers"].as_array().unwrap().len(), count);
        assert_eq!(p["project_role"].is_null(), count < 2);
        assert_eq!(p["can_view_assets"], assets);
        assert_eq!(p["assets"].as_array().unwrap().len(), usize::from(assets));
        if assets {
            assert_eq!(p["assets"][0]["asset_type"], "Laptop");
        }
        if count == 1 {
            assert_eq!(p["projects"][0]["id"], s.project);
            assert_eq!(p["projects"][0]["contact_roles"], json!(["pm"]));
            assert_eq!(p["servers"][0]["id"], visible);
            assert_eq!(p["servers"][0]["relation"], "both");
            assert_eq!(p["servers"][0]["project_code"], "P1");
        }
    }
    let mut team = contact("Team", "an@example.com");
    team["kind"] = json!("team");
    let team = s.post("/contacts", team).await.expect(StatusCode::CREATED);
    let team_path = format!("/profiles/contact/{}", team["id"].as_str().unwrap());
    let p = get(&project, &team_path).await;
    assert_eq!(p["contact_kind"], "team");
    assert!(p["user_id"].is_null());
    assert!(!p["can_view_assets"].as_bool().unwrap());
    let fallback = s.post("/contacts", contact("AN", "")).await.expect(StatusCode::CREATED);
    let p = get(&own, &format!("/profiles/contact/{}", fallback["id"].as_str().unwrap())).await;
    assert_eq!(p["user_id"], id);
    assert_eq!(p["email"], "an@example.com");
}

#[sqlx::test]
async fn project_and_hover_contact_accounts_share_precedence(db: PgPool) {
    let s = Setup::new(db).await;
    let (user, _) = s.app.account(&s.admin, "directory-label@example.org", "user").await;
    sqlx::query("UPDATE users SET username='linked-login' WHERE id=$1::text::uuid")
        .bind(user)
        .execute(&s.app.db)
        .await
        .unwrap();

    let cases = [
        ("person", "direct-label", "direct@example.org", "Vũ Hải My", Some("direct-label")),
        ("person", "", "directory-label@example.org", "Đỗ An Bình", Some("linked-login")),
        ("person", "", "email-label@example.org", "Phạm Ngọc Ly", Some("email-label")),
        ("person", "", "", "Bùi Khánh Vy", None),
        ("team", "team-account", "team@example.org", "North Team", None),
    ];
    for (kind, username, email, name, account) in cases {
        let mut body = contact(name, email);
        body["kind"] = json!(kind);
        body["username"] = json!(username);
        let entry = s.post("/contacts", body).await.expect(StatusCode::CREATED);
        let contact_id = id(&entry);
        sqlx::query("UPDATE projects SET owner_id=$1::text::uuid WHERE id=$2::text::uuid")
            .bind(contact_id)
            .bind(&s.project)
            .execute(&s.app.db)
            .await
            .unwrap();
        let rows = s.app.get(&s.admin, "/projects").await.expect(StatusCode::OK);
        let project = rows.as_array().unwrap().iter().find(|p| p["id"] == s.project).unwrap();
        assert_eq!(project["owner"], name);
        assert_eq!(project["owner_account"], json!(account));

        let profile = s
            .app
            .get(&s.admin, &format!("/profiles/contact/{contact_id}"))
            .await
            .expect(StatusCode::OK);
        assert_eq!(profile["name"], name);
        assert_eq!(profile["account"], json!(account));
        if email == "direct@example.org" || email == "email-label@example.org" {
            assert!(profile["user_id"].is_null());
        }
    }
}

#[sqlx::test]
async fn credential_permissions_cannot_be_assigned_to_groups(db: PgPool) {
    let s = Setup::new(db).await;
    let group = s
        .post("/groups", json!({"name":"Ops","permissions":["servers.edit"]}))
        .await
        .expect(StatusCode::CREATED);
    let path = format!("/groups/{}", id(&group));
    for permission in ["secrets.view", "secrets.edit"] {
        for (method, url) in [("POST", "/groups"), ("PATCH", path.as_str())] {
            let body = json!({"name":"New","permissions":["servers.edit", permission],"version":1});
            assert_eq!(field(s.app.call(&s.admin, method, url, body).await), "permissions");
        }
    }
}

async fn upload_cert(s: &Setup, cookie: &str, domain: &str) -> common::Reply {
    let request = Request::post(format!("/api/v1/domains/{domain}/files?name=cert.pem"))
        .header(header::COOKIE, cookie)
        .body(Body::from("certificate"))
        .unwrap();
    s.app.send(request).await
}

async fn check_domain_files(s: &Setup, cookie: &str, domain: &str, allowed: bool) {
    use calamine::{Reader, Xlsx};
    let app = &s.app;
    let path = format!("/domains/{domain}/files");
    let actor = if allowed { cookie } else { &s.admin };
    let file = upload_cert(s, actor, domain).await.expect(StatusCode::CREATED);
    let download = format!("/domain-files/{}", id(&file));
    let domains = app.get(cookie, "/domains").await.expect(StatusCode::OK);
    let row = domains.as_array().unwrap().iter().find(|r| id(r) == domain).unwrap();
    assert_eq!(row["file_count"], i32::from(allowed));
    let request = Request::get("/api/v1/domains/export")
        .header(header::COOKIE, cookie)
        .body(Body::empty())
        .unwrap();
    let response = app.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let mut book = Xlsx::new(std::io::Cursor::new(bytes)).unwrap();
    let sheet = book.worksheet_range_at(0).unwrap().unwrap();
    let entry = sheet.rows().skip(1).find(|r| r[2] == row["name"].as_str().unwrap()).unwrap();
    assert_eq!(entry[13].to_string(), i32::from(allowed).to_string());
    if allowed {
        let files = app.get(cookie, &path).await.expect(StatusCode::OK);
        assert_eq!(id(&files[0]), id(&file));
        let request = Request::get(format!("/api/v1{download}"))
            .header(header::COOKIE, cookie)
            .body(Body::empty())
            .unwrap();
        let response = app.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.into_body().collect().await.unwrap().to_bytes(), "certificate");
    } else {
        app.get(cookie, &path).await.expect(StatusCode::FORBIDDEN);
        upload_cert(s, cookie, domain).await.expect(StatusCode::FORBIDDEN);
        app.get(cookie, &download).await.expect(StatusCode::FORBIDDEN);
        app.call(cookie, "DELETE", &download, Value::Null).await.expect(StatusCode::FORBIDDEN);
    }
    app.call(actor, "DELETE", &download, Value::Null).await.expect(StatusCode::NO_CONTENT);
}

async fn check_vault(s: &Setup, cookie: &str, server: &str, allowed: bool) {
    let app = &s.app;
    let path = format!("/servers/{server}/secrets");
    let log = format!("/servers/{server}/secret-log");
    let create = json!({"kind":"password","label":"root","username":"test","value":"private"});
    let update = json!({"label":"new","username":"test","value":"changed","version":1});
    let actor = if allowed { cookie } else { &s.admin };
    let code = if allowed {
        let (key, step) = s.enable_two_factor_for(cookie).await;
        code_at(&key, step + 1)
    } else {
        "000000".into()
    };
    app.call(actor, "POST", &path, create.clone()).await.expect(StatusCode::CREATED);
    let list = app.get(actor, &path).await.expect(StatusCode::OK);
    let secret = format!("/secrets/{}", id(&list[0]));
    let reveal = format!("{secret}/reveal");
    if allowed {
        app.call(cookie, "PATCH", &secret, update).await.expect(StatusCode::NO_CONTENT);
        let shown =
            app.call(cookie, "POST", &reveal, json!({"code":code})).await.expect(StatusCode::OK);
        assert_eq!(shown["value"], "changed");
        let entries = app.get(cookie, &log).await.expect(StatusCode::OK);
        assert_eq!(entries[0]["label"], "new");
    } else {
        for (method, url, body) in [
            ("GET", path.clone(), Value::Null),
            ("GET", log, Value::Null),
            ("POST", path, create),
            ("PATCH", secret.clone(), update),
            ("POST", reveal, json!({"code":code})),
            ("DELETE", format!("{secret}?version=1"), Value::Null),
        ] {
            app.call(cookie, method, &url, body)
                .await
                .expect_error(StatusCode::FORBIDDEN, "forbidden");
        }
    }
    let version = if allowed { 2 } else { 1 };
    app.call(actor, "DELETE", &format!("{secret}?version={version}"), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
}

fn access_report() -> Value {
    json!({"format":"csv","definition":{"dataset":"servers","filters":[],"columns":[
        {"field":"name","title":"Name"},{"field":"access","title":"Access"}
    ]}})
}

#[sqlx::test]
async fn credentials_follow_global_and_project_roles_only(db: PgPool) {
    let s = Setup::new(db).await;
    let app = &s.app;
    let mut data = s.server("web", "10.0.0.5");
    data["access"] = json!("first");
    let created = s.post("/servers", data.clone()).await.expect(StatusCode::CREATED);
    let server = id(&created["server"]);
    let url = format!("/servers/{server}");
    data["version"] = json!(1);
    data["access"] = json!("restricted");
    app.call(&s.admin, "PATCH", &url, data).await.expect(StatusCode::OK);
    let domain = s
        .post("/domains", json!({"kind":"ssl","name":"cert","project_id":s.project}))
        .await
        .expect(StatusCode::CREATED);
    let shared =
        s.post("/domains", json!({"kind":"ssl","name":"shared"})).await.expect(StatusCode::CREATED);
    let members = format!("/projects/{}/members", s.project);
    for role in [
        "superadmin",
        "project_admin",
        "owner",
        "infra_bo",
        "app_bo",
        "office_bo",
        "member",
        "office_admin",
        "legacy",
    ] {
        let global = matches!(role, "superadmin" | "project_admin");
        let allowed = global || matches!(role, "owner" | "infra_bo" | "app_bo" | "office_bo");
        let (uid, cookie) = if role == "superadmin" {
            (String::new(), s.admin.clone())
        } else {
            let account = match role {
                "project_admin" => "project_admin",
                "office_admin" | "office_bo" => "office_admin",
                _ => "user",
            };
            app.account(&s.admin, &format!("{role}@example.com"), account).await
        };
        if !global {
            let membership = match role {
                "owner" | "infra_bo" | "app_bo" => role,
                "office_bo" => "app_bo",
                _ => "member",
            };
            let team = json!({"members":[{"user_id":uid,"role":membership}]});
            app.call(&s.admin, "PUT", &members, team).await.expect(StatusCode::NO_CONTENT);
        }
        if role == "legacy" {
            let group = s
                .post(
                    "/groups",
                    json!({"name":"Legacy","permissions":["servers.edit","projects.edit"]}),
                )
                .await
                .expect(StatusCode::CREATED);
            sqlx::query("UPDATE permission_groups SET permissions = permissions || ARRAY['secrets.view','secrets.edit'] WHERE id=$1")
                .bind(id(&group).parse::<uuid::Uuid>().unwrap()).execute(&app.db).await.unwrap();
            let path = format!("/groups/{}/members", id(&group));
            app.call(&s.admin, "PUT", &path, json!({"user_ids":[uid]}))
                .await
                .expect(StatusCode::NO_CONTENT);
            let groups = app.get(&s.admin, "/groups").await.expect(StatusCode::OK);
            assert!(groups[0]["permissions"].as_array().unwrap().contains(&json!("secrets.edit")));
            for bo in ["infra_bo", "app_bo"] {
                let team = json!({"members":[{"user_id":uid,"role":bo}]});
                app.call(&cookie, "PUT", &members, team).await.expect(StatusCode::FORBIDDEN);
            }
        }
        let me = app.get(&cookie, "/auth/me").await.expect(StatusCode::OK);
        for permission in ["secrets.view", "secrets.edit"] {
            assert_eq!(
                me["permissions"].as_array().unwrap().contains(&json!(permission)),
                global,
                "{role}"
            );
        }
        check_vault(&s, &cookie, server, allowed).await;
        check_domain_files(&s, &cookie, id(&domain), allowed).await;
        check_domain_files(&s, &cookie, id(&shared), global).await;
        let expected = if allowed { "restricted" } else { "" };
        let list = app.get(&cookie, "/servers").await.expect(StatusCode::OK);
        assert_eq!(list[0]["access"], expected, "{role}");
        let detail = app.get(&cookie, &url).await.expect(StatusCode::OK);
        assert_eq!(detail["server"]["access"], expected, "{role}");
        let fields = app.get(&cookie, "/reports/fields").await.expect(StatusCode::OK);
        assert_eq!(
            fields["servers"].as_array().unwrap().iter().any(|f| f["field"] == "access"),
            allowed,
            "{role}"
        );
        let (status, csv) = s.download(&cookie, access_report()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            String::from_utf8(csv).unwrap(),
            format!("\u{feff}Name,Access\nweb,{expected}\n"),
            "{role}"
        );
        let history = app.get(&cookie, "/changes").await;
        if allowed || role == "legacy" {
            let changes = history.expect(StatusCode::OK);
            assert_eq!(changes.as_array().unwrap().len(), 2);
            for (snapshot, value) in [
                (&changes[0]["detail"]["before"], "first"),
                (&changes[0]["detail"]["after"], "restricted"),
                (&changes[1]["detail"], "first"),
            ] {
                assert_eq!(
                    snapshot.get("access").and_then(Value::as_str),
                    allowed.then_some(value),
                    "{role}"
                );
            }
        } else {
            history.expect(StatusCode::FORBIDDEN);
        }
    }
}

#[sqlx::test]
async fn server_editors_cannot_copy_or_replace_hidden_credentials(db: PgPool) {
    let s = Setup::new(db).await;
    let app = &s.app;
    let (uid, editor) = app.account(&s.admin, "editor@example.com", "it").await;
    let other = app.project(&s.admin, "P2").await;
    for (pid, role) in [(&s.project[..], "member"), (id(&other), "owner")] {
        let team = json!({"members":[{"user_id":uid,"role":role}]});
        app.call(&s.admin, "PUT", &format!("/projects/{pid}/members"), team)
            .await
            .expect(StatusCode::NO_CONTENT);
    }
    let mut web = s.server("web", "10.0.0.1");
    web["access"] = json!("hidden");
    let created = s.post("/servers", web.clone()).await.expect(StatusCode::CREATED);
    let path = format!("/servers/{}", id(&created["server"]));
    web["version"] = json!(1);
    web["note"] = json!("updated");
    web["access"] = json!("injected");
    let saved = app.call(&editor, "PATCH", &path, web.clone()).await.expect(StatusCode::OK);
    assert_eq!(saved["server"]["access"], "");
    let actual = app.get(&s.admin, &path).await.expect(StatusCode::OK);
    assert_eq!(actual["server"]["note"], "updated");
    assert_eq!(actual["server"]["access"], "hidden");
    web["version"] = saved["server"]["version"].clone();
    web["project_id"] = other["id"].clone();
    app.call(&editor, "PATCH", &path, web.clone()).await.expect(StatusCode::FORBIDDEN);

    let mut mine = s.server("mine", "10.0.0.2");
    mine["project_id"] = other["id"].clone();
    mine["access"] = json!("visible");
    let created =
        app.call(&editor, "POST", "/servers", mine.clone()).await.expect(StatusCode::CREATED);
    let mine_path = format!("/servers/{}", id(&created["server"]));
    let (status, csv) = s.download(&editor, access_report()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(String::from_utf8(csv).unwrap(), "\u{feff}Name,Access\nweb,\nmine,visible\n");
    let mut filtered = access_report();
    filtered["definition"]["filters"] =
        json!([{"field":"access","operator":"contains","value":"hidden"}]);
    let (_, csv) = s.download(&editor, filtered).await;
    assert_eq!(String::from_utf8(csv).unwrap(), "\u{feff}Name,Access\n");

    // Server editing alone cannot transfer access instructions to another project.
    mine["version"] = json!(1);
    mine["project_id"] = json!(s.project);
    mine["access"] = json!("injected");
    app.call(&editor, "PATCH", &mine_path, mine.clone()).await.expect(StatusCode::FORBIDDEN);
    let unchanged = app.get(&s.admin, &mine_path).await.expect(StatusCode::OK);
    assert_eq!(unchanged["server"]["project_id"], other["id"]);
    assert_eq!(unchanged["server"]["access"], "visible");
    mine["access"] = json!("visible");
    app.call(&s.admin, "PATCH", &mine_path, mine).await.expect(StatusCode::OK);

    // Historical access remains scoped to its original project after an admin moves the server.
    web["access"] = json!("replacement");
    app.call(&s.admin, "PATCH", &path, web).await.expect(StatusCode::OK);
    let changes = app.get(&editor, "/changes").await.expect(StatusCode::OK);
    assert!(changes.to_string().contains("replacement"));
    assert!(!changes.to_string().contains("hidden"));
    assert!(!changes.to_string().contains("visible"));

    // A missing server cannot establish a project for legacy audit entries.
    let missing = uuid::Uuid::now_v7();
    infraplot::audit::record(
        &app.cipher,
        &mut app.db.acquire().await.unwrap(),
        None,
        "update",
        "server",
        missing,
        json!({"access":"orphan","before":{"access":"orphan"},"after":{"access":"orphan"}}),
    )
    .await
    .unwrap();
    let history = format!("/changes?server_id={missing}");
    let redacted = app.get(&editor, &history).await.expect(StatusCode::OK);
    assert_eq!(redacted[0]["detail"], json!({"before":{},"after":{}}));
    let full = app.get(&s.admin, &history).await.expect(StatusCode::OK);
    assert_eq!(full[0]["detail"]["before"]["access"], "orphan");

    let mut new = s.server("new", "10.0.0.3");
    new["access"] = json!("injected");
    app.call(&editor, "POST", "/servers", new).await.expect(StatusCode::CREATED);
    let csv = "name,vmid,source,project,owner,bo,role,network,ips,access\nimport,vm-import,Cloud,P1,An,An,Web,LAN,10.0.0.4,injected";
    let import = json!({"csv":csv,"create_missing":false,"commit":true});
    let result = app.call(&editor, "POST", "/import/servers", import).await.expect(StatusCode::OK);
    assert_eq!(result["saved"], true, "{result}");
    let list = app.get(&s.admin, "/servers").await.expect(StatusCode::OK);
    for name in ["new", "import"] {
        let row = list.as_array().unwrap().iter().find(|r| r["name"] == name).unwrap();
        assert_eq!(row["access"], "");
    }

    let mut cert = json!({"kind":"ssl","name":"cert","project_id":s.project});
    let domain = s.post("/domains", cert.clone()).await.expect(StatusCode::CREATED);
    let domain_path = format!("/domains/{}", id(&domain));
    upload_cert(&s, &s.admin, id(&domain)).await.expect(StatusCode::CREATED);
    cert["version"] = domain["version"].clone();
    let edited =
        app.call(&editor, "PATCH", &domain_path, cert.clone()).await.expect(StatusCode::OK);
    assert_eq!(edited["file_count"], 0);
    cert["version"] = edited["version"].clone();
    cert["project_id"] = other["id"].clone();
    app.call(&editor, "PATCH", &domain_path, cert).await.expect(StatusCode::FORBIDDEN);
    app.call(&editor, "DELETE", &domain_path, Value::Null).await.expect(StatusCode::FORBIDDEN);
}

#[sqlx::test]
async fn moving_server_credentials_requires_access_in_both_projects(db: PgPool) {
    let s = Setup::new(db).await;
    let app = &s.app;
    let (uid, editor) = app.account(&s.admin, "editor@example.com", "user").await;
    let group = s
        .post("/groups", json!({"name":"Editors","permissions":["servers.edit"]}))
        .await
        .expect(StatusCode::CREATED);
    app.call(
        &s.admin,
        "PUT",
        &format!("/groups/{}/members", id(&group)),
        json!({"user_ids":[uid]}),
    )
    .await
    .expect(StatusCode::NO_CONTENT);
    let destination = app.project(&s.admin, "P2").await;
    let set_role = async |project: &str, role: &str| {
        let team = json!({"members":[{"user_id":uid,"role":role}]});
        app.call(&s.admin, "PUT", &format!("/projects/{project}/members"), team)
            .await
            .expect(StatusCode::NO_CONTENT);
    };
    // The reveal log survives deletion of the last secret.
    let logged = s.add_server("logged", "10.0.0.1").await;
    check_vault(&s, &s.admin, &logged, true).await;
    let vault = s.add_server("vault", "10.0.0.2").await;
    let secret = json!({"kind":"password","label":"root","username":"root","value":"private"});
    s.post(&format!("/servers/{vault}/secrets"), secret).await.expect(StatusCode::CREATED);
    let mut access = s.server("access", "10.0.0.3");
    access["access"] = json!("SSH via VPN");
    let created = s.post("/servers", access.clone()).await.expect(StatusCode::CREATED);

    for (server, mut input, role) in [
        (logged.as_str(), s.server("logged", "10.0.0.1"), "app_bo"),
        (vault.as_str(), s.server("vault", "10.0.0.2"), "infra_bo"),
        (id(&created["server"]), access, "owner"),
    ] {
        let path = format!("/servers/{server}");
        input["version"] = json!(1);
        input["project_id"] = destination["id"].clone();
        set_role(&s.project, role).await;
        set_role(id(&destination), "member").await;
        app.call(&editor, "PATCH", &path, input.clone()).await.expect(StatusCode::FORBIDDEN);
        set_role(&s.project, "member").await;
        set_role(id(&destination), "app_bo").await;
        app.call(&editor, "PATCH", &path, input.clone()).await.expect(StatusCode::FORBIDDEN);
        set_role(&s.project, role).await;
        let moved = app.call(&editor, "PATCH", &path, input.clone()).await.expect(StatusCode::OK);
        assert_eq!(moved["server"]["project_id"], destination["id"]);
        assert_eq!(moved["server"]["access"], input["access"]);
    }

    // Omitting `access` on PATCH preserves stored access even for authorized callers (e.g. stale restricted form).
    let mut omit_access = s.server("access", "10.0.0.3");
    omit_access.as_object_mut().unwrap().remove("access");
    omit_access["project_id"] = destination["id"].clone();
    omit_access["version"] = json!(2);
    let preserved = app
        .call(&editor, "PATCH", &format!("/servers/{}", id(&created["server"])), omit_access)
        .await
        .expect(StatusCode::OK);
    assert_eq!(preserved["server"]["access"], "SSH via VPN");

    // A server with no credential data can still be moved by a server editor.
    set_role(&s.project, "member").await;
    set_role(id(&destination), "member").await;
    let server = s.add_server("empty", "10.0.0.4").await;
    let mut input = s.server("empty", "10.0.0.4");
    input["version"] = json!(1);
    input["project_id"] = destination["id"].clone();
    app.call(&editor, "PATCH", &format!("/servers/{server}"), input).await.expect(StatusCode::OK);
}

#[sqlx::test]
async fn server_template_shows_access_only_to_credential_editors(db: PgPool) {
    use calamine::{Reader, Xlsx};

    let s = Setup::new(db).await;
    let app = &s.app;
    let (uid, office) = app.account(&s.admin, "office@example.com", "office_admin").await;
    let (_, admin) = app.account(&s.admin, "admin@example.com", "project_admin").await;
    let group = s
        .post("/groups", json!({"name":"Editors","permissions":["servers.edit"]}))
        .await
        .expect(StatusCode::CREATED);
    app.call(
        &s.admin,
        "PUT",
        &format!("/groups/{}/members", id(&group)),
        json!({"user_ids":[uid]}),
    )
    .await
    .expect(StatusCode::NO_CONTENT);
    let check = async |cookie: &str, allowed: bool| {
        let request = Request::get("/api/v1/import/servers/template")
            .header(header::COOKIE, cookie)
            .body(Body::empty())
            .unwrap();
        let response = app.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let mut book = Xlsx::new(std::io::Cursor::new(bytes)).unwrap();
        let data = book.worksheet_range("Data").unwrap();
        let guide = book.worksheet_range("Guide").unwrap();
        let headers = data.rows().next().unwrap();
        assert!(headers.iter().eq(guide.rows().skip(1).map(|row| &row[0])));
        assert!(headers.iter().any(|cell| cell == "note"));
        assert_eq!(headers.iter().any(|cell| cell == "access"), allowed);
        for sheet in [&data, &guide] {
            assert_eq!(sheet.rows().flatten().any(|cell| cell == "SSH qua VPN"), allowed);
        }
    };
    check(&admin, true).await;
    check(&s.member().await, false).await;
    for role in ["member", "owner", "infra_bo", "app_bo"] {
        let team = json!({"members":[{"user_id":uid,"role":role}]});
        app.call(&s.admin, "PUT", &format!("/projects/{}/members", s.project), team)
            .await
            .expect(StatusCode::NO_CONTENT);
        check(&office, role != "member").await;
    }
}

#[sqlx::test]
async fn project_soft_delete_trash_restore_and_30_day_purge(db: PgPool) {
    let s = Setup::new(db).await;
    let app = &s.app;
    let (owner_id, owner) = app.account(&s.admin, "owner@example.com", "user").await;
    let (bo_id, bo) = app.account(&s.admin, "bo@example.com", "user").await;
    let (member_id, member) = app.account(&s.admin, "member@example.com", "user").await;
    let (_, proj_admin) = app.account(&s.admin, "padmin@example.com", "project_admin").await;
    let (office_id, office) = app.account(&s.admin, "office@example.com", "office_admin").await;

    // Even a permission group with projects.edit cannot delete a project.
    let group = s
        .post("/groups", json!({"name": "ProjEdit", "permissions": ["projects.edit"]}))
        .await
        .expect(StatusCode::CREATED);
    app.call(
        &s.admin,
        "PUT",
        &format!("/groups/{}/members", id(&group)),
        json!({"user_ids": [office_id]}),
    )
    .await
    .expect(StatusCode::NO_CONTENT);

    let team = json!({
        "members": [
            {"user_id": owner_id, "role": "owner"},
            {"user_id": bo_id, "role": "infra_bo"},
            {"user_id": member_id, "role": "member"}
        ]
    });
    app.call(&s.admin, "PUT", &format!("/projects/{}/members", s.project), team)
        .await
        .expect(StatusCode::NO_CONTENT);

    let server_id = s.add_server("web-01", "10.0.0.50").await;
    s.enable_two_factor_for(&s.admin).await;
    s.post(
        &format!("/servers/{server_id}/secrets"),
        json!({"kind": "password", "label": "root", "username": "root", "value": "topsecret"}),
    )
    .await
    .expect(StatusCode::CREATED);
    let domain = s
        .post(
            "/domains",
            json!({"kind": "domain", "name": "trash.example.com", "project_id": s.project}),
        )
        .await
        .expect(StatusCode::CREATED);
    upload_cert(&s, &s.admin, id(&domain)).await.expect(StatusCode::CREATED);
    s.post(&format!("/projects/{}/maps", s.project), json!({"name": "Main"}))
        .await
        .expect(StatusCode::CREATED);

    let project_path = format!("/projects/{}", s.project);
    let restore_path = format!("{project_path}/restore");
    let permanent_path = format!("{project_path}/permanent");

    // Non-owner / non-project-admin cannot delete.
    for denied in [&member, &bo, &office] {
        app.call(denied, "DELETE", &project_path, Value::Null).await.expect(StatusCode::FORBIDDEN);
    }

    // Owner moves the project to Trash.
    app.call(&owner, "DELETE", &project_path, Value::Null).await.expect(StatusCode::NO_CONTENT);

    // Hidden from normal APIs while in Trash.
    assert!(
        app.get(&s.admin, "/projects").await.expect(StatusCode::OK).as_array().unwrap().is_empty()
    );
    app.get(&s.admin, &project_path).await.expect(StatusCode::NOT_FOUND);
    assert!(
        app.get(&s.admin, "/servers").await.expect(StatusCode::OK).as_array().unwrap().is_empty()
    );
    app.get(&s.admin, &format!("/servers/{server_id}")).await.expect(StatusCode::NOT_FOUND);
    assert!(
        app.get(&s.admin, "/domains").await.expect(StatusCode::OK).as_array().unwrap().is_empty()
    );
    assert!(
        app.get(&s.admin, "/search?q=P1")
            .await
            .expect(StatusCode::OK)
            .as_array()
            .unwrap()
            .is_empty()
    );

    // Visible in Trash for SuperAdmin, ProjectAdmin, and the project's Owner — not BO/Member/Office.
    for allowed in [&s.admin, &proj_admin, &owner] {
        let trash = app.get(allowed, "/projects/trash").await.expect(StatusCode::OK);
        let rows = trash.as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], s.project);
        assert_eq!(rows[0]["servers"], 1);
        assert_eq!(rows[0]["domains"], 1);
        assert_eq!(rows[0]["maps"], 1);
    }
    for denied in [&bo, &member, &office] {
        let trash = app.get(denied, "/projects/trash").await.expect(StatusCode::OK);
        assert!(trash.as_array().unwrap().is_empty());
        app.call(denied, "POST", &restore_path, Value::Null).await.expect(StatusCode::FORBIDDEN);
    }

    // Code can be reused while the project is in Trash; restoring fails with 422 on duplicate code.
    let dup = app.project(&s.admin, "P1").await;
    app.call(&owner, "POST", &restore_path, Value::Null)
        .await
        .expect_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid");
    // Delete the duplicate so P1 can be restored.
    app.call(&s.admin, "DELETE", &format!("/projects/{}", id(&dup)), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);

    // Owner cannot permanently delete early, but CAN restore.
    app.call(&owner, "DELETE", &permanent_path, Value::Null).await.expect(StatusCode::FORBIDDEN);
    let restored =
        app.call(&owner, "POST", &restore_path, Value::Null).await.expect(StatusCode::OK);
    assert_eq!(restored["id"], s.project);
    assert_eq!(
        app.get(&s.admin, "/projects").await.expect(StatusCode::OK).as_array().unwrap().len(),
        1
    );
    app.get(&s.admin, &format!("/servers/{server_id}")).await.expect(StatusCode::OK);
    assert_eq!(
        app.get(&s.admin, &format!("/servers/{server_id}/secrets"))
            .await
            .expect(StatusCode::OK)
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // Move to Trash again, then test ProjectAdmin permanent delete releases IPs and removes records.
    app.call(&proj_admin, "DELETE", &project_path, Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
    app.call(&proj_admin, "DELETE", &permanent_path, Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
    let ip_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM ip_addresses WHERE address = '10.0.0.50'::inet")
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(ip_count, 0);

    // Expired project (>30 days in Trash) is not restorable and gets purged by purge_expired().
    let dup_id: uuid::Uuid = id(&dup).parse().unwrap();
    sqlx::query("UPDATE projects SET deleted_at = now() - interval '31 days' WHERE id = $1")
        .bind(dup_id)
        .execute(&app.db)
        .await
        .unwrap();
    assert!(
        app.get(&s.admin, "/projects/trash")
            .await
            .expect(StatusCode::OK)
            .as_array()
            .unwrap()
            .is_empty()
    );
    app.call(&s.admin, "POST", &format!("/projects/{dup_id}/restore"), Value::Null)
        .await
        .expect(StatusCode::NOT_FOUND);
    let purged = infraplot::projects::purge_expired(&app.db, &app.cipher).await.unwrap();
    assert_eq!(purged, 1);
    let remaining: i64 = sqlx::query_scalar("SELECT count(*) FROM projects WHERE id = $1")
        .bind(dup_id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(remaining, 0);
}

#[sqlx::test]
async fn project_docs_crud_revisions_files_and_restricted_rbac(db: PgPool) {
    let s = Setup::new(db).await;
    let app = &s.app;

    let (_, proj_admin) = app.account(&s.admin, "padmin@example.com", "project_admin").await;
    let (owner_id, owner) = app.account(&s.admin, "owner@example.com", "user").await;
    let (infra_bo_id, infra_bo) = app.account(&s.admin, "ibo@example.com", "user").await;
    let (app_bo_id, app_bo) = app.account(&s.admin, "abo@example.com", "user").await;
    let (member_id, member) = app.account(&s.admin, "member@example.com", "user").await;
    let (group_member_id, group_member) = app.account(&s.admin, "groupm@example.com", "user").await;

    // Permission group granting projects.edit + servers.edit must NOT grant doc edit or restricted view.
    let grp = app
        .call(
            &s.admin,
            "POST",
            "/groups",
            json!({
                "name": "Ops Helpers",
                "permissions": ["projects.view", "projects.edit", "servers.edit"]
            }),
        )
        .await
        .expect(StatusCode::CREATED);
    app.call(
        &s.admin,
        "PUT",
        &format!("/groups/{}/members", id(&grp)),
        json!({"user_ids": [group_member_id]}),
    )
    .await
    .expect(StatusCode::NO_CONTENT);

    app.call(
        &s.admin,
        "PUT",
        &format!("/projects/{}/members", s.project),
        json!({
            "members": [
                {"user_id": owner_id, "role": "owner"},
                {"user_id": infra_bo_id, "role": "infra_bo"},
                {"user_id": app_bo_id, "role": "app_bo"},
                {"user_id": member_id, "role": "member"},
                {"user_id": group_member_id, "role": "member"}
            ]
        }),
    )
    .await
    .expect(StatusCode::NO_CONTENT);

    let docs_url = format!("/projects/{}/docs", s.project);

    // Member and permission-group Member cannot create docs.
    for denied in [&member, &group_member] {
        app.call(
            denied,
            "POST",
            &docs_url,
            json!({
                "title": "Blocked Runbook",
                "category": "runbook",
                "tags": [],
                "kind": "markdown",
                "content": "# nope",
                "status": "published",
                "pinned": false,
                "restricted": false,
                "summary": ""
            }),
        )
        .await
        .expect(StatusCode::FORBIDDEN);
    }

    // Owner creates a standard public-to-project runbook.
    let public_doc = app
        .call(
            &owner,
            "POST",
            &docs_url,
            json!({
                "title": "Deploy Runbook Alpha",
                "category": "deployment",
                "tags": ["k8s", "deploy"],
                "kind": "markdown",
                "content": "# Step 1\nRun kubectl apply",
                "status": "published",
                "pinned": true,
                "restricted": false,
                "summary": "Initial release"
            }),
        )
        .await
        .expect(StatusCode::CREATED);
    let public_id = public_doc["doc"]["id"].as_str().unwrap().to_string();
    assert_eq!(public_doc["doc"]["version"], 1);

    // Infra BO updates the doc -> v2, and stale version gets 409 Conflict.
    app.call(
        &infra_bo,
        "PATCH",
        &format!("/docs/{public_id}"),
        json!({
            "title": "Deploy Runbook Alpha",
            "category": "deployment",
            "tags": ["k8s", "deploy"],
            "kind": "markdown",
            "content": "# Step 1\nRun helm upgrade",
            "status": "published",
            "pinned": true,
            "restricted": false,
            "summary": "Switch to Helm",
            "version": 1
        }),
    )
    .await
    .expect(StatusCode::OK);

    app.call(
        &app_bo,
        "PATCH",
        &format!("/docs/{public_id}"),
        json!({
            "title": "Stale Edit",
            "category": "deployment",
            "tags": [],
            "kind": "markdown",
            "content": "stale",
            "status": "published",
            "pinned": false,
            "restricted": false,
            "summary": "",
            "version": 1
        }),
    )
    .await
    .expect(StatusCode::CONFLICT);

    // Revision history has v2 and v1; restore v1 -> creates v3 with v1 content.
    let revs =
        app.get(&member, &format!("/docs/{public_id}/revisions")).await.expect(StatusCode::OK);
    assert_eq!(revs.as_array().unwrap().len(), 2);
    app.call(&member, "POST", &format!("/docs/{public_id}/revisions/1/restore"), Value::Null)
        .await
        .expect(StatusCode::FORBIDDEN);

    let restored = app
        .call(&app_bo, "POST", &format!("/docs/{public_id}/revisions/1/restore"), Value::Null)
        .await
        .expect(StatusCode::OK);
    assert_eq!(restored["doc"]["version"], 3);
    assert!(restored["doc"]["content"].as_str().unwrap().contains("kubectl apply"));

    // Any file can be uploaded, but unknown ones are only ever downloaded.
    let other = Request::post(format!("/api/v1/docs/{public_id}/files?name=page.html"))
        .header(header::COOKIE, &owner)
        .body(Body::from("<script>1</script>"))
        .unwrap();
    let other = app.send(other).await.expect(StatusCode::CREATED);
    let other_id = id(&other);
    let request = Request::get(format!("/api/v1/doc-files/{other_id}?inline=true"))
        .header(header::COOKIE, &member)
        .body(Body::empty())
        .unwrap();
    let other = app.router.clone().oneshot(request).await.unwrap();
    assert!(
        other.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment;")
    );
    assert_eq!(other.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");

    let pdf_req = Request::post(format!("/api/v1/docs/{public_id}/files?name=diagram.pdf"))
        .header(header::COOKIE, &owner)
        .body(Body::from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"))
        .unwrap();
    let pdf_file = app.send(pdf_req).await.expect(StatusCode::CREATED);
    let pdf_id = id(&pdf_file);

    // Inline preview vs download Content-Disposition for member.
    let inline_req = Request::get(format!("/api/v1/doc-files/{pdf_id}?inline=true"))
        .header(header::COOKIE, &member)
        .body(Body::empty())
        .unwrap();
    let inline_res = app.router.clone().oneshot(inline_req).await.unwrap();
    assert_eq!(inline_res.status(), StatusCode::OK);
    assert!(
        inline_res.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("inline;")
    );

    let dl_req = Request::get(format!("/api/v1/doc-files/{pdf_id}"))
        .header(header::COOKIE, &member)
        .body(Body::empty())
        .unwrap();
    let dl_res = app.router.clone().oneshot(dl_req).await.unwrap();
    assert_eq!(dl_res.status(), StatusCode::OK);
    assert!(
        dl_res.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment;")
    );
    let policy = |res: &axum::response::Response| {
        res.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap().to_owned()
    };
    assert_eq!(policy(&inline_res), "frame-ancestors 'self'");
    assert!(policy(&dl_res).contains("frame-ancestors 'none'"));

    // Editing a file keeps what it replaces, refuses stale or mistyped contents, and needs edit access.
    let replace = |who: &str, version: i32, body: &str| {
        Request::put(format!("/api/v1/doc-files/{pdf_id}?version={version}"))
            .header(header::COOKIE, who)
            .body(Body::from(body.to_owned()))
            .unwrap()
    };
    app.send(replace(&member, 1, "%PDF-2")).await.expect(StatusCode::FORBIDDEN);
    app.send(replace(&owner, 1, "plain text")).await.expect(StatusCode::UNPROCESSABLE_ENTITY);
    for version in 1..=6 {
        let saved = app
            .send(replace(&owner, version, &format!("%PDF-{}", version + 1)))
            .await
            .expect(StatusCode::OK);
        assert_eq!(saved["version"], version + 1);
    }
    app.send(replace(&owner, 1, "%PDF-stale")).await.expect(StatusCode::CONFLICT);
    let versions =
        app.get(&member, &format!("/doc-files/{pdf_id}/versions")).await.expect(StatusCode::OK);
    let kept: Vec<_> =
        versions.as_array().unwrap().iter().map(|v| v["version"].as_i64().unwrap()).collect();
    assert_eq!(kept, [6, 5, 4, 3, 2]);
    for (query, expected) in [("", "%PDF-7"), ("?version=7", "%PDF-7"), ("?version=3", "%PDF-3")] {
        let request = Request::get(format!("/api/v1/doc-files/{pdf_id}{query}"))
            .header(header::COOKIE, &member)
            .body(Body::empty())
            .unwrap();
        let response = app.router.clone().oneshot(request).await.unwrap();
        let body = axum::body::to_bytes(response.into_body(), 1000).await.unwrap();
        assert_eq!(body, expected.as_bytes());
    }

    // The list names every file, and a folder can be at the top level.
    let rows = app.get(&member, &docs_url).await.expect(StatusCode::OK);
    let row = rows.as_array().unwrap().iter().find(|row| row["id"] == public_id.as_str()).unwrap();
    let names: Vec<_> =
        row["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["page.html", "diagram.pdf"]);
    let top = json!({ "title": "Top", "category": "", "tags": [], "kind": "file", "content": "",
        "status": "published", "pinned": false, "restricted": false, "summary": "" });
    let top = app.call(&owner, "POST", &docs_url, top).await.expect(StatusCode::CREATED);
    assert_eq!(top["doc"]["category"], "");
    app.call(&owner, "DELETE", &format!("/docs/{}", id(&top["doc"])), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);

    // Create a RESTRICTED doc + attach file: only SuperAdmin, ProjectAdmin, Owner, Infra BO, App BO can see it.
    let secret_doc = app
        .call(
            &owner,
            "POST",
            &docs_url,
            json!({
                "title": "DR Breakglass Vault Procedure",
                "category": "backup_dr",
                "tags": ["breakglass"],
                "kind": "markdown",
                "content": "Unlock hardware key safe",
                "status": "published",
                "pinned": false,
                "restricted": true,
                "summary": "Confidential"
            }),
        )
        .await
        .expect(StatusCode::CREATED);
    let secret_id = secret_doc["doc"]["id"].as_str().unwrap().to_string();
    let secret_pdf = app
        .send(
            Request::post(format!("/api/v1/docs/{secret_id}/files?name=vault.pdf"))
                .header(header::COOKIE, &owner)
                .body(Body::from("%PDF-1.4\nsecret"))
                .unwrap(),
        )
        .await
        .expect(StatusCode::CREATED);
    let secret_file_id = id(&secret_pdf);

    // Authorized roles see both docs & search hits.
    for allowed in [&s.admin, &proj_admin, &owner, &infra_bo, &app_bo] {
        let rows = app.get(allowed, &docs_url).await.expect(StatusCode::OK);
        assert_eq!(rows.as_array().unwrap().len(), 2);
        app.get(allowed, &format!("/docs/{secret_id}")).await.expect(StatusCode::OK);
        let hits = app.get(allowed, "/search?q=Breakglass").await.expect(StatusCode::OK);
        assert!(hits.as_array().unwrap().iter().any(|h| h["id"] == secret_id));
    }

    // Member and permission-group Member NEVER see the restricted doc, its revisions, files, or search hit.
    for denied in [&member, &group_member] {
        let rows = app.get(denied, &docs_url).await.expect(StatusCode::OK);
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["id"], public_id);
        app.get(denied, &format!("/docs/{secret_id}")).await.expect(StatusCode::FORBIDDEN);
        app.get(denied, &format!("/docs/{secret_id}/revisions"))
            .await
            .expect(StatusCode::FORBIDDEN);
        let f_res = app
            .send(
                Request::get(format!("/api/v1/doc-files/{secret_file_id}"))
                    .header(header::COOKIE, denied.as_str())
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(f_res.status, StatusCode::FORBIDDEN);
        app.get(denied, &format!("/doc-files/{secret_file_id}/versions"))
            .await
            .expect(StatusCode::FORBIDDEN);
        let hits = app.get(denied, "/search?q=Breakglass").await.expect(StatusCode::OK);
        assert!(hits.as_array().unwrap().is_empty());
        // Standard doc IS searchable for members.
        let ok_hits = app.get(denied, "/search?q=Deploy").await.expect(StatusCode::OK);
        assert!(
            ok_hits
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["id"] == public_id && h["entity"] == "doc")
        );
    }

    // Soft-deleting the project hides docs; restoring brings them back.
    app.call(&owner, "DELETE", &format!("/projects/{}", s.project), Value::Null)
        .await
        .expect(StatusCode::NO_CONTENT);
    app.get(&owner, &docs_url).await.expect(StatusCode::NOT_FOUND);
    app.get(&owner, &format!("/docs/{public_id}")).await.expect(StatusCode::NOT_FOUND);

    app.call(&owner, "POST", &format!("/projects/{}/restore", s.project), Value::Null)
        .await
        .expect(StatusCode::OK);
    let restored_rows = app.get(&owner, &docs_url).await.expect(StatusCode::OK);
    assert_eq!(restored_rows.as_array().unwrap().len(), 2);
}

#[sqlx::test]
async fn wikihub_settings_and_project_binding_proxy(db: PgPool) {
    use axum::{Json, Router, extract::Query, http::HeaderMap, routing::get};

    const MOCK_TOKEN: &str = "whk_mock_integration_token_123456";
    const ROOT_ID: &str = "11111111-1111-4111-8111-111111111111";
    const CHILD_ID: &str = "22222222-2222-4222-8222-222222222222";
    const OUTSIDE_ID: &str = "33333333-3333-4333-8333-333333333333";

    fn check_bearer(headers: &HeaderMap) -> Result<(), StatusCode> {
        let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok());
        if auth == Some(&format!("Bearer {MOCK_TOKEN}")) {
            Ok(())
        } else {
            Err(StatusCode::UNAUTHORIZED)
        }
    }

    let mock_app = Router::new()
        .route(
            "/api/v1/integration/me",
            get(|headers: HeaderMap| async move {
                check_bearer(&headers)?;
                Ok::<_, StatusCode>(Json(json!({
                    "token_id": "tok-1",
                    "name": "InfraPlot Test",
                    "scope": "write",
                    "site_name": "Mock WikiHub",
                    "spaces": [
                        {"id": "sp-1", "key": "OPS", "name": "Operations", "description": "Ops space", "icon": null}
                    ]
                })))
            }),
        )
        .route(
            "/api/v1/integration/spaces/{key}/pages",
            get(
                |headers: HeaderMap,
                 axum::extract::Path(key): axum::extract::Path<String>,
                 Query(params): Query<std::collections::HashMap<String, String>>| async move {
                    check_bearer(&headers)?;
                    assert_eq!(key, "OPS");
                    let mut pages = vec![
                        json!({
                            "id": ROOT_ID,
                            "space_key": "OPS",
                            "parent_id": null,
                            "slug": "runbooks-root",
                            "title": "Runbooks Root",
                            "status": "published",
                            "updated_at": "2026-12-30T00:00:00Z",
                            "updated_by_name": "Admin",
                            "position": 0,
                            "excerpt": "Root overview"
                        }),
                        json!({
                            "id": CHILD_ID,
                            "space_key": "OPS",
                            "parent_id": ROOT_ID,
                            "slug": "db-failover",
                            "title": "DB Failover",
                            "status": "published",
                            "updated_at": "2026-12-30T00:00:00Z",
                            "updated_by_name": "Admin",
                            "position": 1,
                            "excerpt": "Failover steps"
                        }),
                    ];
                    if params.get("root_page_id").map(String::as_str).unwrap_or("").is_empty() {
                        pages.push(json!({
                            "id": OUTSIDE_ID,
                            "space_key": "OPS",
                            "parent_id": null,
                            "slug": "other-project-doc",
                            "title": "Other Project Doc",
                            "status": "published",
                            "updated_at": "2026-12-30T00:00:00Z",
                            "updated_by_name": "Admin",
                            "position": 2,
                            "excerpt": "Outside subtree"
                        }));
                    }
                    Ok::<_, StatusCode>(Json(json!({
                        "space": {"id": "sp-1", "key": "OPS", "name": "Operations", "description": "Ops space", "icon": null},
                        "pages": pages
                    })))
                },
            )
            .post(
                |headers: HeaderMap,
                 axum::extract::Path(key): axum::extract::Path<String>,
                 Json(body): Json<Value>| async move {
                    check_bearer(&headers)?;
                    assert_eq!(key, "OPS");
                    Ok::<_, StatusCode>((
                        StatusCode::CREATED,
                        Json(json!({
                            "id": "44444444-4444-4444-8444-444444444444",
                            "space_key": "OPS",
                            "slug": "new-runbook",
                            "title": body["title"],
                            "url_path": "/spaces/OPS/pages/new-runbook"
                        })),
                    ))
                },
            ),
        )
        .route(
            "/api/v1/integration/pages/{page_id}",
            get(
                |headers: HeaderMap, axum::extract::Path(page_id): axum::extract::Path<String>| async move {
                    check_bearer(&headers)?;
                    Ok::<_, StatusCode>(Json(json!({
                        "id": page_id,
                        "space_key": "OPS",
                        "space_name": "Operations",
                        "parent_id": ROOT_ID,
                        "slug": "db-failover",
                        "title": "DB Failover",
                        "status": "published",
                        "content_html": "<h1>DB Failover</h1><p>Promote standby</p>",
                        "content_text": "DB Failover Promote standby",
                        "updated_at": "2026-12-30T00:00:00Z",
                        "updated_by_name": "Admin",
                        "url_path": "/spaces/OPS/pages/db-failover"
                    })))
                },
            ),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, mock_app).await;
    });
    let mock_url = format!("http://{addr}");

    let s = Setup::new(db).await;
    let app = &s.app;
    let (owner_id, owner) = app.account(&s.admin, "wh-owner@example.com", "user").await;
    let (member_id, member) = app.account(&s.admin, "wh-member@example.com", "user").await;
    app.call(
        &s.admin,
        "PUT",
        &format!("/projects/{}/members", s.project),
        json!({
            "members": [
                {"user_id": owner_id, "role": "owner"},
                {"user_id": member_id, "role": "member"}
            ]
        }),
    )
    .await
    .expect(StatusCode::NO_CONTENT);

    // Non-superadmin cannot read or update global WikiHub settings.
    app.get(&owner, "/settings/wikihub").await.expect(StatusCode::FORBIDDEN);

    // Super admin saves WikiHub settings; token is never echoed back.
    let saved = app
        .call(
            &s.admin,
            "PUT",
            "/settings/wikihub",
            json!({
                "enabled": true,
                "public_url": "https://wiki.company.local",
                "api_url": mock_url,
                "api_token": MOCK_TOKEN,
                "clear_token": false
            }),
        )
        .await
        .expect(StatusCode::OK);
    assert_eq!(saved["enabled"], true);
    assert_eq!(saved["has_token"], true);
    assert!(saved.get("api_token").is_none());

    // Connection test detects write scope & lists spaces.
    let test_res = app
        .call(&s.admin, "POST", "/settings/wikihub/test", json!({}))
        .await
        .expect(StatusCode::OK);
    assert_eq!(test_res["ok"], true);
    assert_eq!(test_res["can_write"], true);
    assert_eq!(test_res["site_name"], "Mock WikiHub");
    assert_eq!(test_res["spaces"][0]["key"], "OPS");

    // Member cannot bind WikiHub space; Owner can.
    let bind_body = json!({
        "space_key": "OPS",
        "space_name": "Operations",
        "root_page_id": ROOT_ID,
        "root_page_title": "Runbooks Root",
        "pinned_pages": []
    });
    app.call(&member, "PUT", &format!("/projects/{}/wikihub", s.project), bind_body.clone())
        .await
        .expect(StatusCode::FORBIDDEN);
    let bound = app
        .call(&owner, "PUT", &format!("/projects/{}/wikihub", s.project), bind_body)
        .await
        .expect(StatusCode::OK);
    assert_eq!(bound["space_key"], "OPS");
    assert_eq!(bound["can_write"], true);

    // Member can list bound subtree and preview pages inside it.
    let pages = app
        .get(&member, &format!("/projects/{}/wikihub/pages", s.project))
        .await
        .expect(StatusCode::OK);
    assert_eq!(pages["pages"].as_array().unwrap().len(), 2);

    let detail = app
        .get(&member, &format!("/projects/{}/wikihub/page?page_id={CHILD_ID}", s.project))
        .await
        .expect(StatusCode::OK);
    assert_eq!(detail["external_url"], "https://wiki.company.local/spaces/OPS/pages/db-failover");
    assert!(detail["content_html"].as_str().unwrap().contains("Promote standby"));

    // Boundary check: requesting a page outside the project's bound subtree is forbidden (403).
    app.get(&member, &format!("/projects/{}/wikihub/page?page_id={OUTSIDE_ID}", s.project))
        .await
        .expect(StatusCode::FORBIDDEN);

    // Member cannot create WikiHub pages; Owner can.
    app.call(
        &member,
        "POST",
        &format!("/projects/{}/wikihub/pages", s.project),
        json!({"title": "Blocked", "parent_id": null, "content_markdown": "# No"}),
    )
    .await
    .expect(StatusCode::FORBIDDEN);

    let created = app
        .call(
            &owner,
            "POST",
            &format!("/projects/{}/wikihub/pages", s.project),
            json!({"title": "New Runbook", "parent_id": ROOT_ID, "content_markdown": "# Steps"}),
        )
        .await
        .expect(StatusCode::CREATED);
    assert_eq!(created["external_url"], "https://wiki.company.local/spaces/OPS/pages/new-runbook");

    server_handle.abort();
}
