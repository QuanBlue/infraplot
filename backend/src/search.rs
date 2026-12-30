//! Search the records visible to this user. Only fetch columns used by search.
//!
//! Every kind applies the visibility rule of its own list, so a hit never shows more than that page.
//! Notes, credentials and file names are never searched or returned.

use std::collections::HashMap;

use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
use uuid::Uuid;

use crate::{
    AppState,
    auth::{Permission, User},
    error::{ApiError, ApiResult, text},
    vulnerabilities::user_contact_ids,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/search", get(search))
}

#[derive(Deserialize)]
struct Search {
    q: String,
}

#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SearchHit {
    /// `server`, `project`, `domain`, `vulnerability`, `vpc`, `security_group`, `firewall`, `asset` or `doc`.
    entity: String,
    id: Uuid,
    name: String,
    detail: String,
    /// Kind, severity or status, for the interface to put into words.
    tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    project_id: Option<Uuid>,
}

impl SearchHit {
    fn new(entity: &str, row: &Value, name: String, detail: &[&str]) -> ApiResult<Self> {
        Ok(Self {
            entity: entity.into(),
            id: uuid_field(row, "id")?,
            name,
            detail: join_non_empty(detail),
            ..Self::default()
        })
    }

    fn tagged(mut self, tags: &[&str]) -> Self {
        self.tags = tags.iter().map(ToString::to_string).collect();
        self
    }

    fn within(mut self, project_id: Option<Uuid>) -> Self {
        self.project_id = project_id;
        self
    }
}

fn str_field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn uuid_field(v: &Value, key: &str) -> ApiResult<Uuid> {
    serde_json::from_value(v[key].clone()).map_err(ApiError::internal)
}

fn project_field(v: &Value) -> ApiResult<Option<Uuid>> {
    serde_json::from_value(v["project_id"].clone()).map_err(ApiError::internal)
}

fn join_non_empty(parts: &[&str]) -> String {
    parts.iter().copied().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// Same as `fold` in the browser: lower case without Vietnamese marks.
fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.to_lowercase().replace('đ', "d").nfd().filter(|c| !is_combining_mark(*c)).collect()
}

/// The hits of one kind, best first.
struct Group<'a> {
    words: &'a [String],
    found: Vec<((bool, bool, bool, String), SearchHit)>,
}

impl<'a> Group<'a> {
    fn new(words: &'a [String]) -> Self {
        Self { words, found: Vec::new() }
    }

    /// Keeps the record when every word typed is in its name or in `more`.
    /// Matches in the name come first, and records no longer in use (`late`) come last.
    fn offer(&mut self, hit: SearchHit, more: &[&str], late: bool) {
        let name = fold(&hit.name);
        let all = fold(&format!("{} {}", hit.name, more.join(" ")));
        if self.words.iter().all(|word| all.contains(word)) {
            let elsewhere = !self.words.iter().all(|word| name.contains(word));
            let inside = !name.starts_with(&self.words[0]);
            self.found.push(((elsewhere, inside, late, name), hit));
        }
    }

    fn best(mut self, limit: usize) -> impl Iterator<Item = SearchHit> {
        self.found.sort_by(|a, b| a.0.cmp(&b.0));
        self.found.into_iter().take(limit).map(|(_, hit)| hit)
    }
}

/// Decrypts rows without holding the worker for a whole table.
async fn open(state: &AppState, table: &str, raw: Vec<Value>) -> ApiResult<Vec<Value>> {
    let mut rows = Vec::with_capacity(raw.len());
    for (i, row) in raw.into_iter().enumerate() {
        if i % 100 == 99 {
            tokio::task::yield_now().await;
        }
        rows.push(state.cipher.open_record(table, row)?);
    }
    Ok(rows)
}

