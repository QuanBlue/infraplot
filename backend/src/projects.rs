use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, patch, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use std::{collections::HashMap, time::Duration};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, ProjectRole, Role, User},
    crypto::Cipher,
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    users::{self, AccountWithPassword, NewAccount},
};

/// Number of days a deleted project stays in Trash before automatic permanent removal.
pub const TRASH_RETENTION_DAYS: i64 = 30;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/projects", get(list).post(create))
        .route("/projects/trash", get(list_trash))
        .route("/projects/categories/rename", patch(rename_category))
        .route("/projects/{id}", get(read).patch(update).delete(soft_delete))
        .route("/projects/{id}/restore", post(restore))
        .route("/projects/{id}/permanent", delete(permanent_delete))
        .route("/projects/{id}/category", patch(set_category))
        .route("/projects/{id}/members", get(members).put(set_members))
        .route("/projects/{id}/members/create-user", post(create_member_user))
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectLink {
    pub kind: String,
    pub label: String,
    pub url: String,
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Project {
    id: Uuid,
    code: String,
    name: String,
    category: String,
    summary: String,
    description: String,
    icon_name: Option<String>,
    icon_color: Option<String>,
    icon_data: Option<String>,
    #[ts(as = "Vec<ProjectLink>")]
    links: sqlx::types::Json<Vec<ProjectLink>>,
    archived: bool,
    /// Suggested owner, PM, infra BO, application BO, deployment dev, and project dev contacts.
    owner_id: Option<Uuid>,
    bo_id: Option<Uuid>,
    pm_id: Option<Uuid>,
    app_bo_id: Option<Uuid>,
    deploy_dev_id: Option<Uuid>,
    project_dev_id: Option<Uuid>,
    version: i32,
    updated_at: DateTime<Utc>,
}

impl Project {
    fn contact_ids(&self) -> [Option<Uuid>; 6] {
        [
            self.owner_id,
            self.bo_id,
            self.pm_id,
            self.app_bo_id,
            self.deploy_dev_id,
            self.project_dev_id,
        ]
    }
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectRow {
    #[serde(flatten)]
    #[sqlx(flatten)]
    project: Project,
    owner: Option<String>,
    bo: Option<String>,
    pm: Option<String>,
    app_bo: Option<String>,
    deploy_dev: Option<String>,
    project_dev: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    owner_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    bo_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    pm_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    app_bo_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    deploy_dev_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    project_dev_account: Option<String>,
    #[ts(type = "number")]
    servers: i64,
    #[ts(type = "number")]
    domains: i64,
    #[ts(type = "number")]
    maps: i64,
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct TrashedProjectRow {
    #[serde(flatten)]
    #[sqlx(flatten)]
    project: Project,
    owner: Option<String>,
    bo: Option<String>,
    pm: Option<String>,
    app_bo: Option<String>,
    deploy_dev: Option<String>,
    project_dev: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    owner_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    bo_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    pm_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    app_bo_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    deploy_dev_account: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    project_dev_account: Option<String>,
    #[ts(type = "number")]
    servers: i64,
    #[ts(type = "number")]
    domains: i64,
    #[ts(type = "number")]
    maps: i64,
    deleted_at: DateTime<Utc>,
    purge_at: DateTime<Utc>,
    deleted_by: Option<Uuid>,
    deleted_by_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    deleted_by_account: Option<String>,
    deleted_by_email: Option<String>,
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<ProjectRow>>> {
    let projects = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT p.*, o.name AS owner, b.name AS bo, pm.name AS pm, ab.name AS app_bo, dd.name AS deploy_dev, pd.name AS project_dev,
                (SELECT count(*) FROM servers s
                 WHERE s.project_id = p.id AND s.status <> 'retired') AS servers,
                (SELECT count(*) FROM domains d
                 WHERE d.project_id = p.id AND d.kind = 'domain') AS domains,
                (SELECT count(*) FROM maps WHERE project_id = p.id AND NOT archived) AS maps
         FROM projects p LEFT JOIN contacts o ON o.id = p.owner_id
         LEFT JOIN contacts b ON b.id = p.bo_id
         LEFT JOIN contacts pm ON pm.id = p.pm_id
         LEFT JOIN contacts ab ON ab.id = p.app_bo_id
         LEFT JOIN contacts dd ON dd.id = p.deploy_dev_id
         LEFT JOIN contacts pd ON pd.id = p.project_dev_id
         WHERE p.deleted_at IS NULL
           AND ($1 OR EXISTS (SELECT 1 FROM project_members m
                             WHERE m.project_id = p.id AND m.user_id = $2))) rec",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut projects: Vec<ProjectRow> = state.cipher.decode_all("projects", projects)?;
    let display_names = crate::directory::contact_display_names(&state.db, &state.cipher).await?;
    let accounts = crate::directory::contact_accounts(
        &mut *state.db.acquire().await?,
        &state.cipher,
        projects.iter().flat_map(|row| row.project.contact_ids()).flatten().collect(),
    )
    .await?;
    for row in &mut projects {
        row.owner_account = row.project.owner_id.and_then(|id| accounts.get(&id)).cloned();
        row.bo_account = row.project.bo_id.and_then(|id| accounts.get(&id)).cloned();
        row.pm_account = row.project.pm_id.and_then(|id| accounts.get(&id)).cloned();
        row.app_bo_account = row.project.app_bo_id.and_then(|id| accounts.get(&id)).cloned();
        row.deploy_dev_account =
            row.project.deploy_dev_id.and_then(|id| accounts.get(&id)).cloned();
        row.project_dev_account =
            row.project.project_dev_id.and_then(|id| accounts.get(&id)).cloned();
        if let Some(id) = row.project.owner_id
            && let Some(full) = display_names.get(&id)
        {
            row.owner = Some(full.clone());
        }
        if let Some(id) = row.project.pm_id
            && let Some(full) = display_names.get(&id)
        {
            row.pm = Some(full.clone());
        }
        if let Some(id) = row.project.bo_id
            && let Some(full) = display_names.get(&id)
        {
            row.bo = Some(full.clone());
        }
        if let Some(id) = row.project.app_bo_id
            && let Some(full) = display_names.get(&id)
        {
            row.app_bo = Some(full.clone());
        }
        if let Some(id) = row.project.deploy_dev_id
            && let Some(full) = display_names.get(&id)
        {
            row.deploy_dev = Some(full.clone());
        }
        if let Some(id) = row.project.project_dev_id
            && let Some(full) = display_names.get(&id)
        {
            row.project_dev = Some(full.clone());
        }
    }
    projects.sort_by_key(|r| {
        (r.project.archived, r.project.name.to_lowercase(), r.project.code.to_lowercase())
    });
    Ok(Json(projects))
}

pub(crate) async fn require_visible(
    db: &mut PgConnection,
    user: &User,
    project_id: Uuid,
) -> ApiResult<()> {
    let ok: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE id = $1 AND deleted_at IS NULL
            AND ($2 OR id IN (SELECT project_id FROM project_members WHERE user_id = $3)))",
    )
    .bind(project_id)
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_one(db)
    .await?;
    if !ok {
        return Err(ApiError::NotFound);
    }
    Ok(())
}

/// Loads a project the user may see. Hidden projects look exactly like missing ones.
pub async fn visible(state: &AppState, user: &User, id: Uuid) -> ApiResult<Project> {
    state.cipher.decode(
        "projects",
        sqlx::query_scalar(
            "SELECT to_jsonb(p) FROM projects p
         WHERE p.id = $3 AND p.deleted_at IS NULL
           AND ($1 OR EXISTS (SELECT 1 FROM project_members m
                              WHERE m.project_id = p.id AND m.user_id = $2))",
        )
        .bind(user.sees_all_projects())
        .bind(user.id)
        .bind(id)
        .fetch_one(&state.db)
        .await?,
    )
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
    #[serde(default)]
    category: String,
    #[serde(default)]
    summary: String,
    description: String,
    #[serde(default)]
    icon_name: Option<String>,
    #[serde(default)]
    icon_color: Option<String>,
    #[serde(default)]
    icon_data: Option<String>,
    #[serde(default)]
    links: Vec<ProjectLink>,
    #[serde(default)]
    owner_id: Option<Uuid>,
    #[serde(default)]
    bo_id: Option<Uuid>,
    #[serde(default)]
    pm_id: Option<Uuid>,
    #[serde(default)]
    app_bo_id: Option<Uuid>,
    #[serde(default)]
    deploy_dev_id: Option<Uuid>,
    #[serde(default)]
    project_dev_id: Option<Uuid>,
}

const MAX_ICON_DATA_LEN: usize = 2_800_000;

fn clean_icon_name(raw: Option<String>) -> ApiResult<Option<String>> {
    let Some(s) = raw else { return Ok(None) };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 40
        || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(ApiError::invalid("icon_name", "Tên icon không hợp lệ."));
    }
    Ok(Some(trimmed.to_string()))
}

