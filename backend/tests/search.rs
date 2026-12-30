//! The Ctrl+K search: who finds which record, and what a result shows.
mod common;

use std::collections::BTreeSet;

use axum::http::StatusCode;
use common::{App, PASSWORD, id};
use infraplot::{TwoFactorPolicy, two_factor::code_at};
use serde_json::{Value, json};
use sqlx::PgPool;

/// Two projects with one record of each kind, and a shared domain and firewall record.
/// Every name has the word "zeta".
struct Setup {
    app: App,
    admin: String,
    one: String,
    two: String,
}

impl Setup {
    async fn new(db: PgPool) -> Self {
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let one = id(&app.project(&admin, "ONE").await).to_owned();
        let two = id(&app.project(&admin, "TWO").await).to_owned();
        let s = Self { app, admin, one, two };
        for (project, tag) in [(&s.one, "one"), (&s.two, "two")] {
            s.post(
                &format!("/projects/{project}/vpcs"),
                json!({"name":format!("zeta-vpc-{tag}"),"cidr":"10.9.0.0/16","note":"note-canary"}),
            )
            .await;
            s.post(
                &format!("/projects/{project}/security-groups"),
                json!({"name":format!("zeta-sg-{tag}"),"sg_id":format!("sg-{tag}")}),
            )
            .await;
            s.domain(Some(project), &format!("zeta-{tag}.example.org")).await;
            s.firewall(Some(project), &format!("zeta-{tag}")).await;
            s.vulnerability(project, &format!("zeta {tag}"), json!({})).await;
        }
        s.domain(None, "zeta-shared.example.org").await;
        s.firewall(None, "zeta-shared").await;
        s
    }

    async fn post(&self, path: &str, body: Value) -> Value {
        self.app.call(&self.admin, "POST", path, body).await.expect(StatusCode::CREATED)
    }

    async fn domain(&self, project: Option<&str>, name: &str) -> Value {
        let body = json!({"kind":"domain","name":name,"project_id":project,"note":"note-canary"});
        self.post("/domains", body).await
    }

    async fn firewall(&self, project: Option<&str>, source: &str) -> Value {
        let body = json!({"project_id":project,"direction":"inbound","action":"allow","source":source,
            "destination":"10.0.0.1","port":"443","protocol":"tcp","status":"pending","note":"note-canary"});
        self.post("/firewall", body).await
    }

    async fn vulnerability(&self, project: &str, title: &str, more: Value) -> Value {
        let mut body =
            json!({"project_id":project,"title":title,"severity":"high","poc":"note-canary"});
        body.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.post("/vulnerabilities", body).await
    }

    async fn members(&self, project: &str, members: Value) {
        self.app
            .call(
                &self.admin,
                "PUT",
                &format!("/projects/{project}/members"),
                json!({"members":members}),
            )
            .await
            .expect(StatusCode::NO_CONTENT);
    }

    async fn group(&self, user: &str, permissions: &[&str]) {
        let group = self.post("/groups", json!({"name":user,"permissions":permissions})).await;
        let path = format!("/groups/{}/members", id(&group));
        self.app
            .call(&self.admin, "PUT", &path, json!({"user_ids":[user]}))
            .await
            .expect(StatusCode::NO_CONTENT);
    }

    async fn search(&self, cookie: &str, q: &str) -> Vec<Value> {
        let hits = self.app.get(cookie, &format!("/search?q={q}")).await.expect(StatusCode::OK);
        hits.as_array().unwrap().clone()
    }

    /// `kind name` of everything called "zeta", and a check that each kind equals its own list.
    async fn zeta(&self, cookie: &str) -> BTreeSet<String> {
        let hits = self.search(cookie, "zeta").await;
        let ids = |kind: &str| -> BTreeSet<String> {
            hits.iter().filter(|h| h["entity"] == kind).map(|h| id(h).to_owned()).collect()
        };
        let list = async |path: String| -> BTreeSet<String> {
            let reply = self.app.get(cookie, &path).await;
            if reply.status == StatusCode::NOT_FOUND {
                return BTreeSet::new();
            }
            let rows = reply.expect(StatusCode::OK);
            rows.as_array().unwrap().iter().map(|r| id(r).to_owned()).collect()
        };
        for (kind, path) in [
            ("domain", "/domains"),
            ("firewall", "/firewall"),
            ("vulnerability", "/vulnerabilities"),
        ] {
            assert_eq!(ids(kind), list(path.into()).await, "{kind}");
        }
        for (kind, path) in [("vpc", "vpcs"), ("security_group", "security-groups")] {
            let mut all = BTreeSet::new();
            for project in [&self.one, &self.two] {
                all.extend(list(format!("/projects/{project}/{path}")).await);
            }
            assert_eq!(ids(kind), all, "{kind}");
        }
        hits.iter()
            .map(|h| format!("{} {}", h["entity"].as_str().unwrap(), h["name"].as_str().unwrap()))
            .collect()
    }
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(ToString::to_string).collect()
}

