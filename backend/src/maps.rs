//! Project maps. A server on a map is only a reference, so its details are always current.

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, types::Json as Jsonb};
use std::collections::HashSet;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    projects,
    servers::ServerStatus,
};

const MAX_NODES: usize = 1000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/projects/{id}/maps", get(list).post(create))
        .route("/maps/{id}", get(read).put(save))
        .route("/maps/{id}/versions", get(versions))
        .route("/maps/{id}/archive", post(archive))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum NodeKind {
    Server,
    Internet,
    Firewall,
    LoadBalancer,
    Vpn,
    /// A frame around other blocks.
    Zone,
    Note,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapNode {
    id: String,
    kind: NodeKind,
    /// Set for server blocks only.
    server_id: Option<Uuid>,
    label: String,
    note: String,
    x: f64,
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapEdge {
    id: String,
    source: String,
    target: String,
    label: String,
    both_ways: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapData {
    nodes: Vec<MapNode>,
    edges: Vec<MapEdge>,
}

impl MapData {
    fn clean(&mut self) -> ApiResult<()> {
        let bad = |message: &str| Err(ApiError::invalid("data", message));
        if self.nodes.len() > MAX_NODES || self.edges.len() > 4 * MAX_NODES {
            return bad("Sơ đồ quá lớn. Hãy tách thành nhiều sơ đồ.");
        }
        let mut ids = HashSet::new();
        for node in &mut self.nodes {
            node.id = text("data", &node.id, 1, 100)?;
            node.label = text("data", &node.label, 0, 200)?;
            node.note = text("data", &node.note, 0, 5000)?;
            if node.kind == NodeKind::Server {
                // The name comes from the server itself, so it can never be outdated here
                // or shown to someone who may not see the server.
                node.label.clear();
            } else {
                node.server_id = None;
            }
            if (node.kind == NodeKind::Server) != node.server_id.is_some() {
                return bad("Có khối server chưa chọn server.");
            }
            if !ids.insert(node.id.clone()) {
                return bad("Sơ đồ có khối bị trùng.");
            }
        }
        let mut edge_ids = HashSet::new();
        for edge in &mut self.edges {
            edge.id = text("data", &edge.id, 1, 300)?;
            edge.label = text("data", &edge.label, 0, 200)?;
            let connected = ids.contains(&edge.source) && ids.contains(&edge.target);
            if !connected || !edge_ids.insert(edge.id.clone()) {
                return bad("Sơ đồ có đường nối không hợp lệ.");
            }
        }
        Ok(())
    }

    fn server_ids(&self) -> Vec<Uuid> {
        self.nodes.iter().filter_map(|node| node.server_id).collect()
    }
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapSummary {
    id: Uuid,
    project_id: Uuid,
    name: String,
    version: i32,
    updated_at: DateTime<Utc>,
}

/// Current details of a server on the map. Only the id when the user may not see it.
#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapServer {
    id: Uuid,
    name: Option<String>,
    primary_ip: Option<String>,
    role: Option<String>,
    status: Option<ServerStatus>,
    project: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapView {
    map: MapSummary,
    data: MapData,
    servers: Vec<MapServer>,
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Path(project): Path<Uuid>,
) -> ApiResult<Json<Vec<MapSummary>>> {
    projects::visible(&state, &user, project).await?;
    let maps = sqlx::query_as(
        "SELECT * FROM maps WHERE project_id = $1 AND NOT archived ORDER BY lower(name)",
    )
    .bind(project)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(maps))
}

/// Loads a map of a project the user may see.
async fn load(state: &AppState, user: &User, id: Uuid) -> ApiResult<MapSummary> {
    let map: MapSummary = sqlx::query_as("SELECT * FROM maps WHERE id = $1 AND NOT archived")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    projects::visible(state, user, map.project_id).await?;
    Ok(map)
}

async fn view(state: &AppState, user: &User, map: MapSummary, version: i32) -> ApiResult<MapView> {
    let Jsonb(data): Jsonb<MapData> =
        sqlx::query_scalar("SELECT data FROM map_versions WHERE map_id = $1 AND version = $2")
            .bind(map.id)
            .bind(version)
            .fetch_one(&state.db)
            .await?;
    let servers = sqlx::query_as(
        "SELECT wanted.id, s.name, s.primary_ip, s.role, s.status, s.project
         FROM (SELECT DISTINCT unnest($3::uuid[]) AS id) wanted
         LEFT JOIN server_rows s ON s.id = wanted.id
            AND ($1 OR s.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(data.server_ids())
    .fetch_all(&state.db)
    .await?;
    Ok(MapView { map, data, servers })
}

#[derive(Deserialize)]
struct Which {
    /// An older version. The newest when missing.
    version: Option<i32>,
}

async fn read(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(which): Query<Which>,
) -> ApiResult<Json<MapView>> {
    let map = load(&state, &user, id).await?;
    let version = which.version.unwrap_or(map.version);
    Ok(Json(view(&state, &user, map, version).await?))
}

async fn store(
    db: &mut PgConnection,
    user: &User,
    map: Uuid,
    version: i32,
    data: &MapData,
) -> ApiResult<()> {
    let known: i64 = sqlx::query_scalar("SELECT count(*) FROM servers WHERE id = ANY($1)")
        .bind(data.server_ids())
        .fetch_one(&mut *db)
        .await?;
    if known as usize != data.server_ids().iter().collect::<HashSet<_>>().len() {
        return Err(ApiError::invalid("data", "Sơ đồ có server không tồn tại."));
    }
    sqlx::query(
        "INSERT INTO map_versions (map_id, version, data, saved_by) VALUES ($1, $2, $3, $4)",
    )
    .bind(map)
    .bind(version)
    .bind(Jsonb(data))
    .bind(&user.email)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewMap {
    name: String,
}

/// Adds a finished map in one step.
pub async fn add(
    db: &mut PgConnection,
    user: &User,
    project: Uuid,
    name: &str,
    mut data: MapData,
) -> ApiResult<()> {
    data.clean()?;
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO maps (id, project_id, name) VALUES ($1, $2, $3)")
        .bind(id)
        .bind(project)
        .bind(name)
        .execute(&mut *db)
        .await?;
    store(db, user, id, 1, &data).await
}

const DUPLICATE: (&str, &str) = ("name", "Dự án đã có sơ đồ cùng tên.");

async fn create(
    user: User,
    State(state): State<AppState>,
    Path(project): Path<Uuid>,
    Body(input): Body<NewMap>,
) -> ApiResult<(StatusCode, Json<MapSummary>)> {
    projects::visible(&state, &user, project).await?;
    user.require(Permission::MapsEdit)?;
    let name = text("name", &input.name, 1, 200)?;
    let mut tx = state.db.begin().await?;
    let map: MapSummary =
        sqlx::query_as("INSERT INTO maps (id, project_id, name) VALUES ($1, $2, $3) RETURNING *")
            .bind(Uuid::now_v7())
            .bind(project)
            .bind(name)
            .fetch_one(&mut *tx)
            .await
            .map_err(on_duplicate(DUPLICATE.0, DUPLICATE.1))?;
    store(&mut tx, &user, map.id, 1, &MapData::default()).await?;
    audit::record(&mut tx, Some(&user), "create", "map", map.id, json!(map)).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(map)))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapUpdate {
    name: String,
    /// The version the user started from.
    version: i32,
    data: MapData,
}

/// Saves a new version. Restoring an old one is saving its data again.
async fn save(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<MapUpdate>,
) -> ApiResult<Json<MapView>> {
    load(&state, &user, id).await?;
    user.require(Permission::MapsEdit)?;
    let name = text("name", &input.name, 1, 200)?;
    input.data.clean()?;
    let mut tx = state.db.begin().await?;
    let map: Option<MapSummary> = sqlx::query_as(
        "UPDATE maps SET name = $3, version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $2 AND NOT archived RETURNING *",
    )
    .bind(id)
    .bind(input.version)
    .bind(name)
    .fetch_optional(&mut *tx)
    .await
    .map_err(on_duplicate(DUPLICATE.0, DUPLICATE.1))?;
    let map = map.ok_or(ApiError::Stale)?;
    store(&mut tx, &user, id, map.version, &input.data).await?;
    // The full drawing is kept in map_versions, so the log only points to it.
    let detail = json!({ "name": map.name, "version": map.version });
    audit::record(&mut tx, Some(&user), "update", "map", id, detail).await?;
    tx.commit().await?;
    let version = map.version;
    Ok(Json(view(&state, &user, map, version).await?))
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MapVersion {
    version: i32,
    saved_by: String,
    saved_at: DateTime<Utc>,
}

async fn versions(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<MapVersion>>> {
    load(&state, &user, id).await?;
    let versions = sqlx::query_as(
        "SELECT version, saved_by, saved_at FROM map_versions WHERE map_id = $1
         ORDER BY version DESC LIMIT 200",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(versions))
}

async fn archive(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let map = load(&state, &user, id).await?;
    user.require(Permission::MapsEdit)?;
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE maps SET archived = true WHERE id = $1").bind(id).execute(&mut *tx).await?;
    audit::record(&mut tx, Some(&user), "archive", "map", id, json!({ "name": map.name })).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
