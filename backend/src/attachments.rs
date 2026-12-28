//! Files kept with a server, asset or vulnerability. They live in the database so a backup has everything.

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    crypto::Cipher,
    error::{ApiError, ApiResult, text},
    servers, vulnerabilities,
};

const MAX_BYTES: usize = 10 * 1024 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/attachments", get(list).post(upload))
        .route("/attachments/{id}", get(download).delete(remove))
        .layer(DefaultBodyLimit::max(MAX_BYTES))
}

#[derive(Clone, Copy, Deserialize, sqlx::FromRow)]
struct Parent {
    server_id: Option<Uuid>,
    asset_id: Option<Uuid>,
    vulnerability_id: Option<Uuid>,
}

impl Parent {
    /// A file is as visible, and as editable, as the record it belongs to.
    async fn check(
        self,
        db: &mut PgConnection,
        cipher: &Cipher,
        user: &User,
        edit: bool,
    ) -> ApiResult<()> {
        match (self.server_id, self.asset_id, self.vulnerability_id) {
            (Some(server), None, None) => {
                let project_id = servers::require_visible(db, user, server).await?;
                if edit && !user.can_edit_project_servers(project_id) {
                    Err(ApiError::Forbidden)
                } else {
                    Ok(())
                }
            }
            (None, Some(asset), None) => {
                user.require(if edit { Permission::AssetsEdit } else { Permission::AssetsView })?;
                sqlx::query("SELECT 1 FROM assets WHERE id = $1").bind(asset).fetch_one(db).await?;
                Ok(())
            }
            (None, None, Some(id)) => {
                vulnerabilities::check_attachment_access(db, cipher, user, id, edit).await
            }
            _ => Err(ApiError::BadRequest(StatusCode::BAD_REQUEST)),
        }
    }

    fn entity(self) -> &'static str {
        if self.server_id.is_some() {
            "server"
        } else if self.asset_id.is_some() {
            "asset"
        } else {
            "vulnerability"
        }
    }

    fn id(self) -> Uuid {
        self.server_id.or(self.asset_id).or(self.vulnerability_id).unwrap_or_default()
    }
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Attachment {
    id: Uuid,
    name: String,
    size: i32,
    category: String,
    uploaded_by: String,
    created_at: DateTime<Utc>,
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Query(parent): Query<Parent>,
) -> ApiResult<Json<Vec<Attachment>>> {
    let mut db = state.db.acquire().await?;
    parent.check(&mut db, &state.cipher, &user, false).await?;
    let files = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT id, name, size, category, uploaded_by, created_at FROM attachments
         WHERE server_id = $1 OR asset_id = $2 OR vulnerability_id = $3 ORDER BY created_at DESC) rec",
    )
    .bind(parent.server_id)
    .bind(parent.asset_id)
    .bind(parent.vulnerability_id)
    .fetch_all(&mut *db)
    .await?;
    let files: Vec<Attachment> = state.cipher.decode_all("attachments", files)?;
    Ok(Json(files))
}

/// The type for a file whose name and first bytes agree. Nothing else is accepted.
fn detect(name: &str, data: &[u8]) -> Option<&'static str> {
    let extension = name.rsplit_once('.')?.1.to_lowercase();
    let zip = data.starts_with(b"PK\x03\x04");
    Some(match extension.as_str() {
        "pdf" if data.starts_with(b"%PDF-") => "application/pdf",
        "png" if data.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
        "jpg" | "jpeg" if data.starts_with(b"\xff\xd8\xff") => "image/jpeg",
        "webp" if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") => "image/webp",
        "xlsx" if zip => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "docx" if zip => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "txt" | "csv" | "md" if std::str::from_utf8(data).is_ok_and(|t| !t.contains('\0')) => {
            "text/plain; charset=utf-8"
        }
        _ => return None,
    })
}

#[derive(Deserialize)]
struct Name {
    name: String,
    category: Option<String>,
}

async fn upload(
    user: User,
    State(state): State<AppState>,
    Query(parent): Query<Parent>,
    Query(Name { name, category }): Query<Name>,
    data: Bytes,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    parent.check(&mut tx, &state.cipher, &user, true).await?;
    let category = category.as_deref().unwrap_or("general");
    if !matches!(category, "general" | "poc" | "fix_evidence" | "retest") {
        return Err(ApiError::invalid("category", "Loại tệp không hợp lệ."));
    }
    let name = text("file", &name, 1, 200)?;
    let mime = detect(&name, &data).ok_or_else(|| {
        ApiError::invalid("file", "Chỉ nhận PDF, PNG, JPG, WEBP, DOCX, XLSX, TXT, CSV và MD.")
    })?;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO attachments (id, server_id, asset_id, name, mime, data, uploaded_by, size, vulnerability_id, category)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(id)
    .bind(parent.server_id)
    .bind(parent.asset_id)
    .bind(state.cipher.encrypt_text(&format!("attachments.name:{id}"), &name)?)
    .bind(state.cipher.encrypt_text(&format!("attachments.mime:{id}"), mime)?)
    .bind(state.cipher.encrypt(&format!("attachments.data:{id}"), &data)?)
    .bind(state.cipher.encrypt_text(&format!("attachments.uploaded_by:{id}"), &user.email)?)
    .bind(data.len() as i32)
    .bind(parent.vulnerability_id)
    .bind(category)
    .execute(&mut *tx)
    .await?;
    let detail = json!({ "file": name, "size": data.len() });
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "attach",
        parent.entity(),
        parent.id(),
        detail,
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::CREATED)
}

async fn parent_of(db: &mut PgConnection, id: Uuid) -> ApiResult<Parent> {
    Ok(sqlx::query_as(
        "SELECT server_id, asset_id, vulnerability_id FROM attachments WHERE id = $1",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

async fn download(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<impl IntoResponse> {
    let mut db = state.db.acquire().await?;
    parent_of(&mut db, id).await?.check(&mut db, &state.cipher, &user, false).await?;
    let (name, mime, data): (String, String, Vec<u8>) =
        sqlx::query_as("SELECT name, mime, data FROM attachments WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *db)
            .await?;
    let name = state.cipher.decrypt_text(&format!("attachments.name:{id}"), &name)?;
    let mime = state.cipher.decrypt_text(&format!("attachments.mime:{id}"), &mime)?;
    let data = state.cipher.decrypt(&format!("attachments.data:{id}"), &data)?;
    // Always downloaded, never shown inside the application.
    let safe = crate::security::sanitize_filename(&name);
    let headers = [
        (header::CONTENT_TYPE, mime),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{safe}\"")),
        (header::CACHE_CONTROL, "no-store".to_owned()),
    ];
    Ok((headers, data))
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let parent = parent_of(&mut tx, id).await?;
    parent.check(&mut tx, &state.cipher, &user, true).await?;
    let name: String = sqlx::query_scalar("DELETE FROM attachments WHERE id = $1 RETURNING name")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let name = state.cipher.decrypt_text(&format!("attachments.name:{id}"), &name)?;
    let detail = json!({ "file": name });
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "detach",
        parent.entity(),
        parent.id(),
        detail,
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::detect;

    #[test]
    fn content_must_match_the_name() {
        assert_eq!(detect("a.PDF", b"%PDF-1.7"), Some("application/pdf"));
        assert_eq!(detect("a.pdf", b"<html>"), None);
        assert_eq!(detect("a.html", b"<html>"), None);
        assert_eq!(detect("a.svg", b"<svg>"), None);
        assert_eq!(detect("a.txt", b"a\0b"), None);
        assert_eq!(detect("noextension", b"text"), None);
    }
}
