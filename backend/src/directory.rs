//! Contacts and the short lists used by servers and assets.

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::{get, put},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    auth::{
        AvatarCrop, AvatarMeta, MAX_AVATAR_CROPPED, MAX_AVATAR_ORIGINAL, Permission, User,
        detect_image_mime,
    },
    crud::{self, Resource, Table},
    crypto::Cipher,
    error::{ApiError, ApiResult, text},
    table,
};

pub fn routes() -> Router<AppState> {
    crud::routes::<Contact>("/contacts")
        .merge(crud::routes::<CatalogItem>("/catalog"))
        .route("/contacts/{id}/avatar", get(get_contact_avatar).delete(delete_contact_avatar))
        .route("/contacts/{id}/avatar/meta", get(contact_avatar_meta))
        .route("/contacts/{id}/avatar/original", get(get_contact_avatar_original))
}

pub fn avatar_upload_routes() -> Router<AppState> {
    Router::new()
        .route("/contacts/{id}/avatar/original", put(put_contact_avatar_original))
        .route("/contacts/{id}/avatar/cropped", put(put_contact_avatar_cropped))
        .layer(DefaultBodyLimit::max(MAX_AVATAR_ORIGINAL + 64 * 1024))
}

/// Anyone who can open a project or an asset sees these names already.
pub(crate) fn may_edit(user: &User) -> ApiResult<()> {
    user.require_any(&[Permission::ProjectsEdit, Permission::ServersEdit, Permission::AssetsEdit])
}

