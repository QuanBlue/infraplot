//! Per-project operational documentation & runbooks.
//! Supports Markdown articles and standalone file documents, encrypted at rest in PostgreSQL,
//! with full revision history and strict RBAC for restricted documents.

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::collections::HashMap;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::User,
    error::{ApiError, ApiResult, Body, text},
    projects,
};

const MAX_DOC_FILE_BYTES: usize = 25 * 1024 * 1024;
/// How many replaced contents each file keeps.
const KEPT_FILE_VERSIONS: i32 = 5;
const MAX_DOC_CONTENT_CHARS: usize = 200_000;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/projects/{project_id}/docs", get(list).post(create))
        .route("/docs/{id}", get(read).patch(update).delete(remove))
        .route("/docs/{id}/revisions", get(list_revisions))
        .route("/docs/{id}/revisions/{version}/restore", post(restore_revision))
}

pub fn file_upload_routes() -> Router<AppState> {
    Router::new()
        .route("/docs/{id}/files", post(upload_file))
        .route("/doc-files/{file_id}", get(download_file).put(replace_file).delete(delete_file))
        .route("/doc-files/{file_id}/versions", get(list_file_versions))
        .layer(DefaultBodyLimit::max(MAX_DOC_FILE_BYTES))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum DocKind {
    Markdown,
    File,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum DocStatus {
    Draft,
    Published,
    Deprecated,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocRow {
    pub id: Uuid,
    pub project_id: Uuid,
    pub title: String,
    pub category: String,
    pub tags: Vec<String>,
    pub kind: DocKind,
    pub status: DocStatus,
    pub pinned: bool,
    pub restricted: bool,
    pub version: i32,
    pub created_by: String,
    pub updated_by: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[ts(type = "number")]
    pub file_count: i64,
    #[ts(type = "number")]
    pub revision_count: i64,
    pub excerpt: String,
    pub files: Vec<ProjectDocFileName>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocFileName {
    pub id: Uuid,
    pub name: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDoc {
    pub id: Uuid,
    pub project_id: Uuid,
    pub title: String,
    pub category: String,
    pub tags: Vec<String>,
    pub kind: DocKind,
    pub content: String,
    pub status: DocStatus,
    pub pinned: bool,
    pub restricted: bool,
    pub version: i32,
    pub created_by: String,
    pub updated_by: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocFile {
    pub id: Uuid,
    pub doc_id: Uuid,
    pub name: String,
    pub mime: String,
    pub size: i32,
    pub version: i32,
    pub uploaded_by: String,
    pub created_at: DateTime<Utc>,
}

/// Contents of a file from before an edit.
#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocFileVersion {
    pub version: i32,
    pub size: i32,
    pub uploaded_by: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocDetail {
    pub doc: ProjectDoc,
    pub files: Vec<ProjectDocFile>,
    #[ts(type = "number")]
    pub revision_count: i64,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocRevision {
    pub id: Uuid,
    pub doc_id: Uuid,
    pub version: i32,
    pub title: String,
    pub category: String,
    pub tags: Vec<String>,
    pub content: String,
    pub status: DocStatus,
    pub restricted: bool,
    pub summary: String,
    pub edited_by: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocInput {
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_kind")]
    pub kind: DocKind,
    #[serde(default)]
    pub content: String,
    #[serde(default = "default_status")]
    pub status: DocStatus,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub restricted: bool,
    #[serde(default)]
    pub summary: String,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectDocUpdate {
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_kind")]
    pub kind: DocKind,
    #[serde(default)]
    pub content: String,
    #[serde(default = "default_status")]
    pub status: DocStatus,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub restricted: bool,
    #[serde(default)]
    pub summary: String,
    pub version: i32,
}

fn default_kind() -> DocKind {
    DocKind::Markdown
}

fn default_status() -> DocStatus {
    DocStatus::Published
}

fn clean_tags(raw: Vec<String>) -> ApiResult<Vec<String>> {
    if raw.len() > 20 {
        return Err(ApiError::invalid("tags", "Tối đa 20 thẻ cho mỗi tài liệu."));
    }
    let mut out = Vec::new();
    for item in raw {
        let cleaned = text("tags", &item, 0, 40)?;
        if !cleaned.is_empty()
            && !out.iter().any(|existing: &String| existing.eq_ignore_ascii_case(&cleaned))
        {
            out.push(cleaned);
        }
    }
    Ok(out)
}

fn clean_content(raw: &str) -> ApiResult<String> {
    if raw.contains('\0') {
        return Err(ApiError::invalid("content", "Nội dung chứa ký tự không hợp lệ."));
    }
    if raw.chars().count() > MAX_DOC_CONTENT_CHARS {
        return Err(ApiError::invalid(
            "content",
            "Nội dung tài liệu quá dài (tối đa 200.000 ký tự).",
        ));
    }
    Ok(raw.to_string())
}

fn make_excerpt(markdown: &str) -> String {
    let mut line = String::new();
    for raw in markdown.lines() {
        let trimmed = raw.trim().trim_start_matches(['#', '-', '*', '>', '`']).trim();
        if trimmed.is_empty() || trimmed.starts_with("```") {
            continue;
        }
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(trimmed);
        if line.chars().count() >= 180 {
            break;
        }
    }
    let mut out: String = line.chars().take(180).collect();
    if line.chars().count() > 180 {
        out.push('…');
    }
    out
}

/// Only Super Admin, Project Admin, Project Owner, Infra BO, and App BO may edit project docs
/// or view restricted docs. Permission groups cannot grant this access.
fn can_manage_docs(user: &User, project_id: Uuid) -> bool {
    user.can_edit_project_secrets(project_id)
}

fn can_view_restricted_docs(user: &User, project_id: Uuid) -> bool {
    user.can_view_project_secrets(project_id)
}

async fn load_doc_access(
    db: &mut PgConnection,
    user: &User,
    doc_id: Uuid,
    edit: bool,
) -> ApiResult<(Uuid, bool)> {
    let (project_id, restricted): (Uuid, bool) = sqlx::query_as(
        "SELECT d.project_id, d.restricted
         FROM project_docs d JOIN projects p ON p.id = d.project_id
         WHERE d.id = $1 AND p.deleted_at IS NULL",
    )
    .bind(doc_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ApiError::NotFound)?;
    projects::require_visible(db, user, project_id).await?;
    if edit {
        if !can_manage_docs(user, project_id) {
            return Err(ApiError::Forbidden);
        }
    } else if restricted && !can_view_restricted_docs(user, project_id) {
        return Err(ApiError::Forbidden);
    }
    Ok((project_id, restricted))
}

async fn load_detail(
    state: &AppState,
    db: &mut PgConnection,
    doc_id: Uuid,
) -> ApiResult<ProjectDocDetail> {
    let raw_doc = sqlx::query_scalar("SELECT to_jsonb(d) FROM project_docs d WHERE d.id = $1")
        .bind(doc_id)
        .fetch_one(&mut *db)
        .await?;
    let doc: ProjectDoc = state.cipher.decode("project_docs", raw_doc)?;
    let raw_files = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (
            SELECT id, doc_id, name, mime, size, version, uploaded_by, created_at
            FROM project_doc_files WHERE doc_id = $1 ORDER BY id
         ) rec",
    )
    .bind(doc_id)
    .fetch_all(&mut *db)
    .await?;
    let files: Vec<ProjectDocFile> = state.cipher.decode_all("project_doc_files", raw_files)?;
    let revision_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM project_doc_revisions WHERE doc_id = $1")
            .bind(doc_id)
            .fetch_one(&mut *db)
            .await?;
    Ok(ProjectDocDetail { doc, files, revision_count })
}

async fn record_revision(
    state: &AppState,
    tx: &mut PgConnection,
    doc: &ProjectDoc,
    summary: &str,
    editor: &str,
) -> ApiResult<()> {
    let rev_id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO project_doc_revisions
            (id, doc_id, version, title, category, tags, content, status, restricted, summary, edited_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(rev_id)
    .bind(doc.id)
    .bind(doc.version)
    .bind(state.cipher.encrypt_text(&format!("project_doc_revisions.title:{rev_id}"), &doc.title)?)
    .bind(state.cipher.encrypt_text(&format!("project_doc_revisions.category:{rev_id}"), &doc.category)?)
    .bind(state.cipher.encrypt_json(&format!("project_doc_revisions.tags:{rev_id}"), &json!(doc.tags))?)
    .bind(state.cipher.encrypt_text(&format!("project_doc_revisions.content:{rev_id}"), &doc.content)?)
    .bind(doc.status)
    .bind(doc.restricted)
    .bind(state.cipher.encrypt_text(&format!("project_doc_revisions.summary:{rev_id}"), summary)?)
    .bind(state.cipher.encrypt_text(&format!("project_doc_revisions.edited_by:{rev_id}"), editor)?)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectDocRow>>> {
    let mut db = state.db.acquire().await?;
    projects::require_visible(&mut db, &user, project_id).await?;
    let allow_restricted = can_view_restricted_docs(&user, project_id);
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (
            SELECT d.*,
                   (SELECT count(*) FROM project_doc_files f WHERE f.doc_id = d.id) AS file_count,
                   (SELECT count(*) FROM project_doc_revisions r WHERE r.doc_id = d.id) AS revision_count
            FROM project_docs d
            WHERE d.project_id = $1 AND ($2 OR NOT d.restricted)
         ) rec",
    )
    .bind(project_id)
    .bind(allow_restricted)
    .fetch_all(&mut *db)
    .await?;

    let names = sqlx::query_as::<_, (Uuid, Value)>(
        "SELECT f.doc_id, jsonb_build_object('id', f.id, 'name', f.name)
         FROM project_doc_files f JOIN project_docs d ON d.id = f.doc_id
         WHERE d.project_id = $1 AND ($2 OR NOT d.restricted)
         ORDER BY f.id",
    )
    .bind(project_id)
    .bind(allow_restricted)
    .fetch_all(&mut *db)
    .await?;
    let mut files: HashMap<String, Vec<ProjectDocFileName>> = HashMap::new();
    for (doc_id, raw) in names {
        let name = state.cipher.decode("project_doc_files", raw)?;
        files.entry(doc_id.to_string()).or_default().push(name);
    }

    let mut docs = Vec::with_capacity(rows.len());
    for raw in rows {
        let mut opened = state.cipher.open_record("project_docs", raw)?;
        let content = opened["content"].as_str().unwrap_or("").to_owned();
        opened["excerpt"] = json!(make_excerpt(&content));
        let own = opened["id"].as_str().and_then(|id| files.remove(id)).unwrap_or_default();
        opened["files"] = json!(own);
        docs.push(serde_json::from_value::<ProjectDocRow>(opened).map_err(ApiError::internal)?);
    }
    docs.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.updated_at.cmp(&a.updated_at))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });
    Ok(Json(docs))
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(input): Body<ProjectDocInput>,
) -> ApiResult<(StatusCode, Json<ProjectDocDetail>)> {
    let mut tx = state.db.begin().await?;
    projects::require_visible(&mut tx, &user, project_id).await?;
    if !can_manage_docs(&user, project_id) {
        return Err(ApiError::Forbidden);
    }
    let title = text("title", &input.title, 1, 200)?;
    // The folder the document is in. Empty is the top level.
    let category = text("category", &input.category, 0, 300)?;
    let tags = clean_tags(input.tags)?;
    let content = clean_content(&input.content)?;
    let summary = text("summary", &input.summary, 0, 300)?;
    let id = Uuid::now_v7();
    let actor_label = if user.name.trim().is_empty() { &user.email } else { &user.name };

    let raw_doc = sqlx::query_scalar(
        "INSERT INTO project_docs
            (id, project_id, title, category, tags, kind, content, status, pinned, restricted, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING to_jsonb(project_docs)",
    )
    .bind(id)
    .bind(project_id)
    .bind(state.cipher.encrypt_text(&format!("project_docs.title:{id}"), &title)?)
    .bind(state.cipher.encrypt_text(&format!("project_docs.category:{id}"), &category)?)
    .bind(state.cipher.encrypt_json(&format!("project_docs.tags:{id}"), &json!(tags))?)
    .bind(input.kind)
    .bind(state.cipher.encrypt_text(&format!("project_docs.content:{id}"), &content)?)
    .bind(input.status)
    .bind(input.pinned)
    .bind(input.restricted)
    .bind(state.cipher.encrypt_text(&format!("project_docs.created_by:{id}"), actor_label)?)
    .bind(state.cipher.encrypt_text(&format!("project_docs.updated_by:{id}"), actor_label)?)
    .fetch_one(&mut *tx)
    .await?;

    let doc: ProjectDoc = state.cipher.decode("project_docs", raw_doc)?;
    let rev_summary = if summary.is_empty() { "Tạo tài liệu" } else { &summary };
    record_revision(&state, &mut tx, &doc, rev_summary, actor_label).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        "project_doc",
        id,
        json!({ "project_id": project_id, "title": title, "category": category, "restricted": input.restricted }),
    )
    .await?;
    let detail = load_detail(&state, &mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

async fn read(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<ProjectDocDetail>> {
    let mut db = state.db.acquire().await?;
    load_doc_access(&mut db, &user, id, false).await?;
    Ok(Json(load_detail(&state, &mut db, id).await?))
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<ProjectDocUpdate>,
) -> ApiResult<Json<ProjectDocDetail>> {
    let mut tx = state.db.begin().await?;
    let (project_id, _) = load_doc_access(&mut tx, &user, id, true).await?;
    let current_version: i32 =
        sqlx::query_scalar("SELECT version FROM project_docs WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if current_version != input.version {
        return Err(ApiError::Stale);
    }
    let title = text("title", &input.title, 1, 200)?;
    // The folder the document is in. Empty is the top level.
    let category = text("category", &input.category, 0, 300)?;
    let tags = clean_tags(input.tags)?;
    let content = clean_content(&input.content)?;
    let summary = text("summary", &input.summary, 0, 300)?;
    let actor_label = if user.name.trim().is_empty() { &user.email } else { &user.name };

    let raw_doc = sqlx::query_scalar(
        "UPDATE project_docs
         SET title = $2, category = $3, tags = $4, kind = $5, content = $6,
             status = $7, pinned = $8, restricted = $9, updated_by = $10,
             version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_docs)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("project_docs.title:{id}"), &title)?)
    .bind(state.cipher.encrypt_text(&format!("project_docs.category:{id}"), &category)?)
    .bind(state.cipher.encrypt_json(&format!("project_docs.tags:{id}"), &json!(tags))?)
    .bind(input.kind)
    .bind(state.cipher.encrypt_text(&format!("project_docs.content:{id}"), &content)?)
    .bind(input.status)
    .bind(input.pinned)
    .bind(input.restricted)
    .bind(state.cipher.encrypt_text(&format!("project_docs.updated_by:{id}"), actor_label)?)
    .fetch_one(&mut *tx)
    .await?;

    let doc: ProjectDoc = state.cipher.decode("project_docs", raw_doc)?;
    let rev_summary = if summary.is_empty() { "Cập nhật nội dung" } else { &summary };
    record_revision(&state, &mut tx, &doc, rev_summary, actor_label).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "project_doc",
        id,
        json!({ "project_id": project_id, "title": title, "version": doc.version, "restricted": input.restricted }),
    )
    .await?;
    let detail = load_detail(&state, &mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (project_id, _) = load_doc_access(&mut tx, &user, id, true).await?;
    let raw_title: String =
        sqlx::query_scalar("DELETE FROM project_docs WHERE id = $1 RETURNING title")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    let title = state.cipher.decrypt_text(&format!("project_docs.title:{id}"), &raw_title)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "project_doc",
        id,
        json!({ "project_id": project_id, "title": title }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_revisions(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectDocRevision>>> {
    let mut db = state.db.acquire().await?;
    load_doc_access(&mut db, &user, id, false).await?;
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM project_doc_revisions r WHERE r.doc_id = $1 ORDER BY r.version DESC LIMIT 100",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    let revisions: Vec<ProjectDocRevision> =
        state.cipher.decode_all("project_doc_revisions", rows)?;
    Ok(Json(revisions))
}

async fn restore_revision(
    user: User,
    State(state): State<AppState>,
    Path((id, target_version)): Path<(Uuid, i32)>,
) -> ApiResult<Json<ProjectDocDetail>> {
    let mut tx = state.db.begin().await?;
    let (project_id, _) = load_doc_access(&mut tx, &user, id, true).await?;
    sqlx::query("SELECT 1 FROM project_docs WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let raw_rev = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM project_doc_revisions r WHERE r.doc_id = $1 AND r.version = $2",
    )
    .bind(id)
    .bind(target_version)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let rev: ProjectDocRevision = state.cipher.decode("project_doc_revisions", raw_rev)?;
    let actor_label = if user.name.trim().is_empty() { &user.email } else { &user.name };

    let raw_doc = sqlx::query_scalar(
        "UPDATE project_docs
         SET title = $2, category = $3, tags = $4, content = $5,
             status = $6, restricted = $7, updated_by = $8,
             version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_docs)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("project_docs.title:{id}"), &rev.title)?)
    .bind(state.cipher.encrypt_text(&format!("project_docs.category:{id}"), &rev.category)?)
    .bind(state.cipher.encrypt_json(&format!("project_docs.tags:{id}"), &json!(rev.tags))?)
    .bind(state.cipher.encrypt_text(&format!("project_docs.content:{id}"), &rev.content)?)
    .bind(rev.status)
    .bind(rev.restricted)
    .bind(state.cipher.encrypt_text(&format!("project_docs.updated_by:{id}"), actor_label)?)
    .fetch_one(&mut *tx)
    .await?;

    let doc: ProjectDoc = state.cipher.decode("project_docs", raw_doc)?;
    let summary = format!("Khôi phục từ phiên bản v{target_version}");
    record_revision(&state, &mut tx, &doc, &summary, actor_label).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "restore",
        "project_doc",
        id,
        json!({ "project_id": project_id, "title": doc.title, "restored_from": target_version, "version": doc.version }),
    )
    .await?;
    let detail = load_detail(&state, &mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

/// Every file is accepted. Contents that do not match a known name are stored as plain bytes,
/// which are only ever downloaded.
fn detect_doc_file_mime(name: &str, data: &[u8]) -> &'static str {
    let extension = name.rsplit_once('.').map(|(_, ext)| ext.to_lowercase()).unwrap_or_default();
    let zip = data.starts_with(b"PK\x03\x04");
    let is_text = || std::str::from_utf8(data).is_ok_and(|t| !t.contains('\0'));
    match extension.as_str() {
        "pdf" if data.starts_with(b"%PDF-") => "application/pdf",
        "png" if data.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
        "jpg" | "jpeg" if data.starts_with(b"\xff\xd8\xff") => "image/jpeg",
        "webp" if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") => "image/webp",
        "docx" if zip => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" if zip => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" if zip => {
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        }
        "pdf" | "png" | "jpg" | "jpeg" | "webp" | "docx" | "xlsx" | "pptx" => {
            "application/octet-stream"
        }
        "md" if is_text() => "text/markdown; charset=utf-8",
        "json" if is_text() => "application/json; charset=utf-8",
        _ if is_text() => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn is_inline_previewable(mime: &str) -> bool {
    matches!(mime, "application/pdf" | "image/png" | "image/jpeg" | "image/webp")
}

#[derive(Deserialize)]
struct UploadFileQuery {
    name: String,
}

async fn upload_file(
    user: User,
    State(state): State<AppState>,
    Path(doc_id): Path<Uuid>,
    Query(UploadFileQuery { name }): Query<UploadFileQuery>,
    data: Bytes,
) -> ApiResult<(StatusCode, Json<ProjectDocFile>)> {
    if data.is_empty() {
        return Err(ApiError::invalid("file", "Tệp không được rỗng."));
    }
    if data.len() > MAX_DOC_FILE_BYTES {
        return Err(ApiError::invalid("file", "Tệp tối đa 25 MB."));
    }
    let name = text("file", &name, 1, 200)?;
    let mime = detect_doc_file_mime(&name, &data);

    let mut tx = state.db.begin().await?;
    let (project_id, _) = load_doc_access(&mut tx, &user, doc_id, true).await?;
    let file_id = Uuid::now_v7();
    let sealed = state.cipher.encrypt(&format!("project_doc_files.data:{file_id}"), &data)?;
    let raw = sqlx::query_scalar(
        "INSERT INTO project_doc_files (id, doc_id, name, mime, size, data, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING to_jsonb(project_doc_files) - 'data'",
    )
    .bind(file_id)
    .bind(doc_id)
    .bind(state.cipher.encrypt_text(&format!("project_doc_files.name:{file_id}"), &name)?)
    .bind(state.cipher.encrypt_text(&format!("project_doc_files.mime:{file_id}"), mime)?)
    .bind(data.len() as i32)
    .bind(sealed)
    .bind(
        state
            .cipher
            .encrypt_text(&format!("project_doc_files.uploaded_by:{file_id}"), &user.email)?,
    )
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE project_docs SET updated_at = now() WHERE id = $1")
        .bind(doc_id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "attach",
        "project_doc",
        doc_id,
        json!({ "project_id": project_id, "file": name, "size": data.len() }),
    )
    .await?;
    let file: ProjectDocFile = state.cipher.decode("project_doc_files", raw)?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(file)))
}

#[derive(Deserialize)]
struct DownloadQuery {
    #[serde(default)]
    inline: Option<bool>,
    #[serde(default)]
    version: Option<i32>,
}

async fn download_file(
    user: User,
    State(state): State<AppState>,
    Path(file_id): Path<Uuid>,
    Query(DownloadQuery { inline, version }): Query<DownloadQuery>,
) -> ApiResult<impl IntoResponse> {
    let mut db = state.db.acquire().await?;
    let (doc_id, raw_name, raw_mime, current): (Uuid, String, String, i32) =
        sqlx::query_as("SELECT doc_id, name, mime, version FROM project_doc_files WHERE id = $1")
            .bind(file_id)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(ApiError::NotFound)?;
    load_doc_access(&mut db, &user, doc_id, false).await?;
    let older = version.filter(|version| *version != current);
    let (label, data): (String, Vec<u8>) = if let Some(version) = older {
        let (id, data): (Uuid, Vec<u8>) = sqlx::query_as(
            "SELECT id, data FROM project_doc_file_versions WHERE file_id = $1 AND version = $2",
        )
        .bind(file_id)
        .bind(version)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::NotFound)?;
        (format!("project_doc_file_versions.data:{id}"), data)
    } else {
        let data = sqlx::query_scalar("SELECT data FROM project_doc_files WHERE id = $1")
            .bind(file_id)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(ApiError::NotFound)?;
        (format!("project_doc_files.data:{file_id}"), data)
    };
    let name =
        state.cipher.decrypt_text(&format!("project_doc_files.name:{file_id}"), &raw_name)?;
    let mime =
        state.cipher.decrypt_text(&format!("project_doc_files.mime:{file_id}"), &raw_mime)?;
    let plain = state.cipher.decrypt(&label, &data)?;
    let safe_name = crate::security::sanitize_filename(&name);
    let disposition = if inline == Some(true) && is_inline_previewable(&mime) {
        format!("inline; filename=\"{safe_name}\"")
    } else {
        format!("attachment; filename=\"{safe_name}\"")
    };
    let framed = inline == Some(true) && mime == "application/pdf";
    let mut response = (
        [
            (header::CONTENT_TYPE, mime),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CACHE_CONTROL, "no-store".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        plain,
    )
        .into_response();
    if framed {
        response
            .headers_mut()
            .insert(crate::security::FRAMED_BY_APP, header::HeaderValue::from_static("1"));
    }
    Ok(response)
}

async fn list_file_versions(
    user: User,
    State(state): State<AppState>,
    Path(file_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectDocFileVersion>>> {
    let mut db = state.db.acquire().await?;
    let doc_id = sqlx::query_scalar("SELECT doc_id FROM project_doc_files WHERE id = $1")
        .bind(file_id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::NotFound)?;
    load_doc_access(&mut db, &user, doc_id, false).await?;
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(v) - 'data' FROM project_doc_file_versions v
         WHERE v.file_id = $1 ORDER BY v.version DESC",
    )
    .bind(file_id)
    .fetch_all(&mut *db)
    .await?;
    Ok(Json(state.cipher.decode_all("project_doc_file_versions", rows)?))
}

#[derive(Deserialize)]
struct ReplaceFileQuery {
    version: i32,
}

/// Saves edited contents over a file and keeps what they replace.
async fn replace_file(
    user: User,
    State(state): State<AppState>,
    Path(file_id): Path<Uuid>,
    Query(ReplaceFileQuery { version }): Query<ReplaceFileQuery>,
    data: Bytes,
) -> ApiResult<Json<ProjectDocFile>> {
    let mut tx = state.db.begin().await?;
    let doc_id: Uuid = sqlx::query_scalar("SELECT doc_id FROM project_doc_files WHERE id = $1")
        .bind(file_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    let (project_id, _) = load_doc_access(&mut tx, &user, doc_id, true).await?;
    let (raw_name, raw_mime, current, old_size, old_data, old_by, old_at): (
        String,
        String,
        i32,
        i32,
        Vec<u8>,
        String,
        DateTime<Utc>,
    ) = sqlx::query_as(
        "SELECT name, mime, version, size, data, uploaded_by, created_at
         FROM project_doc_files WHERE id = $1 FOR UPDATE",
    )
    .bind(file_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if current != version {
        return Err(ApiError::Stale);
    }
    let cipher = &state.cipher;
    let name = cipher.decrypt_text(&format!("project_doc_files.name:{file_id}"), &raw_name)?;
    let mime = cipher.decrypt_text(&format!("project_doc_files.mime:{file_id}"), &raw_mime)?;
    if data.is_empty() || detect_doc_file_mime(&name, &data) != mime {
        return Err(ApiError::invalid("file", "Nội dung mới không đúng loại tệp ban đầu."));
    }

    let kept = Uuid::now_v7();
    let old_plain = cipher.decrypt(&format!("project_doc_files.data:{file_id}"), &old_data)?;
    let old_by =
        cipher.decrypt_text(&format!("project_doc_files.uploaded_by:{file_id}"), &old_by)?;
    sqlx::query(
        "INSERT INTO project_doc_file_versions (id, file_id, version, size, data, uploaded_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(kept)
    .bind(file_id)
    .bind(current)
    .bind(old_size)
    .bind(cipher.encrypt(&format!("project_doc_file_versions.data:{kept}"), &old_plain)?)
    .bind(cipher.encrypt_text(&format!("project_doc_file_versions.uploaded_by:{kept}"), &old_by)?)
    .bind(old_at)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM project_doc_file_versions WHERE file_id = $1 AND version <= $2")
        .bind(file_id)
        .bind(current - KEPT_FILE_VERSIONS)
        .execute(&mut *tx)
        .await?;

    let raw = sqlx::query_scalar(
        "UPDATE project_doc_files
         SET data = $2, size = $3, uploaded_by = $4, version = version + 1, created_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_doc_files) - 'data'",
    )
    .bind(file_id)
    .bind(cipher.encrypt(&format!("project_doc_files.data:{file_id}"), &data)?)
    .bind(data.len() as i32)
    .bind(cipher.encrypt_text(&format!("project_doc_files.uploaded_by:{file_id}"), &user.email)?)
    .fetch_one(&mut *tx)
    .await?;
    let actor_label = if user.name.trim().is_empty() { &user.email } else { &user.name };
    sqlx::query("UPDATE project_docs SET updated_at = now(), updated_by = $2 WHERE id = $1")
        .bind(doc_id)
        .bind(cipher.encrypt_text(&format!("project_docs.updated_by:{doc_id}"), actor_label)?)
        .execute(&mut *tx)
        .await?;
    let file: ProjectDocFile = cipher.decode("project_doc_files", raw)?;
    audit::record(
        cipher,
        &mut tx,
        Some(&user),
        "update",
        "project_doc",
        doc_id,
        json!({ "project_id": project_id, "file": name, "size": data.len(), "file_version": file.version }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(file))
}

async fn delete_file(
    user: User,
    State(state): State<AppState>,
    Path(file_id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (doc_id, raw_name): (Uuid, String) =
        sqlx::query_as("SELECT doc_id, name FROM project_doc_files WHERE id = $1 FOR UPDATE")
            .bind(file_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(ApiError::NotFound)?;
    let (project_id, _) = load_doc_access(&mut tx, &user, doc_id, true).await?;
    let name =
        state.cipher.decrypt_text(&format!("project_doc_files.name:{file_id}"), &raw_name)?;
    sqlx::query("DELETE FROM project_doc_files WHERE id = $1")
        .bind(file_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE project_docs SET updated_at = now() WHERE id = $1")
        .bind(doc_id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "detach",
        "project_doc",
        doc_id,
        json!({ "project_id": project_id, "file": name }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_file_types_and_never_trusts_the_name_alone() {
        for (name, data, mime) in [
            ("guide.pdf", &b"%PDF-1.7\n"[..], "application/pdf"),
            ("runbook.yaml", b"kind: ConfigMap\n", "text/plain; charset=utf-8"),
            ("Dockerfile", b"FROM alpine\n", "text/plain; charset=utf-8"),
            ("page.html", b"<script>alert(1)</script>", "text/plain; charset=utf-8"),
            (
                "spec.docx",
                b"PK\x03\x04rest",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            ("fake.pdf", b"<script>", "application/octet-stream"),
            ("tool.exe", b"MZ\x00\xff", "application/octet-stream"),
        ] {
            assert_eq!(detect_doc_file_mime(name, data), mime, "{name}");
        }
        assert!(!is_inline_previewable("text/plain; charset=utf-8"));
        assert!(!is_inline_previewable("application/octet-stream"));
    }
}