fn clean_icon_color(raw: Option<String>) -> ApiResult<Option<String>> {
    let Some(s) = raw else { return Ok(None) };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let hex = trimmed.strip_prefix('#').unwrap_or("");
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::invalid("icon_color", "Mã màu phải có dạng #RRGGBB."));
    }
    Ok(Some(trimmed.to_lowercase()))
}

fn clean_icon_data(raw: Option<String>) -> ApiResult<Option<String>> {
    let Some(s) = raw else { return Ok(None) };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_ICON_DATA_LEN {
        return Err(ApiError::invalid("icon_data", "Ảnh icon tối đa 2 MB."));
    }
    let allowed = [
        "data:image/png;base64,",
        "data:image/jpeg;base64,",
        "data:image/webp;base64,",
        "data:image/gif;base64,",
    ];
    if !allowed.iter().any(|p| trimmed.starts_with(p)) {
        return Err(ApiError::invalid("icon_data", "Chỉ hỗ trợ ảnh PNG, JPEG, WebP hoặc GIF."));
    }
    Ok(Some(trimmed.to_string()))
}

fn clean_links(raw: Vec<ProjectLink>) -> ApiResult<Vec<ProjectLink>> {
    if raw.len() > 20 {
        return Err(ApiError::invalid("links", "Tối đa 20 liên kết cho mỗi dự án."));
    }
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let label = text("links", &item.label, 1, 80)?;
        let url = item.url;
        if url.len() > 500 || crate::security::http_url(&url).is_none() {
            return Err(ApiError::invalid("links", "URL phải bắt đầu bằng http:// hoặc https://."));
        }
        let kind = match item.kind.trim() {
            "git" | "docs" | "app" | "monitoring" | "other" => item.kind.trim().to_string(),
            _ => "other".to_string(),
        };
        out.push(ProjectLink { kind, label, url });
    }
    Ok(out)
}