fn may_view(user: &User) -> ApiResult<()> {
    if user.has_any_project_editor() {
        return Ok(());
    }
    user.require_any(&[
        Permission::ProjectsView,
        Permission::ServersEdit,
        Permission::AssetsView,
        Permission::ReportsEdit,
    ])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum ContactKind {
    Person,
    Team,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Contact {
    pub kind: ContactKind,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    pub employee_code: String,
    #[serde(default)]
    #[ts(optional, as = "Option<String>")]
    pub username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account: Option<String>,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub department: String,
    pub active: bool,
    #[serde(default)]
    #[ts(optional, as = "Option<i32>")]
    pub avatar_version: i32,
}

impl Resource for Contact {
    const TABLE: Table = table!(
        "contact",
        "contacts",
        "kind, employee_code, username, name, email, phone, department, active, name_email_bidx, name_bidx, email_bidx",
        "SELECT to_jsonb(r) FROM (SELECT id, kind, employee_code, username, name, email, phone, department, active, avatar_version, version FROM contacts) r",
        ("name", "Đã có người hoặc nhóm này với cùng email.")
    );
    fn may_view(user: &User) -> ApiResult<()> {
        may_view(user)
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        may_edit(user)
    }
    async fn enrich_list(state: &AppState, rows: &mut [Value]) -> ApiResult<()> {
        let mut db = state.db.acquire().await?;
        let ids =
            rows.iter().filter_map(|row| serde_json::from_value(row["id"].clone()).ok()).collect();
        let accounts = contact_accounts(&mut db, &state.cipher, ids).await?;
        for row in rows {
            if let Ok(id) = serde_json::from_value::<Uuid>(row["id"].clone())
                && let Some(account) = accounts.get(&id)
            {
                row["account"] = json!(account);
            }
        }
        Ok(())
    }
    fn clean(&mut self) -> ApiResult<()> {
        self.account = None;
        self.employee_code = text("employee_code", &self.employee_code, 0, 40)?;
        self.name = text("name", &self.name, 1, 200)?;
        self.email = text("email", &self.email, 0, 254)?.to_lowercase();
        self.username = text("username", &self.username, 0, 60)?.to_lowercase();
        if self.kind == ContactKind::Team {
            self.username.clear();
        }
        self.phone = text("phone", &self.phone, 0, 50)?;
        self.department = text("department", &self.department, 0, 200)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum CatalogKind {
    Source,
    ServerRole,
    Location,
    AssetType,
}

impl CatalogKind {
    pub(crate) fn may_edit(self, user: &User) -> ApiResult<()> {
        match self {
            Self::Source | Self::ServerRole => {
                user.require_any(&[Permission::ProjectsEdit, Permission::ServersEdit])
            }
            Self::AssetType => user.require(Permission::AssetsEdit),
            Self::Location => may_edit(user),
        }
    }
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct CatalogItem {
    pub kind: CatalogKind,
    pub name: String,
    /// For sources only: servers from a cloud must have a VMID.
    pub cloud: bool,
    pub active: bool,
}

impl Resource for CatalogItem {
    const TABLE: Table = table!(
        "catalog",
        "catalog",
        "kind, name, cloud, active, name_bidx",
        "SELECT to_jsonb(t) FROM catalog t",
        ("name", "Mục này đã tồn tại.")
    );
    fn may_view(user: &User) -> ApiResult<()> {
        may_view(user)
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        may_edit(user)
    }
    fn may_edit_record(user: &User, row: &serde_json::Value) -> ApiResult<()> {
        let kind = serde_json::from_value::<CatalogKind>(row["kind"].clone())
            .map_err(|_| ApiError::Forbidden)?;
        kind.may_edit(user)
    }
    fn clean(&mut self) -> ApiResult<()> {
        self.name = text("name", &self.name, 1, 100)?;
        self.cloud &= self.kind == CatalogKind::Source;
        Ok(())
    }
}

/// Makes sure a chosen list entry exists and is of the right kind.
pub async fn check_catalog(
    db: &mut PgConnection,
    field: &'static str,
    kind: CatalogKind,
    id: Uuid,
) -> ApiResult<()> {
    let found: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM catalog WHERE id = $1 AND kind = $2)")
            .bind(id)
            .bind(kind)
            .fetch_one(db)
            .await?;
    if found {
        Ok(())
    } else {
        Err(ApiError::invalid(field, "Hãy chọn một mục trong danh sách."))
    }
}

pub async fn check_contact(db: &mut PgConnection, field: &'static str, id: Uuid) -> ApiResult<()> {
    let found: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM contacts WHERE id = $1)")
        .bind(id)
        .fetch_one(db)
        .await?;
    if found {
        Ok(())
    } else {
        Err(ApiError::invalid(field, "Hãy chọn một mục trong danh sách."))
    }
}

pub(crate) fn is_full_name(name: &str) -> bool {
    name.split_whitespace().count() >= 2
}

pub(crate) fn email_local(email: &str) -> Option<String> {
    let (local, domain) = email.trim().split_once('@')?;
    if local.is_empty() || domain.is_empty() {
        return None;
    }
    Some(local.to_ascii_lowercase())
}

/// The account component of a compact label. Callers fall back to the existing name.
pub(crate) fn contact_account(
    kind: ContactKind,
    username: &str,
    login: Option<&str>,
    email: &str,
) -> Option<String> {
    if kind == ContactKind::Team {
        return None;
    }
    [Some(username), login]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| email_local(email))
}

pub(crate) fn legacy_login_name(name: &str) -> &str {
    let name = name.trim();
    if is_full_name(name) { "" } else { name }
}

/// Load only the contacts already referenced by a visible response. Email is decrypted
/// only when the stored username is absent and never included in the returned map.
pub(crate) async fn contact_accounts(
    db: &mut PgConnection,
    cipher: &Cipher,
    mut ids: Vec<Uuid>,
) -> ApiResult<HashMap<Uuid, String>> {
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, String, String, String)> = sqlx::query_as(
        "SELECT id, username, email, name FROM contacts WHERE id = ANY($1) AND kind = 'person'",
    )
    .bind(&ids)
    .fetch_all(&mut *db)
    .await?;
    let mut accounts = HashMap::new();
    let mut pending = Vec::new();
    let mut emails = HashSet::new();
    let mut usernames = HashSet::new();
    for (id, username, email, name) in rows {
        if let Some(account) = contact_account(ContactKind::Person, &username, None, "") {
            accounts.insert(id, account);
            continue;
        }
        let email = cipher.decrypt_text(&format!("contacts.email:{id}"), &email)?;
        let email = email.trim().to_lowercase();
        let legacy = if email.is_empty() {
            let name = cipher.decrypt_text(&format!("contacts.name:{id}"), &name)?;
            legacy_login_name(&name).to_lowercase()
        } else {
            String::new()
        };
        if !email.is_empty() {
            emails.insert(email.clone());
        }
        if !legacy.is_empty() {
            usernames.insert(legacy.clone());
        }
        pending.push((id, email, legacy));
    }
    let mut by_email = HashMap::new();
    let mut by_username = HashMap::new();
    if !emails.is_empty() || !usernames.is_empty() {
        let users: Vec<(String, String)> = sqlx::query_as(
            "SELECT username, lower(email) FROM users
             WHERE lower(email) = ANY($1) OR username = ANY($2) ORDER BY id",
        )
        .bind(emails.into_iter().collect::<Vec<_>>())
        .bind(usernames.into_iter().collect::<Vec<_>>())
        .fetch_all(db)
        .await?;
        for (username, email) in users {
            by_email.entry(email).or_insert_with(|| username.clone());
            by_username.insert(username.clone(), username);
        }
    }
    for (id, email, legacy) in pending {
        let login = by_email.get(&email).or_else(|| by_username.get(&legacy));
        if let Some(account) =
            contact_account(ContactKind::Person, "", login.map(String::as_str), &email)
        {
            accounts.insert(id, account);
        }
    }
    Ok(accounts)
}

pub(crate) async fn user_accounts(
    db: &mut PgConnection,
    mut ids: Vec<Uuid>,
) -> ApiResult<HashMap<Uuid, String>> {
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id, username FROM users WHERE id = ANY($1)")
            .bind(ids)
            .fetch_all(db)
            .await?;
    Ok(rows.into_iter().collect())
}

fn resolve_contact_names(
    users: &[(String, String, String)],
    contacts: &[(Uuid, String, String, String, String)],
) -> HashMap<Uuid, String> {
    let mut by_username: HashMap<String, String> = HashMap::new();
    let mut by_email: HashMap<String, String> = HashMap::new();
    let mut by_local: HashMap<String, String> = HashMap::new();

    for (username, email, full_name) in users {
        let full = full_name.trim();
        if full.is_empty() {
            continue;
        }
        let uname = username.trim().to_ascii_lowercase();
        let richer = is_full_name(full) || full.to_ascii_lowercase() != uname;
        if !uname.is_empty() && richer {
            by_username.entry(uname).or_insert_with(|| full.to_string());
        }
        let mail = email.trim().to_ascii_lowercase();
        if !mail.is_empty() && richer {
            by_email.entry(mail.clone()).or_insert_with(|| full.to_string());
            if let Some(local) = email_local(&mail) {
                by_local.entry(local).or_insert_with(|| full.to_string());
            }
        }
    }

    for (_, kind, username, name, email) in contacts {
        if kind != "person" || !is_full_name(name) {
            continue;
        }
        let full = name.trim();
        let uname = username.trim().to_ascii_lowercase();
        if !uname.is_empty() {
            match by_username.get(&uname) {
                Some(existing) if is_full_name(existing) => {}
                _ => {
                    by_username.insert(uname, full.to_string());
                }
            }
        }
        let mail = email.trim().to_ascii_lowercase();
        if mail.is_empty() {
            continue;
        }
        match by_email.get(&mail) {
            Some(existing) if is_full_name(existing) => {}
            _ => {
                by_email.insert(mail.clone(), full.to_string());
            }
        }
        if let Some(local) = email_local(&mail) {
            match by_local.get(&local) {
                Some(existing) if is_full_name(existing) => {}
                _ => {
                    by_local.insert(local, full.to_string());
                }
            }
        }
    }

    let mut out = HashMap::with_capacity(contacts.len());
    for (id, kind, username, name, email) in contacts {
        let trimmed = name.trim();
        if kind == "team" || is_full_name(trimmed) {
            out.insert(*id, trimmed.to_string());
            continue;
        }
        let mail = email.trim().to_ascii_lowercase();
        let uname = username.trim().to_ascii_lowercase();
        let key = trimmed.to_ascii_lowercase();
        let resolved = (!mail.is_empty())
            .then(|| by_email.get(&mail))
            .flatten()
            .or_else(|| (!uname.is_empty()).then(|| by_username.get(&uname)).flatten())
            .or_else(|| (!key.is_empty()).then(|| by_username.get(&key)).flatten())
            .or_else(|| (!key.is_empty()).then(|| by_local.get(&key)).flatten())
            .or_else(|| email_local(&mail).and_then(|local| by_local.get(&local)));
        out.insert(*id, resolved.cloned().unwrap_or_else(|| trimmed.to_string()));
    }
    out
}

/// Resolves single-token contact usernames (e.g. `quannt39`) to full names using `users` and HR contacts.
pub(crate) async fn contact_display_names(
    db: &PgPool,
    cipher: &Cipher,
) -> ApiResult<HashMap<Uuid, String>> {
    let raw_users: Vec<(Uuid, String, String, String)> =
        sqlx::query_as("SELECT id, username, email, name FROM users").fetch_all(db).await?;
    let mut users = Vec::with_capacity(raw_users.len());
    for (id, username, email, enc_name) in raw_users {
        let name = cipher.decrypt_text(&format!("users.name:{id}"), &enc_name)?;
        users.push((username, email, name));
    }

    let raw_contacts: Vec<(Uuid, String, String, String, String)> =
        sqlx::query_as("SELECT id, kind, username, name, email FROM contacts")
            .fetch_all(db)
            .await?;
    let mut contacts = Vec::with_capacity(raw_contacts.len());
    for (id, kind, username, enc_name, enc_email) in raw_contacts {
        let name = cipher.decrypt_text(&format!("contacts.name:{id}"), &enc_name)?;
        let email = cipher.decrypt_text(&format!("contacts.email:{id}"), &enc_email)?;
        contacts.push((id, kind, username, name, email));
    }

    Ok(resolve_contact_names(&users, &contacts))
}

async fn contact_avatar_meta(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<AvatarMeta>> {
    may_edit(&user)?;
    let row: (bool, Option<Value>) = sqlx::query_as(
        "SELECT avatar_original IS NOT NULL, avatar_crop FROM contacts WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(AvatarMeta {
        has_avatar: row.0,
        crop: row
            .1
            .map(|v| {
                state
                    .cipher
                    .decrypt_json(&format!("contacts.avatar_crop:{id}"), &v)
                    .and_then(|v| serde_json::from_value(v).map_err(ApiError::internal))
            })
            .transpose()?,
    }))
}

