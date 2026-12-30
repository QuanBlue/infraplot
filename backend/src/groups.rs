//! Permission groups: extra permissions for chosen people.

use axum::{
    Router,
    extract::{Path, State},
    http::StatusCode,
    routing::put,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    crud::{self, Resource, Table},
    error::{ApiError, ApiResult, Body, text},
    projects::MemberList,
    table,
};

pub fn routes() -> Router<AppState> {
    crud::routes::<Group>("/groups").route("/groups/{id}/members", put(set_members))
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Group {
    name: String,
    permissions: Vec<Permission>,
}

impl Resource for Group {
    const TABLE: Table = table!(
        "permission_group",
        "permission_groups",
        "name, permissions, name_bidx",
        "SELECT to_jsonb(g) || jsonb_build_object('user_ids', ARRAY(
            SELECT user_id FROM permission_group_members m WHERE m.group_id = g.id))
         FROM permission_groups g",
        ("name", "Tên nhóm quyền này đã tồn tại.")
    );
    fn may_view(user: &User) -> ApiResult<()> {
        user.require_admin()
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        user.require_super_admin()
    }
    fn clean(&mut self) -> ApiResult<()> {
        if self
            .permissions
            .iter()
            .any(|p| matches!(p, Permission::SecretsView | Permission::SecretsEdit))
        {
            return Err(ApiError::invalid(
                "permissions",
                "Quyền xem/sửa thông tin đăng nhập server chỉ áp dụng cho Super Admin, Admin Dự án, Owner và BO.",
            ));
        }
        self.name = text("name", &self.name, 1, 100)?;
        Ok(())
    }
}

async fn set_members(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<MemberList>,
) -> ApiResult<StatusCode> {
    user.require_super_admin()?;
    let mut tx = state.db.begin().await?;
    let name: String =
        sqlx::query_scalar("SELECT name FROM permission_groups WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    sqlx::query("DELETE FROM permission_group_members WHERE group_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let members: Vec<Uuid> = sqlx::query_scalar(
        "INSERT INTO permission_group_members (group_id, user_id)
         SELECT $1, id FROM users WHERE id = ANY($2) RETURNING user_id",
    )
    .bind(id)
    .bind(&input.user_ids)
    .fetch_all(&mut *tx)
    .await?;
    let name = state.cipher.decrypt_text(&format!("permission_groups.name:{id}"), &name)?;
    let detail = json!({ "name": name, "members": members });
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "set_members",
        "permission_group",
        id,
        detail,
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
