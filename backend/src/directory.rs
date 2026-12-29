//! Contacts and the short lists used by servers and assets.

use axum::Router;
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use std::collections::HashMap;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    auth::{Permission, User},
    crud::{self, Resource, Table},
    crypto::Cipher,
    error::{ApiError, ApiResult, text},
    table,
};

pub fn routes() -> Router<AppState> {
    crud::routes::<Contact>("/contacts").merge(crud::routes::<CatalogItem>("/catalog"))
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
    pub name: String,
    pub email: String,
    pub phone: String,
    pub department: String,
    pub active: bool,
}

impl Resource for Contact {
    const TABLE: Table = table!(
        "contact",
        "contacts",
        "kind, employee_code, name, email, phone, department, active, name_email_bidx, name_bidx, email_bidx",
        "SELECT to_jsonb(t) FROM contacts t",
        ("name", "Đã có người hoặc nhóm này với cùng email.")
    );
    fn may_view(user: &User) -> ApiResult<()> {
        may_view(user)
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        may_edit(user)
    }
    fn clean(&mut self) -> ApiResult<()> {
        self.employee_code = text("employee_code", &self.employee_code, 0, 40)?;
        self.name = text("name", &self.name, 1, 200)?;
        self.email = text("email", &self.email, 0, 254)?.to_lowercase();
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

fn email_local(email: &str) -> Option<String> {
    let (local, domain) = email.trim().split_once('@')?;
    if local.is_empty() || domain.is_empty() {
        return None;
    }
    Some(local.to_ascii_lowercase())
}

fn resolve_contact_names(
    users: &[(String, String, String)],
    contacts: &[(Uuid, String, String, String)],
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

    for (_, kind, name, email) in contacts {
        if kind != "person" || !is_full_name(name) {
            continue;
        }
        let full = name.trim();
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
    for (id, kind, name, email) in contacts {
        let trimmed = name.trim();
        if kind == "team" || is_full_name(trimmed) {
            out.insert(*id, trimmed.to_string());
            continue;
        }
        let mail = email.trim().to_ascii_lowercase();
        let key = trimmed.to_ascii_lowercase();
        let resolved = (!mail.is_empty())
            .then(|| by_email.get(&mail))
            .flatten()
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

    let raw_contacts: Vec<(Uuid, String, String, String)> =
        sqlx::query_as("SELECT id, kind, name, email FROM contacts").fetch_all(db).await?;
    let mut contacts = Vec::with_capacity(raw_contacts.len());
    for (id, kind, enc_name, enc_email) in raw_contacts {
        let name = cipher.decrypt_text(&format!("contacts.name:{id}"), &enc_name)?;
        let email = cipher.decrypt_text(&format!("contacts.email:{id}"), &enc_email)?;
        contacts.push((id, kind, name, email));
    }

    Ok(resolve_contact_names(&users, &contacts))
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
            (c1, "person".into(), "quannt39".into(), "".into()),
            (c2, "person".into(), "phuongpt16".into(), "".into()),
            (c3, "person".into(), "Phạm Thị Phương".into(), "phuongpt16@example.com".into()),
            (c4, "team".into(), "InfraOps".into(), "".into()),
        ];
        let map = resolve_contact_names(&users, &contacts);
        assert_eq!(map.get(&c1).map(String::as_str), Some("Nguyễn Thanh Quân"));
        assert_eq!(map.get(&c2).map(String::as_str), Some("Phạm Thị Phương"));
        assert_eq!(map.get(&c3).map(String::as_str), Some("Phạm Thị Phương"));
        assert_eq!(map.get(&c4).map(String::as_str), Some("InfraOps"));
    }
}