const SHARED: [&str; 2] =
    ["domain zeta-shared.example.org", "firewall zeta-shared → 10.0.0.1 · 443"];
const ONE: [&str; 5] = [
    "domain zeta-one.example.org",
    "firewall zeta-one → 10.0.0.1 · 443",
    "vulnerability zeta one",
    "vpc zeta-vpc-one",
    "security_group zeta-sg-one",
];
const TWO: [&str; 5] = [
    "domain zeta-two.example.org",
    "firewall zeta-two → 10.0.0.1 · 443",
    "vulnerability zeta two",
    "vpc zeta-vpc-two",
    "security_group zeta-sg-two",
];

#[sqlx::test]
async fn people_find_only_what_their_own_pages_show(db: PgPool) {
    let s = Setup::new(db).await;
    let everything = set(&[&SHARED[..], &ONE, &TWO].concat());

    let (_, outsider) = s.app.account(&s.admin, "outsider@example.com", "user").await;
    assert_eq!(s.zeta(&outsider).await, set(&SHARED));

    let (uid, member) = s.app.account(&s.admin, "member@example.com", "user").await;
    s.members(&s.one, json!([{"user_id":uid,"role":"member"}])).await;
    assert_eq!(s.zeta(&member).await, set(&[&SHARED[..], &ONE].concat()));

    // Every administrator of projects, and anyone granted projects.view, sees all projects.
    assert_eq!(s.zeta(&s.admin).await, everything);
    let (_, manager) = s.app.account(&s.admin, "manager@example.com", "project_admin").await;
    assert_eq!(s.zeta(&manager).await, everything);
    let (uid, viewer) = s.app.account(&s.admin, "viewer@example.com", "user").await;
    s.group(&uid, &["projects.view"]).await;
    assert_eq!(s.zeta(&viewer).await, everything);

    // Seeing all vulnerabilities opens nothing else.
    let (uid, auditor) = s.app.account(&s.admin, "auditor@example.com", "user").await;
    s.group(&uid, &["vulnerabilities.view"]).await;
    assert_eq!(s.zeta(&auditor).await, set(&[&SHARED[..], &[ONE[2], TWO[2]]].concat()));

    // Leaving the project takes effect at once.
    s.members(&s.one, json!([])).await;
    assert_eq!(s.zeta(&member).await, set(&SHARED));
}

#[sqlx::test]
async fn people_handling_a_vulnerability_find_only_that_one(db: PgPool) {
    let s = Setup::new(db).await;
    let (user, assignee) = s.app.account(&s.admin, "assignee@example.com", "user").await;
    let (_, contact) = s.app.account(&s.admin, "contact@example.com", "user").await;
    let (watching, watcher) = s.app.account(&s.admin, "watcher@example.com", "user").await;
    let contacts = s.app.get(&s.admin, "/contacts").await.expect(StatusCode::OK);
    let person = contacts.as_array().unwrap().iter().find(|c| c["email"] == "contact@example.com");
    let person = match person {
        Some(person) => person["id"].clone(),
        None => s.post("/contacts", json!({"kind":"person","name":"Contact","email":"Contact@Example.com","phone":"","department":"","active":true})).await["id"].clone(),
    };
    s.vulnerability(&s.one, "zeta task", json!({"assignee_user_id":user})).await;
    s.vulnerability(&s.one, "zeta contact", json!({"assignee_contact_id":person})).await;
    s.vulnerability(&s.one, "zeta watched", json!({"watchers":[{"user_id":watching}]})).await;

    for (cookie, title) in
        [(&assignee, "zeta task"), (&contact, "zeta contact"), (&watcher, "zeta watched")]
    {
        let own = format!("vulnerability {title}");
        assert_eq!(s.zeta(cookie).await, set(&[SHARED[0], SHARED[1], &own]));
        // The project itself stays closed to them.
        assert!(s.search(cookie, "ONE").await.iter().all(|h| h["entity"] != "project"));
    }

    // An assignee loses the record with the project, like everyone else.
    s.trash(&s.one).await;
    assert_eq!(s.zeta(&assignee).await, set(&SHARED));
}

impl Setup {
    async fn trash(&self, project: &str) {
        sqlx::query("UPDATE projects SET deleted_at = now() WHERE id = $1::uuid")
            .bind(project)
            .execute(&self.app.db)
            .await
            .unwrap();
    }
}

#[sqlx::test]
async fn trashed_projects_hide_everything_inside(db: PgPool) {
    let s = Setup::new(db).await;
    let (uid, owner) = s.app.account(&s.admin, "owner@example.com", "user").await;
    s.members(&s.one, json!([{"user_id":uid,"role":"owner"}])).await;
    s.trash(&s.one).await;
    assert_eq!(s.zeta(&owner).await, set(&SHARED));
    assert_eq!(s.zeta(&s.admin).await, set(&[&SHARED[..], &TWO].concat()));

    sqlx::query("UPDATE projects SET deleted_at = NULL").execute(&s.app.db).await.unwrap();
    assert_eq!(s.zeta(&owner).await, set(&[&SHARED[..], &ONE].concat()));
}