impl NewProject {
    fn clean(self) -> ApiResult<Self> {
        Ok(Self {
            code: text("code", &self.code, 1, 40)?,
            name: text("name", &self.name, 1, 200)?,
            category: text("category", &self.category, 0, 80)?,
            summary: text("summary", &self.summary, 0, 200)?,
            description: text("description", &self.description, 0, 5000)?,
            icon_name: clean_icon_name(self.icon_name)?,
            icon_color: clean_icon_color(self.icon_color)?,
            icon_data: clean_icon_data(self.icon_data)?,
            links: clean_links(self.links)?,
            owner_id: self.owner_id,
            bo_id: self.bo_id,
            pm_id: self.pm_id,
            app_bo_id: self.app_bo_id,
            deploy_dev_id: self.deploy_dev_id,
            project_dev_id: self.project_dev_id,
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
    let id = Uuid::now_v7();
    let project = sqlx::query_scalar("INSERT INTO projects (id, code, name, category, summary, description, icon_name, icon_color, icon_data, links, owner_id, bo_id, pm_id, app_bo_id, deploy_dev_id, project_dev_id, code_bidx)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING to_jsonb(projects)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("projects.code:{id}"), &input.code)?)
    .bind(state.cipher.encrypt_text(&format!("projects.name:{id}"), &input.name)?)
    .bind(state.cipher.encrypt_text(&format!("projects.category:{id}"), &input.category)?)
    .bind(state.cipher.encrypt_text(&format!("projects.summary:{id}"), &input.summary)?)
    .bind(state.cipher.encrypt_text(&format!("projects.description:{id}"), &input.description)?)
    .bind(input.icon_name)
    .bind(input.icon_color)
    .bind(state.cipher.encrypt_opt(&format!("projects.icon_data:{id}"), input.icon_data.as_deref())?)
    .bind(state.cipher.encrypt_json(&format!("projects.links:{id}"), &json!(input.links))?)
    .bind(input.owner_id)
    .bind(input.bo_id)
    .bind(input.pm_id)
    .bind(input.app_bo_id)
    .bind(input.deploy_dev_id)
    .bind(input.project_dev_id)
    .bind(state.cipher.index("projects", "code", &input.code))
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate("code", DUPLICATE_CODE))?;
    let project: Project = state.cipher.decode("projects", project)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        "project",
        project.id,
        json!(project),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(project)))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectUpdate {
    code: String,
    name: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    summary: String,
    description: String,
    #[serde(default)]
    icon_name: Option<String>,
    #[serde(default)]
    icon_color: Option<String>,
    #[serde(default)]
    icon_data: Option<String>,
    #[serde(default)]
    links: Vec<ProjectLink>,
    #[serde(default)]
    owner_id: Option<Uuid>,
    #[serde(default)]
    bo_id: Option<Uuid>,
    #[serde(default)]
    pm_id: Option<Uuid>,
    #[serde(default)]
    app_bo_id: Option<Uuid>,
    #[serde(default)]
    deploy_dev_id: Option<Uuid>,
    #[serde(default)]
    project_dev_id: Option<Uuid>,
    archived: bool,
    version: i32,
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<ProjectUpdate>,
) -> ApiResult<Json<Project>> {
    if !user.can_manage_project(id) {
        return Err(ApiError::Forbidden);
    }
    let ProjectUpdate {
        code,
        name,
        category,
        summary,
        description,
        icon_name,
        icon_color,
        icon_data,
        links,
        owner_id,
        bo_id,
        pm_id,
        app_bo_id,
        deploy_dev_id,
        project_dev_id,
        archived,
        version,
    } = input;
    let clean = NewProject {
        code,
        name,
        category,
        summary,
        description,
        icon_name,
        icon_color,
        icon_data,
        links,
        owner_id,
        bo_id,
        pm_id,
        app_bo_id,
        deploy_dev_id,
        project_dev_id,
    }
    .clean()?;
    let mut tx = state.db.begin().await?;
    let before = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM projects rec WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let before: Project = state.cipher.decode("projects", before)?;
    if before.version != version {
        return Err(ApiError::Stale);
    }
    let after = sqlx::query_scalar("UPDATE projects SET code = $2, name = $3, category = $4, summary = $5, description = $6,
                icon_name = $7, icon_color = $8, icon_data = $9, links = $10,
                archived = $11, owner_id = $12, bo_id = $13, pm_id = $14, app_bo_id = $15, deploy_dev_id = $16, project_dev_id = $17, code_bidx=$18,
                version = version + 1, updated_at = now()
         WHERE id = $1 RETURNING to_jsonb(projects)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("projects.code:{id}"), &clean.code)?)
    .bind(state.cipher.encrypt_text(&format!("projects.name:{id}"), &clean.name)?)
    .bind(state.cipher.encrypt_text(&format!("projects.category:{id}"), &clean.category)?)
    .bind(state.cipher.encrypt_text(&format!("projects.summary:{id}"), &clean.summary)?)
    .bind(state.cipher.encrypt_text(&format!("projects.description:{id}"), &clean.description)?)
    .bind(clean.icon_name)
    .bind(clean.icon_color)
    .bind(state.cipher.encrypt_opt(&format!("projects.icon_data:{id}"), clean.icon_data.as_deref())?)
    .bind(state.cipher.encrypt_json(&format!("projects.links:{id}"), &json!(clean.links))?)
    .bind(archived)
    .bind(clean.owner_id)
    .bind(clean.bo_id)
    .bind(clean.pm_id)
    .bind(clean.app_bo_id)
    .bind(clean.deploy_dev_id)
    .bind(clean.project_dev_id)
    .bind(state.cipher.index("projects", "code", &clean.code))
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate("code", DUPLICATE_CODE))?;
    let after: Project = state.cipher.decode("projects", after)?;
    let detail = json!({ "before": before, "after": after });
    audit::record(&state.cipher, &mut tx, Some(&user), "update", "project", id, detail).await?;
    tx.commit().await?;
    Ok(Json(after))
}