async fn get_contact_avatar_original(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<impl IntoResponse> {
    may_edit(&user)?;
    let row: (Option<Vec<u8>>, Option<String>) =
        sqlx::query_as("SELECT avatar_original, avatar_mime FROM contacts WHERE id = $1")
            .bind(id)
            .fetch_one(&state.db)
            .await?;
    let bytes = row.0.ok_or(ApiError::NotFound)?;
    let bytes = state.cipher.decrypt(&format!("contacts.avatar_original:{id}"), &bytes)?;
    let mime = state
        .cipher
        .decrypt_opt(&format!("contacts.avatar_mime:{id}"), row.1.as_deref())?
        .unwrap_or_else(|| "image/png".into());
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "no-store".into())], bytes))
}

async fn get_contact_avatar(
    _user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<impl IntoResponse> {
    let bytes: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT avatar_cropped FROM contacts WHERE id = $1")
            .bind(id)
            .fetch_optional(&state.db)
            .await?
            .flatten();
    let bytes = state
        .cipher
        .decrypt(&format!("contacts.avatar_cropped:{id}"), &bytes.ok_or(ApiError::NotFound)?)?;
    let mime = detect_image_mime(&bytes, false).unwrap_or("image/png");
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=86400")], bytes))
}

async fn put_contact_avatar_original(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    bytes: Bytes,
) -> ApiResult<StatusCode> {
    may_edit(&user)?;
    if bytes.is_empty() || bytes.len() > MAX_AVATAR_ORIGINAL {
        return Err(ApiError::invalid("avatar", "Ảnh đại diện tối đa 5 MB."));
    }
    let mime = detect_image_mime(&bytes, false)
        .ok_or_else(|| ApiError::invalid("avatar", "Chỉ hỗ trợ ảnh PNG, JPG, WebP hoặc GIF."))?;
    let updated =
        sqlx::query("UPDATE contacts SET avatar_original = $2, avatar_mime = $3 WHERE id = $1")
            .bind(id)
            .bind(state.cipher.encrypt(&format!("contacts.avatar_original:{id}"), &bytes)?)
            .bind(state.cipher.encrypt_text(&format!("contacts.avatar_mime:{id}"), mime)?)
            .execute(&state.db)
            .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn put_contact_avatar_cropped(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(crop): Query<AvatarCrop>,
    bytes: Bytes,
) -> ApiResult<Json<i32>> {
    may_edit(&user)?;
    if bytes.is_empty() || bytes.len() > MAX_AVATAR_CROPPED {
        return Err(ApiError::invalid("avatar", "Ảnh cắt không hợp lệ."));
    }
    if detect_image_mime(&bytes, false).is_none() {
        return Err(ApiError::invalid("avatar", "Định dạng ảnh không hợp lệ."));
    }
    if !crop.zoom.is_finite()
        || !(1.0..=5.0).contains(&crop.zoom)
        || !crop.x.is_finite()
        || !crop.y.is_finite()
    {
        return Err(ApiError::invalid("avatar", "Thông số cắt ảnh không hợp lệ."));
    }
    let version: i32 = sqlx::query_scalar(
        "UPDATE contacts
         SET avatar_cropped = $2, avatar_crop = $3, avatar_version = avatar_version + 1
         WHERE id = $1
         RETURNING avatar_version",
    )
    .bind(id)
    .bind(state.cipher.encrypt(&format!("contacts.avatar_cropped:{id}"), &bytes)?)
    .bind(state.cipher.encrypt_json(&format!("contacts.avatar_crop:{id}"), &json!(crop))?)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(version))
}

async fn delete_contact_avatar(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    may_edit(&user)?;
    sqlx::query(
        "UPDATE contacts
         SET avatar_original = NULL, avatar_mime = NULL, avatar_cropped = NULL,
             avatar_crop = NULL, avatar_version = 0
         WHERE id = $1",
    )
    .bind(id)
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) struct CatalogAccountInfo {
    pub full_name: Option<String>,
    pub avatar_original: Option<Vec<u8>>,
    pub avatar_mime: Option<String>,
    pub avatar_cropped: Option<Vec<u8>>,
    pub avatar_crop: Option<Value>,
}

/// Finds a matching person contact in the catalog by email or username so a newly created
/// user account can automatically inherit their full name and avatar.
pub(crate) async fn find_contact_for_account(
    cipher: &Cipher,
    db: &mut PgConnection,
    username: &str,
    email: &str,
) -> ApiResult<Option<CatalogAccountInfo>> {
    type Row = (
        Uuid,
        String,
        String,
        String,
        Option<Vec<u8>>,
        Option<String>,
        Option<Vec<u8>>,
        Option<Value>,
        i32,
    );
    let email_lower = email.trim().to_ascii_lowercase();
    let user_lower = username.trim().to_ascii_lowercase();
    let email_idx =
        (!email_lower.is_empty()).then(|| cipher.index("contacts", "email", &email_lower));
    let candidates: Vec<Row> = sqlx::query_as(
        "SELECT id, username, name, email, avatar_original, avatar_mime, avatar_cropped, avatar_crop, avatar_version
         FROM contacts
         WHERE kind = 'person'
           AND (email_bidx = $1 OR lower(username) = $2)
         ORDER BY active DESC, (avatar_version > 0) DESC, id",
    )
    .bind(email_idx)
    .bind(&user_lower)
    .fetch_all(&mut *db)
    .await?;

    let mut matched: Option<Row> = None;
    for row in candidates {
        let dec_email = cipher.decrypt_text(&format!("contacts.email:{}", row.0), &row.3)?;
        let email_matches = !email_lower.is_empty() && dec_email.eq_ignore_ascii_case(&email_lower);
        let uname_matches = !user_lower.is_empty() && row.1.eq_ignore_ascii_case(&user_lower);
        if email_matches || uname_matches {
            matched = Some(row);
            break;
        }
    }
    let Some((id, _, enc_name, _, orig, mime, cropped, crop, avatar_version)) = matched else {
        return Ok(None);
    };
    let dec_name = cipher.decrypt_text(&format!("contacts.name:{id}"), &enc_name)?;
    let full_name = is_full_name(&dec_name).then(|| dec_name.trim().to_string());
    let (avatar_original, avatar_mime, avatar_cropped, avatar_crop) = if avatar_version > 0
        && let Some(c_bytes) = cropped
    {
        let dec_cropped = cipher.decrypt(&format!("contacts.avatar_cropped:{id}"), &c_bytes)?;
        let dec_orig = orig
            .map(|b| cipher.decrypt(&format!("contacts.avatar_original:{id}"), &b))
            .transpose()?;
        let dec_mime =
            cipher.decrypt_opt(&format!("contacts.avatar_mime:{id}"), mime.as_deref())?;
        let dec_crop = crop
            .map(|v| cipher.decrypt_json(&format!("contacts.avatar_crop:{id}"), &v))
            .transpose()?;
        (dec_orig, dec_mime, Some(dec_cropped), dec_crop)
    } else {
        (None, None, None, None)
    };
    Ok(Some(CatalogAccountInfo {
        full_name,
        avatar_original,
        avatar_mime,
        avatar_cropped,
        avatar_crop,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_username_contacts_to_full_names() {
        let c1 = Uuid::now_v7();
        let c2 = Uuid::now_v7();
        let c3 = Uuid::now_v7();
        let c4 = Uuid::now_v7();
        let users =
            vec![("quannt39".into(), "quannt39@example.com".into(), "Nguyễn Thanh Quân".into())];
        let contacts = vec![
            (c1, "person".into(), "".into(), "quannt39".into(), "".into()),
            (c2, "person".into(), "".into(), "phuongpt16".into(), "".into()),
            (
                c3,
                "person".into(),
                "phuongpt16".into(),
                "Phạm Thị Phương".into(),
                "phuongpt16@example.com".into(),
            ),
            (c4, "team".into(), "".into(), "InfraOps".into(), "".into()),
        ];
        let map = resolve_contact_names(&users, &contacts);
        assert_eq!(map.get(&c1).map(String::as_str), Some("Nguyễn Thanh Quân"));
        assert_eq!(map.get(&c2).map(String::as_str), Some("Phạm Thị Phương"));
        assert_eq!(map.get(&c3).map(String::as_str), Some("Phạm Thị Phương"));
        assert_eq!(map.get(&c4).map(String::as_str), Some("InfraOps"));
    }
}
