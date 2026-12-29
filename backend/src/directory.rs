//! Contacts and the short lists used by servers and assets.

use axum::Router;
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    auth::{Permission, User},
    crud::{self, Resource, Table},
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