#[derive(Deserialize)]
struct SetCategoryInput {
    category: String,
}

#[derive(Deserialize)]
struct RenameCategoryInput {
    from: String,
    to: String,
}

#[derive(Serialize)]
struct RenameCategoryResult {
    updated: usize,
}

async fn rename_category(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<RenameCategoryInput>,
) -> ApiResult<Json<RenameCategoryResult>> {
    user.require(Permission::ProjectsEdit)?;
    let from = text("from", &input.from, 1, 80)?;
    let to = text("to", &input.to, 0, 80)?;
    if from == to {
        return Ok(Json(RenameCategoryResult { updated: 0 }));
    }
    let mut tx = state.db.begin().await?;
    let rows: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id, category FROM projects WHERE deleted_at IS NULL FOR UPDATE")
            .fetch_all(&mut *tx)
            .await?;
    let mut updated = 0usize;
    for (id, enc_cat) in rows {
        let current = state.cipher.decrypt_text(&format!("projects.category:{id}"), &enc_cat)?;
        if current.trim() != from {
            continue;
        }
        sqlx::query(
            "UPDATE projects SET category = $2, version = version + 1, updated_at = now() WHERE id = $1",
        )
        .bind(id)
        .bind(state.cipher.encrypt_text(&format!("projects.category:{id}"), &to)?)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &state.cipher,
            &mut tx,
            Some(&user),
            "update",
            "project",
            id,
            json!({ "category_from": from, "category_to": to }),
        )
        .await?;
        updated += 1;
    }
    tx.commit().await?;
    Ok(Json(RenameCategoryResult { updated }))
}

