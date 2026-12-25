//! Finds servers, projects, assets and contacts by any part of their name or address.

use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use serde::{Deserialize, Serialize};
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

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SearchHit {
    /// `server`, `project` or `asset`.
    entity: String,
    id: Uuid,
    name: String,
    detail: String,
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
    // '%' and '_' are ordinary characters to the person typing.
    let escaped = q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    let hits = sqlx::query_as(
        "SELECT * FROM (
            (SELECT 'server' AS entity, id, name,
                    concat_ws(' · ', primary_ip, project, owner) AS detail
             FROM server_rows
             WHERE ($1 OR project_id IN
                    (SELECT project_id FROM project_members WHERE user_id = $2))
               AND concat_ws(' ', name, vmid, ips, project, project_name, owner, bo) ILIKE $4
             ORDER BY name ILIKE $5 DESC, status = 'retired', lower(name) LIMIT 12)
            UNION ALL
            (SELECT 'project', id, code, name FROM projects
             WHERE ($1 OR id IN (SELECT project_id FROM project_members WHERE user_id = $2))
               AND concat_ws(' ', code, name) ILIKE $4
             ORDER BY archived, lower(code) LIMIT 5)
            UNION ALL
            (SELECT 'asset', id, tag, concat_ws(' · ', type, model, holder) FROM asset_rows
             WHERE $3 AND concat_ws(' ', tag, serial, model, holder) ILIKE $4
             ORDER BY lower(tag) LIMIT 8)
         ) hits",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(user.can(Permission::AssetsView))
    .bind(format!("%{escaped}%"))
    .bind(format!("{escaped}%"))
    .fetch_all(&state.db)
    .await?;
    Ok(Json(hits))
}
