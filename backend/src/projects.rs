use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    users::Person,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/projects", get(list).post(create))
        .route("/projects/{id}", get(read).patch(update))
        .route("/projects/{id}/members", get(members).put(set_members))
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Project {
    id: Uuid,
    code: String,
    name: String,
    description: String,
    archived: bool,
    /// Suggested owner and back office contact for new servers.
    owner_id: Option<Uuid>,
    bo_id: Option<Uuid>,
    version: i32,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectRow {
    #[serde(flatten)]
    #[sqlx(flatten)]
    project: Project,
    owner: Option<String>,
    bo: Option<String>,
    #[ts(type = "number")]
    servers: i64,
    #[ts(type = "number")]
    maps: i64,
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<ProjectRow>>> {
    let projects = sqlx::query_as(
        "SELECT p.*, o.name AS owner, b.name AS bo,
                (SELECT count(*) FROM servers s
                 WHERE s.project_id = p.id AND s.status <> 'retired') AS servers,
                (SELECT count(*) FROM maps WHERE project_id = p.id AND NOT archived) AS maps
         FROM projects p LEFT JOIN contacts o ON o.id = p.owner_id
         LEFT JOIN contacts b ON b.id = p.bo_id
         WHERE $1 OR EXISTS (SELECT 1 FROM project_members m
                             WHERE m.project_id = p.id AND m.user_id = $2)
         ORDER BY p.archived, lower(p.code)",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(projects))
}

/// Loads a project the user may see. Hidden projects look exactly like missing ones.
pub async fn visible(state: &AppState, user: &User, id: Uuid) -> ApiResult<Project> {
    Ok(sqlx::query_as(
        "SELECT p.* FROM projects p
         WHERE p.id = $3 AND ($1 OR EXISTS (SELECT 1 FROM project_members m
                                            WHERE m.project_id = p.id AND m.user_id = $2))",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(id)
    .fetch_one(&state.db)
    .await?)
}

async fn read(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Project>> {
    Ok(Json(visible(&state, &user, id).await?))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewProject {
    code: String,
    name: String,
    description: String,
    #[serde(default)]
    owner_id: Option<Uuid>,
    #[serde(default)]
    bo_id: Option<Uuid>,
}

impl NewProject {
    fn clean(self) -> ApiResult<Self> {
        Ok(Self {
            code: text("code", &self.code, 1, 40)?,
            name: text("name", &self.name, 1, 200)?,
            description: text("description", &self.description, 0, 5000)?,
            ..self
        })
    }
}

const DUPLICATE_CODE: &str = "Mã dự án này đã tồn tại.";

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<NewProject>,
) -> ApiResult<(StatusCode, Json<Project>)> {
    user.require(Permission::ProjectsEdit)?;
    let input = input.clean()?;
    let mut tx = state.db.begin().await?;
    let project: Project = sqlx::query_as(
        "INSERT INTO projects (id, code, name, description, owner_id, bo_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
    )
    .bind(Uuid::now_v7())
    .bind(input.code)
    .bind(input.name)
    .bind(input.description)
    .bind(input.owner_id)
    .bind(input.bo_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate("code", DUPLICATE_CODE))?;
    audit::record(&mut tx, Some(&user), "create", "project", project.id, json!(project)).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(project)))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectUpdate {
    code: String,
    name: String,
    description: String,
    #[serde(default)]
    owner_id: Option<Uuid>,
    #[serde(default)]
    bo_id: Option<Uuid>,
    archived: bool,
    version: i32,
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<ProjectUpdate>,
) -> ApiResult<Json<Project>> {
    user.require(Permission::ProjectsEdit)?;
    let ProjectUpdate { code, name, description, owner_id, bo_id, archived, version } = input;
    let clean = NewProject { code, name, description, owner_id, bo_id }.clean()?;
    let mut tx = state.db.begin().await?;
    let before: Project = sqlx::query_as("SELECT * FROM projects WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if before.version != version {
        return Err(ApiError::Stale);
    }
    let after: Project = sqlx::query_as(
        "UPDATE projects SET code = $2, name = $3, description = $4, archived = $5,
                owner_id = $6, bo_id = $7,
                version = version + 1, updated_at = now()
         WHERE id = $1 RETURNING *",
    )
    .bind(id)
    .bind(clean.code)
    .bind(clean.name)
    .bind(clean.description)
    .bind(archived)
    .bind(clean.owner_id)
    .bind(clean.bo_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate("code", DUPLICATE_CODE))?;
    let detail = json!({ "before": before, "after": after });
    audit::record(&mut tx, Some(&user), "update", "project", id, detail).await?;
    tx.commit().await?;
    Ok(Json(after))
}

async fn members(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<Person>>> {
    visible(&state, &user, id).await?;
    let people = sqlx::query_as(
        "SELECT u.id, u.name, u.email FROM project_members m JOIN users u ON u.id = m.user_id
         WHERE m.project_id = $1 ORDER BY u.name, u.email",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(people))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MemberList {
    pub user_ids: Vec<Uuid>,
}

async fn set_members(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<MemberList>,
) -> ApiResult<StatusCode> {
    user.require(Permission::ProjectsEdit)?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT 1 FROM projects WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let removed: Vec<Uuid> = sqlx::query_scalar(
        "DELETE FROM project_members WHERE project_id = $1 AND user_id <> ALL($2)
         RETURNING user_id",
    )
    .bind(id)
    .bind(&input.user_ids)
    .fetch_all(&mut *tx)
    .await?;
    let added: Vec<Uuid> = sqlx::query_scalar(
        "INSERT INTO project_members (project_id, user_id)
         SELECT $1, u.id FROM users u WHERE u.id = ANY($2)
         ON CONFLICT DO NOTHING RETURNING user_id",
    )
    .bind(id)
    .bind(&input.user_ids)
    .fetch_all(&mut *tx)
    .await?;
    if !(added.is_empty() && removed.is_empty()) {
        let detail = json!({ "added": added, "removed": removed });
        audit::record(&mut tx, Some(&user), "set_members", "project", id, detail).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