async fn search(
    user: User,
    State(state): State<AppState>,
    Query(Search { q }): Query<Search>,
) -> ApiResult<Json<Vec<SearchHit>>> {
    let q = fold(&text("q", &q, 0, 100)?);
    let words: Vec<String> = q.split_whitespace().map(str::to_owned).collect();
    if words.is_empty() {
        return Ok(Json(Vec::new()));
    }

    // Projects this user may open. Trashed ones are left out, and so is everything inside them.
    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(p) FROM (
            SELECT id,code,name,archived FROM projects
            WHERE deleted_at IS NULL
              AND ($1 OR id IN (SELECT project_id FROM project_members WHERE user_id = $2))
        ) p",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut projects = Group::new(&words);
    let mut visible: HashMap<Uuid, (String, String)> = HashMap::new();
    for row in open(&state, "projects", raw).await? {
        let (code, name) = (str_field(&row, "code"), str_field(&row, "name"));
        visible.insert(uuid_field(&row, "id")?, (code.to_owned(), name.to_owned()));
        let hit = SearchHit::new("project", &row, code.to_owned(), &[name])?;
        projects.offer(hit, &[name], row["archived"].as_bool().unwrap_or(false));
    }
    let project_ids: Vec<Uuid> = visible.keys().copied().collect();
    let project_of = |row: &Value| -> ApiResult<(Uuid, &str, &str)> {
        let id = uuid_field(row, "project_id")?;
        let (code, name) = visible.get(&id).ok_or_else(|| ApiError::internal("hidden project"))?;
        Ok((id, code, name))
    };

    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,name,vmid,ips,elastic_ip,primary_ip,project,project_id,project_name,owner,owner_id,bo,bo_id,status,services
            FROM server_rows WHERE $1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)
        ) r",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut servers = Group::new(&words);
    for row in open(&state, "servers", raw).await? {
        let get = |key| str_field(&row, key);
        let detail = [get("primary_ip"), get("project"), get("owner"), get("services")];
        let hit = SearchHit::new("server", &row, get("name").to_owned(), &detail)?
            .tagged(&[get("status")]);
        let more = [
            get("vmid"),
            get("ips"),
            get("elastic_ip"),
            get("project"),
            get("project_name"),
            get("owner"),
            get("bo"),
            get("services"),
        ];
        servers.offer(hit, &more, get("status") == "retired");
    }

    // Domains and firewall records without a project are shared with everyone, as in their lists.
    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,kind,name,port,path,project_id,project,project_name,server_id,server,target,provider
            FROM domain_rows
            WHERE $1 OR project_id IS NULL OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)
        ) r",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut domains = Group::new(&words);
    for row in open(&state, "domains", raw).await? {
        let get = |key| str_field(&row, key);
        let port = row["port"].as_i64().map(|port| format!(":{port}")).unwrap_or_default();
        let name = format!("{}{port}{}", get("name"), get("path"));
        let more =
            [get("project"), get("target"), get("server"), get("provider"), get("project_name")];
        let hit = SearchHit::new("domain", &row, name, &more[..4])?
            .tagged(&[get("kind")])
            .within(project_field(&row)?);
        domains.offer(hit, &more, false);
    }

    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,project_id,project,project_name,direction,action,source,destination,port,protocol,
                   nat_public,nat_private,status,ticket,requester
            FROM firewall_rows
            WHERE $1 OR project_id IS NULL OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)
        ) r",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut firewall = Group::new(&words);
    for row in open(&state, "firewall_rules", raw).await? {
        let get = |key| str_field(&row, key);
        // The firewall page is searched with these words, so keep to what it matches.
        let route = format!("{} → {}", get("source"), get("destination"));
        let name = join_non_empty(&[&route, get("port")]);
        let rule = format!("{} {}", get("direction"), get("action").to_uppercase());
        let nat = match (get("nat_public"), get("nat_private")) {
            ("", "") => String::new(),
            (public, private) => format!("NAT {public} → {private}"),
        };
        let protocol = get("protocol").to_uppercase();
        let detail = [get("project"), &protocol, &rule, &nat, get("ticket")];
        let hit = SearchHit::new("firewall", &row, name, &detail)?
            .tagged(&[get("status")])
            .within(project_field(&row)?);
        let more = [
            get("project"),
            get("project_name"),
            get("nat_public"),
            get("nat_private"),
            get("ticket"),
            get("requester"),
        ];
        firewall.offer(hit, &more, get("status") == "closed");
    }

    // People handling or following a vulnerability see it without being in the project.
    let mut db = state.db.acquire().await?;
    let contacts = user_contact_ids(&mut db, &state.cipher, &user).await?;
    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,seq,project_id,project,project_name,title,severity,status,cve,affected_target,assessment,
                   assignee_user_id,assignee_user_name,assignee_contact_id,assignee_contact_name
            FROM vulnerability_rows v
            WHERE $3 OR v.assignee_user_id=$1 OR v.assignee_contact_id=ANY($2)
               OR v.project_id IN (SELECT project_id FROM project_members WHERE user_id=$1)
               OR EXISTS (SELECT 1 FROM vulnerability_watchers w WHERE w.vulnerability_id=v.id
                          AND (w.user_id=$1 OR w.contact_id=ANY($2)))
        ) r",
    )
    .bind(user.id)
    .bind(&contacts)
    .bind(user.can_view_all_vulnerabilities())
    .fetch_all(&mut *db)
    .await?;
    drop(db);
    let mut vulnerabilities = Group::new(&words);
    for row in open(&state, "vulnerabilities", raw).await? {
        let get = |key| str_field(&row, key);
        let code = format!("{}-V-{:03}", get("project"), row["seq"].as_i64().unwrap_or_default());
        let detail = [&code, get("affected_target"), get("cve")];
        let hit = SearchHit::new("vulnerability", &row, get("title").to_owned(), &detail)?
            .tagged(&[get("severity"), get("status")])
            .within(project_field(&row)?);
        let more = [
            &code,
            get("affected_target"),
            get("cve"),
            get("assessment"),
            get("project_name"),
            get("assignee_user_name"),
            get("assignee_contact_name"),
        ];
        let closed = matches!(get("status"), "verified" | "accepted_risk" | "false_positive");
        vulnerabilities.offer(hit, &more, closed);
    }

    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,project_id,name,provider,region,vpc_id,cidr FROM project_vpcs WHERE project_id = ANY($1)
        ) r",
    )
    .bind(&project_ids)
    .fetch_all(&state.db)
    .await?;
    let mut vpcs = Group::new(&words);
    for row in open(&state, "project_vpcs", raw).await? {
        let get = |key| str_field(&row, key);
        let (project_id, code, project_name) = project_of(&row)?;
        let more = [code, get("cidr"), get("provider"), get("region"), get("vpc_id"), project_name];
        let hit = SearchHit::new("vpc", &row, get("name").to_owned(), &more[..5])?
            .within(Some(project_id));
        vpcs.offer(hit, &more, false);
    }

    let raw = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,project_id,name,sg_id,vpc_name FROM project_security_groups WHERE project_id = ANY($1)
        ) r",
    )
    .bind(&project_ids)
    .fetch_all(&state.db)
    .await?;
    let mut security_groups = Group::new(&words);
    for row in open(&state, "project_security_groups", raw).await? {
        let get = |key| str_field(&row, key);
        let (project_id, code, project_name) = project_of(&row)?;
        let more = [code, get("sg_id"), get("vpc_name"), project_name];
        let hit = SearchHit::new("security_group", &row, get("name").to_owned(), &more[..3])?
            .within(Some(project_id));
        security_groups.offer(hit, &more, false);
    }

    let mut assets = Group::new(&words);
    if user.can(Permission::AssetsView) {
        let raw = sqlx::query_scalar(
            "SELECT to_jsonb(r) FROM (SELECT id,tag,serial,model,type,type_id,holder,holder_id,status FROM asset_rows) r",
        )
        .fetch_all(&state.db)
        .await?;
        for row in open(&state, "assets", raw).await? {
            let get = |key| str_field(&row, key);
            let detail = [get("type"), get("model"), get("holder")];
            let hit = SearchHit::new("asset", &row, get("tag").to_owned(), &detail)?
                .tagged(&[get("status")]);
            assets.offer(hit, &[get("serial"), get("model"), get("holder")], false);
        }
    }

    // Restricted docs need the owner, a BO or an administrator.
    let mut raw: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,project_id,title,category,tags,content,restricted,pinned
            FROM project_docs WHERE project_id = ANY($1)
        ) r",
    )
    .bind(&project_ids)
    .fetch_all(&state.db)
    .await?;
    raw.retain(|row| {
        row["restricted"] == false
            || uuid_field(row, "project_id").is_ok_and(|id| user.can_view_project_secrets(id))
    });
    let mut docs = Group::new(&words);
    for row in open(&state, "project_docs", raw).await? {
        let get = |key| str_field(&row, key);
        let (project_id, code, project_name) = project_of(&row)?;
        let tags = row["tags"]
            .as_array()
            .map(|items| items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        let hit = SearchHit::new("doc", &row, get("title").to_owned(), &[code, get("category")])?
            .within(Some(project_id));
        let more = [get("category"), &tags, get("content"), code, project_name];
        docs.offer(hit, &more, row["pinned"] == false);
    }

    let mut hits = Vec::new();
    hits.extend(servers.best(12));
    hits.extend(projects.best(5));
    hits.extend(domains.best(8));
    hits.extend(vulnerabilities.best(8));
    hits.extend(vpcs.best(5));
    hits.extend(security_groups.best(5));
    hits.extend(firewall.best(8));
    hits.extend(assets.best(8));
    hits.extend(docs.best(8));
    Ok(Json(hits))
}
