//! Search the fields visible to this user. Only fetch columns used by search.

use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    auth::{Permission, User},
    error::{ApiResult, text},
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/search", get(search))
}

#[derive(Deserialize)]
struct Search {
    q: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SearchHit {
    /// `server`, `project`, `asset` or `doc`.
    entity: String,
    id: Uuid,
    name: String,
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    project_id: Option<Uuid>,
}

fn str_field(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_owned()
}

fn join_non_empty(parts: &[&str]) -> String {
    parts.iter().copied().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

async fn search(
    user: User,
    State(state): State<AppState>,
    Query(Search { q }): Query<Search>,
) -> ApiResult<Json<Vec<SearchHit>>> {
    let q = text("q", &q, 0, 100)?;
    if q.is_empty() {
        return Ok(Json(Vec::new()));
    }
    let needle = q.to_lowercase();
    let mut hits = Vec::new();

    // 1. Servers (authorized projects only)
    let raw_servers: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT id,name,vmid,ips,elastic_ip,primary_ip,project,project_id,project_name,owner,owner_id,bo,bo_id,status,services
            FROM server_rows WHERE $1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)
        ) r",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut server_matches = Vec::new();
    for raw in raw_servers {
        let row = state.cipher.open_record("servers", raw)?;
        let id =
            serde_json::from_value(row["id"].clone()).map_err(crate::error::ApiError::internal)?;
        let name = str_field(&row, "name");
        let vmid = str_field(&row, "vmid");
        let ips = str_field(&row, "ips");
        let elastic_ip = str_field(&row, "elastic_ip");
        let primary_ip = str_field(&row, "primary_ip");
        let project = str_field(&row, "project");
        let project_name = str_field(&row, "project_name");
        let owner = str_field(&row, "owner");
        let bo = str_field(&row, "bo");
        let status = str_field(&row, "status");
        let services = str_field(&row, "services");
        let hay = format!(
            "{name} {vmid} {ips} {elastic_ip} {project} {project_name} {owner} {bo} {services}"
        )
        .to_lowercase();
        if hay.contains(&needle) {
            let prefix = name.to_lowercase().starts_with(&needle);
            let retired = status == "retired";
            server_matches.push((
                !prefix,
                retired,
                name.to_lowercase(),
                SearchHit {
                    entity: "server".into(),
                    id,
                    name,
                    detail: join_non_empty(&[&primary_ip, &project, &owner, &services]),
                    project_id: None,
                },
            ));
        }
    }
    server_matches.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    hits.extend(server_matches.into_iter().take(12).map(|x| x.3));

    // 2. Projects (authorized projects only)
    let raw_projects: Vec<Value> = sqlx::query_scalar(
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
    let mut project_matches = Vec::new();
    for raw in raw_projects {
        let row = state.cipher.open_record("projects", raw)?;
        let id =
            serde_json::from_value(row["id"].clone()).map_err(crate::error::ApiError::internal)?;
        let code = str_field(&row, "code");
        let name = str_field(&row, "name");
        let archived = row["archived"].as_bool().unwrap_or(false);
        let hay = format!("{code} {name}").to_lowercase();
        if hay.contains(&needle) {
            project_matches.push((
                archived,
                code.to_lowercase(),
                SearchHit {
                    entity: "project".into(),
                    id,
                    name: code,
                    detail: name,
                    project_id: None,
                },
            ));
        }
    }
    project_matches.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    hits.extend(project_matches.into_iter().take(5).map(|x| x.2));

    // 3. Assets (requires AssetsView permission)
    if user.can(Permission::AssetsView) {
        let raw_assets: Vec<Value> = sqlx::query_scalar("SELECT to_jsonb(r) FROM (SELECT id,tag,serial,model,type,type_id,holder,holder_id FROM asset_rows) r")
            .fetch_all(&state.db)
            .await?;
        let mut asset_matches = Vec::new();
        for raw in raw_assets {
            let row = state.cipher.open_record("assets", raw)?;
            let id = serde_json::from_value(row["id"].clone())
                .map_err(crate::error::ApiError::internal)?;
            let tag = str_field(&row, "tag");
            let serial = str_field(&row, "serial");
            let model = str_field(&row, "model");
            let kind = str_field(&row, "type");
            let holder = str_field(&row, "holder");
            let hay = format!("{tag} {serial} {model} {holder}").to_lowercase();
            if hay.contains(&needle) {
                asset_matches.push((
                    tag.to_lowercase(),
                    SearchHit {
                        entity: "asset".into(),
                        id,
                        name: tag,
                        detail: join_non_empty(&[&kind, &model, &holder]),
                        project_id: None,
                    },
                ));
            }
        }
        asset_matches.sort_by(|a, b| a.0.cmp(&b.0));
        hits.extend(asset_matches.into_iter().take(8).map(|x| x.1));
    }

    // 4. Operational docs (authorized projects only; restricted docs require Admin/Owner/BO)
    let raw_docs: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM (
            SELECT d.id, d.project_id, d.title, d.category, d.tags, d.content, d.restricted, d.pinned,
                   p.code AS project_code, p.name AS project_name
            FROM project_docs d
            JOIN projects p ON p.id = d.project_id
            WHERE p.deleted_at IS NULL
              AND ($1 OR d.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
        ) r",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut doc_matches = Vec::new();
    for raw in raw_docs {
        let project_id: Uuid = serde_json::from_value(raw["project_id"].clone())
            .map_err(crate::error::ApiError::internal)?;
        let restricted = raw["restricted"].as_bool().unwrap_or(false);
        if restricted && !user.can_view_project_secrets(project_id) {
            continue;
        }
        let opened = state.cipher.open_record("project_docs", raw)?;
        let id: Uuid = serde_json::from_value(opened["id"].clone())
            .map_err(crate::error::ApiError::internal)?;
        let title = str_field(&opened, "title");
        let category = str_field(&opened, "category");
        let content = str_field(&opened, "content");
        let tags = opened["tags"]
            .as_array()
            .map(|items| items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        let project_code = state.cipher.decrypt_text(
            &format!("projects.code:{project_id}"),
            str_field(&opened, "project_code").as_str(),
        )?;
        let project_name = state.cipher.decrypt_text(
            &format!("projects.name:{project_id}"),
            str_field(&opened, "project_name").as_str(),
        )?;
        let hay = format!("{title} {category} {tags} {content} {project_code} {project_name}")
            .to_lowercase();
        if hay.contains(&needle) {
            let title_match = title.to_lowercase().contains(&needle);
            let pinned = opened["pinned"].as_bool().unwrap_or(false);
            doc_matches.push((
                !title_match,
                !pinned,
                title.to_lowercase(),
                SearchHit {
                    entity: "doc".into(),
                    id,
                    name: title,
                    detail: join_non_empty(&[&project_code, &category]),
                    project_id: Some(project_id),
                },
            ));
        }
    }
    doc_matches.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    hits.extend(doc_matches.into_iter().take(8).map(|x| x.3));

    Ok(Json(hits))
}