async fn set_category(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<SetCategoryInput>,
) -> ApiResult<Json<Project>> {
    if !user.can_manage_project(id) {
        return Err(ApiError::Forbidden);
    }
    let category = text("category", &input.category, 0, 80)?;
    let mut tx = state.db.begin().await?;
    let before = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM projects rec WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let before: Project = state.cipher.decode("projects", before)?;
    let after = sqlx::query_scalar("UPDATE projects SET category = $2, version = version + 1, updated_at = now() WHERE id = $1 RETURNING to_jsonb(projects)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("projects.category:{id}"), &category)?)
    .fetch_one(&mut *tx)
    .await?;
    let after: Project = state.cipher.decode("projects", after)?;
    let detail = json!({ "before": before, "after": after });
    audit::record(&state.cipher, &mut tx, Some(&user), "update", "project", id, detail).await?;
    tx.commit().await?;
    Ok(Json(after))
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectMember {
    id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    username: Option<String>,
    name: String,
    email: String,
    role: ProjectRole,
}

async fn members(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectMember>>> {
    visible(&state, &user, id).await?;
    let people = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT u.id, u.username, u.name, u.email, m.role
         FROM project_members m JOIN users u ON u.id = m.user_id
         WHERE m.project_id = $1) rec",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let mut people: Vec<ProjectMember> = state.cipher.decode_all("users", people)?;
    people.sort_by_key(|r| (r.role, r.name.clone(), r.email.clone()));
    Ok(Json(people))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MemberList {
    pub user_ids: Vec<Uuid>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MemberEntry {
    pub user_id: Uuid,
    pub role: ProjectRole,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectMemberList {
    pub members: Vec<MemberEntry>,
}

async fn set_members(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<ProjectMemberList>,
) -> ApiResult<StatusCode> {
    if !user.can_manage_project(id) {
        return Err(ApiError::Forbidden);
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT 1 FROM projects WHERE id = $1 AND deleted_at IS NULL FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;

    let existing: Vec<(Uuid, ProjectRole)> = sqlx::query_as(
        "SELECT user_id, role FROM project_members WHERE project_id = $1 ORDER BY user_id FOR UPDATE",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let existing_map: HashMap<Uuid, ProjectRole> = existing.into_iter().collect();
    // The caller may have lost ownership while waiting for the project lock.
    let is_owner = existing_map.get(&user.id) == Some(&ProjectRole::Owner);
    if !user.can(Permission::ProjectsEdit) && !is_owner {
        return Err(ApiError::Forbidden);
    }

    let mut desired: HashMap<Uuid, ProjectRole> = HashMap::new();
    for entry in input.members {
        desired.insert(entry.user_id, entry.role);
    }

    for (&uid, &role) in &existing_map {
        if desired.get(&uid) != Some(&role) && !user.can_change_project_role(role, is_owner) {
            return Err(ApiError::Forbidden);
        }
    }
    for (&uid, &role) in &desired {
        if existing_map.get(&uid) != Some(&role) && !user.can_change_project_role(role, is_owner) {
            return Err(ApiError::Forbidden);
        }
    }

    let keep_ids: Vec<Uuid> = desired.keys().copied().collect();
    let removed: Vec<Uuid> = sqlx::query_scalar(
        "DELETE FROM project_members WHERE project_id = $1 AND user_id <> ALL($2)
         RETURNING user_id",
    )
    .bind(id)
    .bind(&keep_ids)
    .fetch_all(&mut *tx)
    .await?;

    let mut added = Vec::new();
    let mut updated = Vec::new();
    for (uid, role) in desired {
        match existing_map.get(&uid) {
            None => {
                let inserted: Option<Uuid> = sqlx::query_scalar(
                    "INSERT INTO project_members (project_id, user_id, role)
                     SELECT $1, u.id, $3 FROM users u WHERE u.id = $2
                     ON CONFLICT (project_id, user_id) DO NOTHING RETURNING user_id",
                )
                .bind(id)
                .bind(uid)
                .bind(role)
                .fetch_optional(&mut *tx)
                .await?;
                if let Some(inserted_id) = inserted {
                    added.push(json!({ "user_id": inserted_id, "role": role }));
                }
            }
            Some(&old_role) if old_role != role => {
                sqlx::query(
                    "UPDATE project_members SET role = $3 WHERE project_id = $1 AND user_id = $2",
                )
                .bind(id)
                .bind(uid)
                .bind(role)
                .execute(&mut *tx)
                .await?;
                updated.push(json!({ "user_id": uid, "from": old_role, "to": role }));
            }
            _ => {}
        }
    }

    if !(added.is_empty() && removed.is_empty() && updated.is_empty()) {
        let detail = json!({ "added": added, "removed": removed, "updated": updated });
        audit::record(&state.cipher, &mut tx, Some(&user), "set_members", "project", id, detail)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewProjectMemberUser {
    username: String,
    email: String,
    name: String,
}

async fn create_member_user(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<NewProjectMemberUser>,
) -> ApiResult<(StatusCode, Json<AccountWithPassword>)> {
    if !user.can_manage_project(id) {
        return Err(ApiError::Forbidden);
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT 1 FROM projects WHERE id = $1 AND deleted_at IS NULL FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let created = users::insert(
        &state.cipher,
        &mut tx,
        Some(&user),
        &NewAccount {
            username: input.username,
            email: input.email,
            name: input.name,
            role: Role::User,
        },
    )
    .await?;
    crate::mail::inbox::resolve_matching(
        &state.cipher,
        &mut tx,
        Some(&user),
        &created.account.username,
        &created.account.email,
        false,
    )
    .await?;
    sqlx::query(
        "INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'member')",
    )
    .bind(id)
    .bind(created.account.id)
    .execute(&mut *tx)
    .await?;
    let detail = json!({
        "added": [{ "user_id": created.account.id, "role": ProjectRole::Member }],
        "removed": [],
    });
    audit::record(&state.cipher, &mut tx, Some(&user), "set_members", "project", id, detail)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(crate::mail::credentials(&state, &user, created, false).await)))
}

async fn is_project_owner_tx(
    db: &mut PgConnection,
    project_id: Uuid,
    user_id: Uuid,
) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM project_members
         WHERE project_id = $1 AND user_id = $2 AND role = 'owner')",
    )
    .bind(project_id)
    .bind(user_id)
    .fetch_one(db)
    .await?)
}

/// Moves a project into the 30-day Trash instead of permanently deleting it.
async fn soft_delete(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let row = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM projects rec WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if !user.is_project_credential_admin() && !is_project_owner_tx(&mut tx, id, user.id).await? {
        return Err(ApiError::Forbidden);
    }
    let before: Project = state.cipher.decode("projects", row)?;
    sqlx::query(
        "UPDATE projects
         SET deleted_at = now(), deleted_by = $2, version = version + 1, updated_at = now()
         WHERE id = $1",
    )
    .bind(id)
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    let detail = json!({
        "code": before.code,
        "name": before.name,
        "retention_days": TRASH_RETENTION_DAYS,
    });
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "project", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_trash(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<TrashedProjectRow>>> {
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (
            SELECT p.*, o.name AS owner, b.name AS bo, pm.name AS pm, ab.name AS app_bo,
                   dd.name AS deploy_dev, pd.name AS project_dev,
                   (SELECT count(*) FROM servers s
                    WHERE s.project_id = p.id AND s.status <> 'retired') AS servers,
                   (SELECT count(*) FROM domains d
                    WHERE d.project_id = p.id AND d.kind = 'domain') AS domains,
                   (SELECT count(*) FROM maps WHERE project_id = p.id AND NOT archived) AS maps,
                   p.deleted_at,
                   p.deleted_at + make_interval(days => $3) AS purge_at,
                   p.deleted_by,
                   u.name AS deleted_by_name,
                   u.username AS deleted_by_account,
                   u.email AS deleted_by_email
            FROM projects p
            LEFT JOIN contacts o ON o.id = p.owner_id
            LEFT JOIN contacts b ON b.id = p.bo_id
            LEFT JOIN contacts pm ON pm.id = p.pm_id
            LEFT JOIN contacts ab ON ab.id = p.app_bo_id
            LEFT JOIN contacts dd ON dd.id = p.deploy_dev_id
            LEFT JOIN contacts pd ON pd.id = p.project_dev_id
            LEFT JOIN users u ON u.id = p.deleted_by
            WHERE p.deleted_at IS NOT NULL
              AND p.deleted_at > now() - make_interval(days => $3)
              AND ($1 OR EXISTS (
                  SELECT 1 FROM project_members m
                  WHERE m.project_id = p.id AND m.user_id = $2 AND m.role = 'owner'
              ))
         ) rec",
    )
    .bind(user.is_project_credential_admin())
    .bind(user.id)
    .bind(TRASH_RETENTION_DAYS as i32)
    .fetch_all(&state.db)
    .await?;

    let mut projects: Vec<TrashedProjectRow> = state.cipher.decode_all("projects", rows)?;
    let display_names = crate::directory::contact_display_names(&state.db, &state.cipher).await?;
    let accounts = crate::directory::contact_accounts(
        &mut *state.db.acquire().await?,
        &state.cipher,
        projects.iter().flat_map(|row| row.project.contact_ids()).flatten().collect(),
    )
    .await?;
    for row in &mut projects {
        row.owner_account = row.project.owner_id.and_then(|id| accounts.get(&id)).cloned();
        row.bo_account = row.project.bo_id.and_then(|id| accounts.get(&id)).cloned();
        row.pm_account = row.project.pm_id.and_then(|id| accounts.get(&id)).cloned();
        row.app_bo_account = row.project.app_bo_id.and_then(|id| accounts.get(&id)).cloned();
        row.deploy_dev_account =
            row.project.deploy_dev_id.and_then(|id| accounts.get(&id)).cloned();
        row.project_dev_account =
            row.project.project_dev_id.and_then(|id| accounts.get(&id)).cloned();
        if let Some(id) = row.project.owner_id
            && let Some(full) = display_names.get(&id)
        {
            row.owner = Some(full.clone());
        }
        if let Some(id) = row.project.pm_id
            && let Some(full) = display_names.get(&id)
        {
            row.pm = Some(full.clone());
        }
        if let Some(id) = row.project.bo_id
            && let Some(full) = display_names.get(&id)
        {
            row.bo = Some(full.clone());
        }
        if let Some(id) = row.project.app_bo_id
            && let Some(full) = display_names.get(&id)
        {
            row.app_bo = Some(full.clone());
        }
        if let Some(id) = row.project.deploy_dev_id
            && let Some(full) = display_names.get(&id)
        {
            row.deploy_dev = Some(full.clone());
        }
        if let Some(id) = row.project.project_dev_id
            && let Some(full) = display_names.get(&id)
        {
            row.project_dev = Some(full.clone());
        }
        if let (Some(uid), Some(raw_name)) = (row.deleted_by, row.deleted_by_name.as_deref()) {
            row.deleted_by_name =
                state.cipher.decrypt_opt(&format!("users.name:{uid}"), Some(raw_name))?;
        }
    }
    projects.sort_by(|a, b| {
        b.deleted_at
            .cmp(&a.deleted_at)
            .then_with(|| a.project.name.to_lowercase().cmp(&b.project.name.to_lowercase()))
    });
    Ok(Json(projects))
}

async fn restore(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Project>> {
    let mut tx = state.db.begin().await?;
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM projects
         WHERE id = $1 AND deleted_at IS NOT NULL
           AND deleted_at > now() - make_interval(days => $2)
         FOR UPDATE",
    )
    .bind(id)
    .bind(TRASH_RETENTION_DAYS as i32)
    .fetch_optional(&mut *tx)
    .await?;
    if found.is_none() {
        return Err(ApiError::NotFound);
    }
    if !user.is_project_credential_admin() && !is_project_owner_tx(&mut tx, id, user.id).await? {
        return Err(ApiError::Forbidden);
    }
    let after = sqlx::query_scalar(
        "UPDATE projects
         SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_at = now()
         WHERE id = $1 RETURNING to_jsonb(projects)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate(
        "code",
        "Không thể khôi phục vì đã có dự án khác đang sử dụng cùng mã dự án này.",
    ))?;
    let after: Project = state.cipher.decode("projects", after)?;
    let detail = json!({ "code": after.code, "name": after.name });
    audit::record(&state.cipher, &mut tx, Some(&user), "restore", "project", id, detail).await?;
    tx.commit().await?;
    Ok(Json(after))
}

async fn purge_project_tx(
    cipher: &Cipher,
    tx: &mut PgConnection,
    actor: audit::Actor<'_>,
    id: Uuid,
) -> ApiResult<bool> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT code, name FROM projects WHERE id = $1 AND deleted_at IS NOT NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((raw_code, raw_name)) = row else {
        return Ok(false);
    };
    let code = cipher.decrypt_text(&format!("projects.code:{id}"), &raw_code)?;
    let name = cipher.decrypt_text(&format!("projects.name:{id}"), &raw_name)?;

    // Release server IPs and remove non-cascading child records before deleting servers and maps.
    sqlx::query(
        "DELETE FROM ip_addresses WHERE server_id IN (SELECT id FROM servers WHERE project_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM attachments WHERE server_id IN (SELECT id FROM servers WHERE project_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM secrets WHERE server_id IN (SELECT id FROM servers WHERE project_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM servers WHERE project_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM maps WHERE project_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM domains WHERE project_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM firewall_rules WHERE project_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE prefixes SET project_id = NULL, vpc_id = NULL
         WHERE project_id = $1 OR vpc_id IN (SELECT id FROM project_vpcs WHERE project_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM projects WHERE id = $1").bind(id).execute(&mut *tx).await?;

    let detail = json!({ "code": code, "name": name });
    audit::record(cipher, tx, actor, "purge", "project", id, detail).await?;
    Ok(true)
}

async fn permanent_delete(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    if !user.is_project_credential_admin() {
        return Err(ApiError::Forbidden);
    }
    let mut tx = state.db.begin().await?;
    let purged = purge_project_tx(&state.cipher, &mut tx, Some(&user), id).await?;
    if !purged {
        return Err(ApiError::NotFound);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Permanently deletes all projects whose Trash retention window (30 days) has elapsed.
pub async fn purge_expired(db: &PgPool, cipher: &Cipher) -> ApiResult<usize> {
    let expired: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM projects
         WHERE deleted_at IS NOT NULL
           AND deleted_at <= now() - make_interval(days => $1)",
    )
    .bind(TRASH_RETENTION_DAYS as i32)
    .fetch_all(db)
    .await?;
    let mut count = 0usize;
    for id in expired {
        let mut tx = db.begin().await?;
        let still_expired: bool = sqlx::query_scalar(
            "SELECT EXISTS(
                SELECT 1 FROM projects
                WHERE id = $1 AND deleted_at IS NOT NULL
                  AND deleted_at <= now() - make_interval(days => $2)
            )",
        )
        .bind(id)
        .bind(TRASH_RETENTION_DAYS as i32)
        .fetch_one(&mut *tx)
        .await?;
        if still_expired && purge_project_tx(cipher, &mut tx, None, id).await? {
            tx.commit().await?;
            count += 1;
        }
    }
    Ok(count)
}

pub async fn cleanup_loop(db: PgPool, cipher: Cipher) {
    let mut timer = tokio::time::interval(Duration::from_secs(60 * 60));
    loop {
        timer.tick().await;
        match purge_expired(&db, &cipher).await {
            Ok(0) => {}
            Ok(count) => tracing::info!(count, "purged expired trashed projects"),
            Err(error) => tracing::warn!(%error, "trashed project purge failed"),
        }
    }
}