#[sqlx::test]
async fn results_match_without_accents_and_say_where_they_belong(db: PgPool) {
    let s = Setup::new(db).await;
    s.vulnerability(&s.one, "Lỗ hổng Đăng nhập", json!({"affected_target":"10.1.2.3"})).await;
    for q in ["lo%20hong%20dang", "nhap%20lo", "L%E1%BB%96%20H%E1%BB%94NG", "10.1.2.3"] {
        let hits = s.search(&s.admin, q).await;
        assert_eq!(hits.len(), 1, "{q}: {hits:?}");
        assert_eq!(hits[0]["name"], "Lỗ hổng Đăng nhập");
        assert_eq!(hits[0]["detail"], "ONE-V-002 · 10.1.2.3");
        assert_eq!(hits[0]["tags"], json!(["high", "open"]));
        assert_eq!(hits[0]["project_id"], json!(s.one));
    }
    // Every word has to match, and marks alone are not a search.
    assert!(s.search(&s.admin, "dang%20missing").await.is_empty());
    assert!(s.search(&s.admin, "%CC%80").await.is_empty());

    let one = |hits: Vec<Value>, kind: &str| {
        hits.into_iter().find(|h| h["entity"] == kind).unwrap_or_else(|| panic!("{kind}"))
    };
    assert_eq!(
        one(s.search(&s.admin, "10.9.0.0%20one").await, "vpc")["detail"],
        "ONE · 10.9.0.0/16"
    );
    let group = one(s.search(&s.admin, "sg-two").await, "security_group");
    assert_eq!(group["detail"], "TWO · sg-two");
    let rule = one(s.search(&s.admin, "zeta-one%20443").await, "firewall");
    assert_eq!(rule["detail"], "ONE · TCP · inbound ALLOW");
    assert_eq!(rule["tags"], json!(["pending"]));
    let shared = one(s.search(&s.admin, "zeta-shared").await, "domain");
    assert_eq!(shared["tags"], json!(["domain"]));
    assert!(shared.get("project_id").is_none());
}

#[sqlx::test]
async fn notes_and_credentials_stay_out_and_each_kind_is_capped(db: PgPool) {
    let s = Setup::new(db).await;
    // Storing a credential needs a second factor.
    let password = json!({"current_password":PASSWORD});
    let setup = s.app.call(&s.admin, "POST", "/auth/2fa/setup", password).await;
    let setup = setup.expect(StatusCode::OK);
    let key = setup["secret"].as_str().unwrap().as_bytes();
    let key = data_encoding::BASE32_NOPAD.decode(key).unwrap();
    let code = json!({"code":code_at(&key, chrono::Utc::now().timestamp() / 30)});
    s.app.call(&s.admin, "POST", "/auth/2fa/enable", code).await.expect(StatusCode::OK);
    let network = s.post("/networks", json!({"name":"LAN","note":""})).await["id"].clone();
    let mut refs = Vec::new();
    for kind in ["source", "server_role"] {
        let item = json!({"kind":kind,"name":kind,"cloud":false,"active":true});
        refs.push(s.post("/catalog", item).await["id"].clone());
    }
    let person = json!({"kind":"person","name":"An","email":"an@example.com","phone":"","department":"","active":true});
    let person = s.post("/contacts", person).await["id"].clone();
    let server = json!({"name":"zeta-server","vmid":"vm-1","source_id":refs[0],"project_id":s.one,"owner_id":person,
        "bo_id":person,"role_id":refs[1],"location_id":null,"environment":"production","status":"active","os":"",
        "cpu":2,"ram_gb":null,"disk_gb":null,"access":"note-canary","note":"note-canary","security_group_ids":[],
        "elastic_ip":"","ports":[],"depends_on":[],"ips":[{"network_id":network,"address":"10.0.0.5","is_primary":true,"note":""}]});
    let server = s.post("/servers", server).await["server"].clone();
    s.post(
        &format!("/servers/{}/secrets", id(&server)),
        json!({"kind":"password","label":"zeta-secret","username":"zeta-login","value":"zeta-value","note":"note-canary"}),
    )
    .await;
    assert!(s.search(&s.admin, "note-canary").await.is_empty());
    let found = json!(s.search(&s.admin, "zeta").await).to_string();
    assert!(found.contains("zeta-server"));
    for hidden in ["note-canary", "zeta-secret", "zeta-login", "zeta-value", "enc:v1:"] {
        assert!(!found.contains(hidden), "{hidden}");
    }
    for n in 0..12 {
        s.domain(None, &format!("many-{n:02}.example.org")).await;
    }
    let hits = s.search(&s.admin, "many").await;
    assert_eq!(hits.len(), 8);
    assert_eq!(hits[0]["name"], "many-00.example.org");
}
