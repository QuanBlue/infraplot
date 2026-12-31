use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgConnection;
use ts_rs::TS;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
use uuid::Uuid;

use crate::{
    AppState,
    auth::{Permission, User},
    error::{ApiError, ApiResult},
};

const PAGE_SIZE: i64 = 50;
#[cfg(not(test))]
const SCAN_LIMIT: usize = 5_000;
#[cfg(test)]
const SCAN_LIMIT: usize = 60;

pub fn routes() -> Router<AppState> {
    Router::new().route("/audit", get(list)).route("/changes", get(server_changes))
}

/// Who performed an action. `None` means the command line.
pub type Actor<'a> = Option<&'a User>;

/// Call inside the same transaction as the change, so neither can exist without the other.
pub async fn record(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    actor: Actor<'_>,
    action: &str,
    entity: &str,
    entity_id: impl ToString,
    mut detail: Value,
) -> ApiResult<()> {
    // Someone viewing the app as another account answers for what they do themselves.
    let viewer = actor.and_then(|user| user.viewer.as_ref());
    if let (Some(_), Some(user), Some(detail)) = (viewer, actor, detail.as_object_mut()) {
        detail.insert("view_as".into(), user.email.clone().into());
    }
    let id: i64 = sqlx::query_scalar("SELECT nextval(pg_get_serial_sequence('audit_log','id'))")
        .fetch_one(&mut *db)
        .await?;
    sqlx::query(
        "INSERT INTO audit_log (id, actor_id, actor_email, action, entity, entity_id, detail)
         OVERRIDING SYSTEM VALUE VALUES ($7,$1, $2, $3, $4, $5, $6)",
    )
    .bind(actor.map(|user| viewer.map_or(user.id, |viewer| viewer.id)))
    .bind(cipher.encrypt_text(
        &format!("audit_log.actor_email:{id}"),
        actor.map_or("system", |user| viewer.map_or(&user.email, |viewer| &viewer.email)),
    )?)
    .bind(action)
    .bind(entity)
    .bind(entity_id.to_string())
    .bind(cipher.encrypt_json(&format!("audit_log.detail:{id}"), &detail)?)
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AuditEntry {
    #[ts(type = "number")]
    id: i64,
    at: DateTime<Utc>,
    actor_id: Option<Uuid>,
    actor_email: String,
    #[sqlx(default)]
    #[ts(optional)]
    actor_account: Option<String>,
    #[sqlx(default)]
    #[ts(optional)]
    actor_name: Option<String>,
    action: String,
    entity: String,
    entity_id: String,
    #[ts(type = "Record<string, unknown>")]
    detail: Value,
}

#[derive(Deserialize)]
struct Page {
    /// Return entries older than this id.
    before: Option<i64>,
    /// Only the history of one record.
    entity: Option<String>,
    entity_id: Option<String>,
    action: Option<String>,
    from: Option<String>,
    to: Option<String>,
    q: Option<String>,
    // Optional JSON maps of keys to localized labels matching the search.
    q_actions: Option<String>,
    q_entities: Option<String>,
    q_fields: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AuditPage {
    entries: Vec<AuditEntry>,
    #[ts(type = "number | null")]
    next: Option<i64>,
    scan_limited: bool,
    /// Timestamp of the cursor row when a bounded search was interrupted.
    scanned_through: Option<DateTime<Utc>>,
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Query(page): Query<Page>,
) -> ApiResult<Json<AuditPage>> {
    user.require_super_admin()?;
    let instant = |field, value: Option<&str>| {
        value
            .map(|v| {
                DateTime::parse_from_rfc3339(v)
                    .map(|dt| dt.to_utc())
                    .map_err(|_| ApiError::invalid(field, "Thời điểm không hợp lệ."))
            })
            .transpose()
    };
    let from = instant("from", page.from.as_deref())?;
    let to = instant("to", page.to.as_deref())?;
    if matches!((from,to), (Some(start),Some(end)) if start >= end) {
        return Err(ApiError::invalid("to", "Khoảng thời gian không hợp lệ."));
    }
    let raw = page.q.as_deref().unwrap_or_default();
    if raw.chars().count() > 200 || raw.chars().any(char::is_control) {
        return Err(ApiError::invalid("q", "Từ khóa không hợp lệ hoặc dài quá 200 ký tự."));
    }
    let q = fold(raw.trim());
    let labels = SearchLabels::parse(&page)?;
    let mut before = page.before;
    let mut entries = Vec::new();
    // One extra row establishes whether a continuation is useful. Never
    // advance past that row until it has actually been decrypted and tested.
    let mut scanned = 0;
    loop {
        let batch = if q.is_empty() { PAGE_SIZE } else { 500.min((SCAN_LIMIT - scanned) as i64) };
        let rows: Vec<AuditEntry> = sqlx::query_as(
            "SELECT a.*, u.username AS actor_account, u.name AS actor_name
             FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
             WHERE ($1::bigint IS NULL OR a.id < $1)
                AND ($3::text IS NULL OR entity = $3) AND ($4::text IS NULL OR entity_id = $4)
                AND ($5::text IS NULL OR action = $5)
                AND ($6::timestamptz IS NULL OR at >= $6)
                AND ($7::timestamptz IS NULL OR at < $7)
             ORDER BY a.id DESC LIMIT $2",
        )
        .bind(before)
        .bind(batch + 1)
        .bind(&page.entity)
        .bind(&page.entity_id)
        .bind(&page.action)
        .bind(from)
        .bind(to)
        .fetch_all(&state.db)
        .await?;
        let count = rows.len();
        for (i, mut entry) in rows.into_iter().take(batch as usize).enumerate() {
            // fetch_all has released the pooled connection. Yield within each
            // batch too, so decryption never monopolizes a worker for 500 rows.
            if i % 25 == 0 && scanned != 0 {
                tokio::task::yield_now().await;
            }
            before = Some(entry.id);
            let at = entry.at;
            scanned += 1;
            entry.decrypt(&state.cipher)?;
            if q.is_empty() || labels.matches(&entry, &q) {
                entries.push(entry);
            }
            let full = entries.len() == PAGE_SIZE as usize;
            if full || scanned == SCAN_LIMIT {
                let next = before.filter(|_| i + 1 < count);
                let scan_limited = !full && next.is_some();
                return Ok(Json(AuditPage {
                    entries,
                    next,
                    scan_limited,
                    scanned_through: scan_limited.then_some(at),
                }));
            }
        }
        if count <= batch as usize {
            return Ok(Json(AuditPage {
                entries,
                next: None,
                scan_limited: false,
                scanned_through: None,
            }));
        }
    }
}

// Keep the browser's accent-insensitive, all-words search across fields.
pub(crate) fn fold(text: &str) -> String {
    text.to_lowercase().replace('đ', "d").nfd().filter(|c| !is_combining_mark(*c)).collect()
}

type Labels = std::collections::HashMap<String, String>;

struct SearchLabels {
    actions: Labels,
    entities: Labels,
    fields: Labels,
}

impl SearchLabels {
    fn parse(page: &Page) -> ApiResult<Self> {
        let parse = |field, data: &Option<String>| {
            serde_json::from_str(data.as_deref().unwrap_or("{}"))
                .map_err(|_| ApiError::invalid(field, "Nhãn tìm kiếm không hợp lệ."))
        };
        Ok(Self {
            actions: parse("q_actions", &page.q_actions)?,
            entities: parse("q_entities", &page.q_entities)?,
            fields: parse("q_fields", &page.q_fields)?,
        })
    }

    fn matches(&self, entry: &AuditEntry, q: &str) -> bool {
        fn values(value: &Value, text: &mut String) {
            text.push(' ');
            match value {
                Value::Array(items) => items.iter().for_each(|item| values(item, text)),
                Value::Object(map) => map.values().for_each(|item| values(item, text)),
                Value::String(s) => text.push_str(s),
                other => text.push_str(&other.to_string()),
            }
        }
        let mut text =
            format!("{} {} {} {}", entry.actor_email, entry.entity, entry.entity_id, entry.action);
        for actor in
            [entry.actor_account.as_deref(), entry.actor_name.as_deref()].into_iter().flatten()
        {
            text.push(' ');
            text.push_str(actor);
        }
        values(&entry.detail, &mut text);
        let add_label = |text: &mut String, labels: &Labels, key: &str| {
            if let Some(label) = labels.get(key) {
                text.push(' ');
                text.push_str(label);
            }
        };
        add_label(&mut text, &self.actions, &entry.action);
        add_label(&mut text, &self.entities, &entry.entity);
        if let (Some(before), Some(after)) =
            (entry.detail["before"].as_object(), entry.detail["after"].as_object())
        {
            for (field, value) in after {
                if before.get(field) != Some(value) {
                    text.push(' ');
                    text.push_str(field);
                    add_label(&mut text, &self.fields, field);
                }
            }
        }
        let text = fold(&text);
        q.split_whitespace().all(|word| text.contains(word))
    }
}

#[derive(Deserialize)]
struct Changes {
    server_id: Option<Uuid>,
}

/// Recent changes to servers, for the people who maintain them.
async fn server_changes(
    user: User,
    State(state): State<AppState>,
    Query(Changes { server_id }): Query<Changes>,
) -> ApiResult<Json<Vec<AuditEntry>>> {
    let global_edit = user.can(Permission::ServersEdit);
    if !global_edit && !user.has_any_project_editor() {
        return Err(ApiError::Forbidden);
    }
    #[derive(sqlx::FromRow)]
    struct Change {
        #[sqlx(flatten)]
        entry: AuditEntry,
        project_id: Option<Uuid>,
    }
    // Project editors only see changes in projects they maintain. Group editors
    // still need visibility, even when they can edit servers across projects.
    let changes: Vec<Change> = sqlx::query_as(
        "SELECT a.*, s.project_id, u.username AS actor_account, u.name AS actor_name
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
         LEFT JOIN servers s ON s.id::text = a.entity_id
         LEFT JOIN projects p ON p.id = s.project_id
         WHERE a.entity = 'server' AND ($1::text IS NULL OR a.entity_id = $1)
           AND (s.id IS NULL OR p.deleted_at IS NULL)
           AND (($2 AND $5) OR EXISTS (
                SELECT 1 FROM project_members m WHERE m.project_id = s.project_id
                AND m.user_id = $3 AND ($5 OR m.role IN ('owner', 'infra_bo', 'app_bo'))))
         ORDER BY a.id DESC LIMIT $4",
    )
    .bind(server_id.map(|id| id.to_string()))
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(PAGE_SIZE)
    .bind(global_edit)
    .fetch_all(&state.db)
    .await?;
    let mut entries = Vec::with_capacity(changes.len());
    for Change { mut entry, project_id } in changes {
        entry.decrypt(&state.cipher)?;
        if !user.is_project_credential_admin() {
            let allowed = project_id.is_some_and(|pid| user.can_view_project_secrets(pid));
            redact_access(&user, allowed, &mut entry.detail);
        }
        entries.push(entry);
    }
    Ok(Json(entries))
}

// After a move, require access to both the current project and the snapshot's
// project. Older entries may have no project ID, so use the joined server then.
fn redact_access(user: &User, allowed: bool, detail: &mut Value) {
    let Some(object) = detail.as_object_mut() else { return };
    let allowed = allowed
        && object.get("project_id").is_none_or(|value| {
            value
                .as_str()
                .and_then(|id| id.parse().ok())
                .is_some_and(|id| user.can_view_project_secrets(id))
        });
    if !allowed {
        object.remove("access");
    }
    for key in ["before", "after"] {
        if let Some(snapshot) = object.get_mut(key) {
            redact_access(user, allowed, snapshot);
        }
    }
}

impl AuditEntry {
    fn decrypt(&mut self, cipher: &crate::crypto::Cipher) -> ApiResult<()> {
        if let Some(id) = self.actor_id {
            self.actor_name =
                cipher.decrypt_opt(&format!("users.name:{id}"), self.actor_name.as_deref())?;
        }
        self.actor_email = cipher
            .decrypt_text(&format!("audit_log.actor_email:{}", self.id), &self.actor_email)?;
        self.detail =
            cipher.decrypt_json(&format!("audit_log.detail:{}", self.id), &self.detail)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{TwoFactorPolicy, common::App};
    use axum::http::StatusCode;
    use serde_json::json;

    #[sqlx::test]
    async fn audit_scan_limit(db: sqlx::PgPool) {
        let app = App::new(db, TwoFactorPolicy::Optional);
        let admin = app.admin().await;
        let mut conn = app.db.acquire().await.unwrap();
        for n in 0..=SCAN_LIMIT {
            record(
                &app.cipher,
                &mut conn,
                None,
                "update",
                "fixture",
                n,
                json!({"name": if n==0 {"needle"} else {"other"}}),
            )
            .await
            .unwrap();
        }
        drop(conn);
        let partial = app.get(&admin, "/audit?entity=fixture&q=59").await.expect(StatusCode::OK);
        assert_eq!(partial["entries"].as_array().unwrap().len(), 1);
        assert_eq!(partial["scan_limited"], true);
        let first = app.get(&admin, "/audit?entity=fixture&q=needle").await.expect(StatusCode::OK);
        assert_eq!(first["entries"], json!([]));
        let cursor =
            app.get(&admin, "/audit?entity=fixture&entity_id=1").await.expect(StatusCode::OK);
        assert_eq!(first["next"], cursor["entries"][0]["id"]);
        assert_eq!(first["scanned_through"], cursor["entries"][0]["at"]);
        assert_eq!(first["next"], partial["next"]);
        assert_eq!(first["scan_limited"], true);
        let last = app
            .get(&admin, &format!("/audit?entity=fixture&q=needle&before={}", first["next"]))
            .await
            .expect(StatusCode::OK);
        assert_eq!(last["entries"][0]["entity_id"], "0");
        assert!(last["next"].is_null());
        assert!(last["scanned_through"].is_null());
        assert_eq!(last["scan_limited"], false);
    }
}
