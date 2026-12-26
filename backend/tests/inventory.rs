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

    async fn add_server(&self, name: &str, ip: &str) -> String {
        let row = self.post("/servers", self.server(name, ip)).await.expect(StatusCode::CREATED);
        id(&row["server"]).to_owned()
    }

    /// A project team member who may only see `self.project`.
    async fn member(&self) -> String {
        let (user, cookie) = self.app.account(&self.admin, "dev@example.com", "project").await;
        let path = format!("/projects/{}/members", self.project);
        self.app
            .call(&self.admin, "PUT", &path, json!({ "user_ids": [user] }))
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
    let members = json!({ "members": [{"user_id": uid, "role": "admin"}] });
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
async fn project_admin_cannot_create_directory_entries_by_import(db: PgPool) {
    let s = Setup::new(db).await;
    let (uid, editor) = s.app.account(&s.admin, "editor@example.com", "user").await;
    let members = json!({ "members": [{"user_id": uid, "role": "admin"}] });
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
    let mut cookies = vec![("admin", s.admin.clone())];
    for role in ["it", "project", "hr", "employee"] {
        let (_, cookie) = s.app.account(&s.admin, &format!("{role}@example.com"), role).await;
        cookies.push((role, cookie));
    }
    let infra: &[&str] = &["admin", "it"];
    let assets: &[&str] = &["admin", "it", "hr"];
    let asset = json!({ "tag": "", "type_id": none, "model": "", "serial": "", "status": "in_stock", "location_id": null, "purchased_on": null, "price": null, "supplier": "", "warranty_until": null, "note": "" });
    let import = json!({ "csv": "name\n", "create_missing": false, "commit": false });
    let definition =
        json!({ "dataset": "servers", "columns": [], "filters": [], "split_by": null });
    let secret = json!({ "kind": "password", "label": "", "username": "", "value": "" });
    let routes: Vec<(&str, String, Value, &[&str])> = vec![
        ("POST", "/servers".into(), s.server("", ""), infra),
        ("POST", "/servers/bulk".into(), json!({ "ids": [] }), infra),
        ("POST", format!("/servers/{none}/review"), Value::Null, infra),
        ("POST", format!("/servers/{none}/release-ips"), Value::Null, infra),
        ("POST", "/import/servers".into(), import.clone(), infra),
        ("POST", "/networks".into(), json!({ "name": "", "note": "" }), infra),
        ("POST", "/ips".into(), json!({ "network_id": none, "address": "", "note": "" }), infra),
        ("DELETE", format!("/ips/{none}"), Value::Null, infra),
        ("GET", "/ips".into(), Value::Null, infra),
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
        ("PUT", format!("/assets/{none}/ips"), json!([]), infra),
        ("POST", "/inventories".into(), json!({ "name": "", "location_id": null }), assets),
        ("POST", format!("/inventories/{none}/close"), Value::Null, assets),
        ("POST", "/contacts".into(), contact("", ""), assets),
        (
            "POST",
            "/report-templates".into(),
            json!({ "name": "", "definition": definition }),
            assets,
        ),
        ("POST", "/groups".into(), json!({ "name": "", "permissions": [] }), &["admin"]),
        ("PUT", format!("/groups/{none}/members"), json!({ "user_ids": [] }), &["admin"]),
        ("GET", "/backups".into(), Value::Null, &["admin"]),
        ("POST", "/backups".into(), Value::Null, &["admin"]),
        ("GET", format!("/servers/{none}/secrets"), Value::Null, &["admin"]),
        ("GET", format!("/servers/{none}/secret-log"), Value::Null, &["admin"]),
        ("POST", format!("/servers/{none}/secrets"), secret, &["admin"]),
        ("POST", format!("/secrets/{none}/reveal"), json!({ "code": "000000" }), &["admin"]),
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
    assert_eq!(response.headers()[header::CONTENT_DISPOSITION], "attachment; filename=\"so-do.pdf\"");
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

    let setup = s
        .post("/auth/2fa/setup", json!({ "current_password": PASSWORD }))
        .await
        .expect(StatusCode::OK);
    let key =
        data_encoding::BASE32_NOPAD.decode(setup["secret"].as_str().unwrap().as_bytes()).unwrap();
    let step = chrono::Utc::now().timestamp() / 30;
    s.post("/auth/2fa/enable", json!({ "code": code_at(&key, step) })).await.expect(StatusCode::OK);
    s.post(&path, input).await.expect(StatusCode::CREATED);

    let list = s.app.get(&s.admin, &path).await.expect(StatusCode::OK);
    assert!(!list.to_string().contains(VALUE));
    let reveal = format!("/secrets/{}/reveal", id(&list[0]));
    assert_eq!(field(s.post(&reveal, json!({ "code": "000000" })).await), "code");
    let code = json!({ "code": code_at(&key, step + 1) });
    let shown = s.post(&reveal, code.clone()).await.expect(StatusCode::OK);
    assert_eq!(shown["value"], VALUE);
    assert_eq!(field(s.post(&reveal, code).await), "code");

    // IT does not see credentials unless someone grants it.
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
    assert_eq!(secrets::rotate_key(&s.app.db, &old, &new).await.unwrap(), 2);
    assert!(secrets::rotate_key(&s.app.db, &old, &new).await.is_err());
    assert_eq!(secrets::rotate_key(&s.app.db, &new, &old).await.unwrap(), 2);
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
        let plain =
            cipher.decrypt_json(&format!("map_versions.data:{map_id}:{version}"), &raw_data).unwrap();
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
