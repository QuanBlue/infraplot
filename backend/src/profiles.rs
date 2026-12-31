//! Directory profiles. Permission to see a person does not grant access to their resources.
use crate::{
    AppState,
    assets::AssetStatus,
    auth::{Permission, ProjectRole, Role, User},
    directory::{Contact, ContactKind},
    error::{ApiError, ApiResult},
    servers::{Environment, ServerStatus},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use uuid::Uuid;

pub fn routes() -> Router<AppState> {
    Router::new().route("/profiles/{kind}/{id}", get(profile))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Target {
    User,
    Contact,
}

#[derive(Deserialize)]
struct Options {
    project_id: Option<Uuid>,
    #[serde(default)]
    include_related: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
struct Profile {
    user_id: Option<Uuid>,
    username: Option<String>,
    #[ts(optional)]
    account: Option<String>,
    name: String,
    email: String,
    role: Option<Role>,
    active: bool,
    avatar_version: i32,
    contact_id: Option<Uuid>,
    contact_avatar_version: i32,
    contact_kind: Option<ContactKind>,
    department: String,
    phone: String,
    employee_code: String,
    project_role: Option<ProjectRole>,
    can_view_assets: bool,
    projects: Vec<ProfileProject>,
    servers: Vec<ProfileServer>,
    assets: Vec<ProfileAsset>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
struct ProfileProject {
    id: Uuid,
    code: String,
    name: String,
    archived: bool,
    member_role: Option<ProjectRole>,
    contact_roles: Vec<String>,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
struct ProfileServer {
    id: Uuid,
    name: String,
    project_id: Uuid,
    project_code: String,
    project_name: String,
    environment: Environment,
    status: ServerStatus,
    primary_ip: Option<String>,
    relation: String,
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
struct ProfileAsset {
    id: Uuid,
    tag: String,
    asset_type: String,
    model: String,
    serial: String,
    status: AssetStatus,
}

#[derive(sqlx::FromRow)]
struct Account {
    id: Uuid,
    username: String,
    name: String,
    email: String,
    role: Role,
    active: bool,
    avatar_version: i32,
}

async fn contacts(
    state: &AppState,
    id: Option<Uuid>,
    email: &str,
    username: &str,
) -> ApiResult<Vec<(Uuid, Contact)>> {
    let rows: Vec<(Uuid, Value)> = sqlx::query_as(
        "SELECT id, to_jsonb(r) FROM (
            SELECT id, kind, employee_code, username, name, email, phone, department, active, avatar_version, version
            FROM contacts
            WHERE id=$1 OR email_bidx=$2 OR ($3 <> '' AND lower(username)=lower($3))
            ORDER BY kind, active DESC, (avatar_version > 0) DESC, id
         ) r",
    )
    .bind(id)
    .bind((!email.is_empty()).then(|| state.cipher.index("contacts", "email", email)))
    .bind(username)
    .fetch_all(&state.db)
    .await?;
    let mut matches = vec![];
    for (key, row) in rows {
        let contact: Contact = state.cipher.decode("contacts", row)?;
        // The blind index only selects candidates.
        if Some(key) == id
            || (!email.is_empty() && contact.email.eq_ignore_ascii_case(email))
            || (!username.is_empty() && contact.username.eq_ignore_ascii_case(username))
        {
            matches.push((key, contact));
        }
    }
    Ok(matches)
}

async fn profile(
    viewer: User,
    State(state): State<AppState>,
    Path((kind, id)): Path<(Target, Uuid)>,
    Query(options): Query<Options>,
) -> ApiResult<Json<Profile>> {
    let mut matches = vec![];
    let (account_id, email, username) = match kind {
        Target::User => (Some(id), None, None),
        Target::Contact => {
            matches = contacts(&state, Some(id), "", "").await?;
            let (_, c) = matches.first().ok_or(ApiError::NotFound)?;
            match c.kind {
                ContactKind::Team => (None, None, None),
                ContactKind::Person if c.email.trim().is_empty() => {
                    let uname = if !c.username.trim().is_empty() {
                        c.username.trim().to_lowercase()
                    } else {
                        crate::directory::legacy_login_name(&c.name).to_lowercase()
                    };
                    (None, None, Some(uname))
                }
                ContactKind::Person => (
                    None,
                    Some(c.email.clone()),
                    (!c.username.trim().is_empty()).then(|| c.username.trim().to_lowercase()),
                ),
            }
        }
    };
    let account = sqlx::query_as::<_, Account>(
        "SELECT id,username,name,email,role,active,avatar_version FROM users
         WHERE id=$1 OR ($2 <> '' AND lower(email)=lower($2)) OR ($3 <> '' AND username=$3)
         ORDER BY (id=$1) DESC NULLS LAST, (lower(email)=lower($2)) DESC NULLS LAST, id
         LIMIT 1",
    )
    .bind(account_id)
    .bind(email)
    .bind(username)
    .fetch_optional(&state.db)
    .await?;
    let user = account.as_ref();
    if let Target::User = kind {
        let u = user.ok_or(ApiError::NotFound)?;
        matches = contacts(&state, None, &u.email, &u.username).await?;
    }
    let user_id = user.map(|u| u.id);
    let ids: Vec<_> = matches.iter().map(|(id, _)| *id).collect();
    let own = user_id == Some(viewer.id);
    let all = viewer.sees_all_projects();
    let can_view_assets = own || viewer.can(Permission::AssetsView);
    if !can_view_assets
        && !all
        && viewer.require_admin().is_err()
        && !viewer.can(Permission::VulnerabilitiesView)
    {
        let shared: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM project_members v JOIN projects p ON p.id=v.project_id
             WHERE p.deleted_at IS NULL AND v.user_id=$1 AND (
               EXISTS(SELECT FROM project_members m WHERE m.project_id=p.id AND m.user_id=$2)
               OR ARRAY[p.owner_id,p.pm_id,p.bo_id,p.app_bo_id,p.deploy_dev_id,p.project_dev_id] && $3::uuid[]
               OR EXISTS(SELECT FROM servers s WHERE s.project_id=p.id AND (s.owner_id=ANY($3) OR s.bo_id=ANY($3)))))",
        )
        .bind(viewer.id)
        .bind(user_id)
        .bind(&ids)
        .fetch_one(&state.db)
        .await?;
        if !shared {
            return Err(ApiError::NotFound);
        }
    }
    let project_role = if let (Some(pid), Some(uid)) = (options.project_id, user_id) {
        sqlx::query_scalar(
            "SELECT role FROM project_members WHERE project_id=$1 AND user_id=$2
            AND ($3 OR EXISTS(SELECT FROM project_members WHERE project_id=$1 AND user_id=$4))",
        )
        .bind(pid)
        .bind(uid)
        .bind(all)
        .bind(viewer.id)
        .fetch_optional(&state.db)
        .await?
    } else {
        None
    };
    let contact = matches.into_iter().next().map(|(_, c)| c);
    let user_name = match user {
        Some(u) => Some(state.cipher.decrypt_text(&format!("users.name:{}", u.id), &u.name)?),
        None => None,
    };
    let (name, active) = match (&kind, user, &contact) {
        (Target::User, Some(u), _) => (user_name.unwrap_or_default(), u.active),
        (_, _, Some(c)) => {
            let mut display = c.name.clone();
            if c.kind == ContactKind::Person && !crate::directory::is_full_name(&display) {
                if let Some(full) = user_name.as_deref().filter(|n| !n.trim().is_empty()) {
                    display = full.trim().to_string();
                } else if let Some(cid) = ids.first() {
                    let names =
                        crate::directory::contact_display_names(&state.db, &state.cipher).await?;
                    if let Some(full) = names.get(cid) {
                        display = full.clone();
                    }
                }
            }
            (display, user.map_or(c.active, |u| u.active))
        }
        _ => return Err(ApiError::NotFound),
    };
    let mut result = Profile {
        user_id,
        username: user.map(|u| u.username.clone()),
        account: match (&kind, &contact) {
            (Target::Contact, Some(c)) => crate::directory::contact_account(
                c.kind,
                &c.username,
                user.map(|u| u.username.as_str()),
                &c.email,
            ),
            _ => user.map(|u| u.username.clone()),
        },
        role: user.map(|u| u.role),
        active,
        name,
        email: contact
            .as_ref()
            .filter(|c| !c.email.is_empty())
            .map(|c| c.email.clone())
            .or_else(|| user.map(|u| u.email.clone()))
            .unwrap_or_default(),
        avatar_version: user.map_or(0, |u| u.avatar_version),
        contact_id: ids.first().copied(),
        contact_avatar_version: contact.as_ref().map_or(0, |c| c.avatar_version),
        contact_kind: contact.as_ref().map(|c| c.kind),
        employee_code: contact.as_ref().map(|c| c.employee_code.clone()).unwrap_or_default(),
        department: contact.as_ref().map(|c| c.department.clone()).unwrap_or_default(),
        phone: contact.map(|c| c.phone).unwrap_or_default(),
        project_role,
        can_view_assets,
        projects: vec![],
        servers: vec![],
        assets: vec![],
    };
    if options.include_related {
        result.load_related(&state, &viewer, &ids).await?;
    }
    Ok(Json(result))
}

impl Profile {
    async fn load_related(
        &mut self,
        state: &AppState,
        viewer: &User,
        ids: &[Uuid],
    ) -> ApiResult<()> {
        let projects = sqlx::query_scalar(
            "SELECT to_jsonb(r) FROM (SELECT p.id,p.code,p.name,p.archived,m.role AS member_role,
              array_remove(ARRAY[CASE WHEN p.owner_id=ANY($1) THEN 'owner' END,
                CASE WHEN p.pm_id=ANY($1) THEN 'pm' END,CASE WHEN p.bo_id=ANY($1) THEN 'infra_bo' END,
                CASE WHEN p.app_bo_id=ANY($1) THEN 'app_bo' END,
                CASE WHEN p.deploy_dev_id=ANY($1) THEN 'deploy_dev' END,
                CASE WHEN p.project_dev_id=ANY($1) THEN 'project_dev' END],NULL) AS contact_roles
             FROM projects p LEFT JOIN project_members m ON m.project_id=p.id AND m.user_id=$2
             WHERE p.deleted_at IS NULL
             AND ($3 OR EXISTS(SELECT FROM project_members WHERE project_id=p.id AND user_id=$4))
             AND (m.user_id IS NOT NULL OR ARRAY[p.owner_id,p.pm_id,p.bo_id,p.app_bo_id,p.deploy_dev_id,p.project_dev_id] && $1::uuid[])) r",
        )
        .bind(ids)
        .bind(self.user_id)
        .bind(viewer.sees_all_projects())
        .bind(viewer.id)
        .fetch_all(&state.db)
        .await?;
        self.projects = state.cipher.decode_all("projects", projects)?;
        self.projects.sort_by_key(|p| p.code.to_lowercase());
        if ids.is_empty() {
            return Ok(());
        }
        let servers = sqlx::query_scalar(
            "SELECT to_jsonb(r) FROM (SELECT id,name,project_id,project AS project_code,project_name,environment,status,primary_ip,
              CASE WHEN owner_id=ANY($1) AND bo_id=ANY($1) THEN 'both'
                   WHEN owner_id=ANY($1) THEN 'owner' ELSE 'bo' END AS relation
             FROM server_rows s WHERE status<>'retired' AND (owner_id=ANY($1) OR bo_id=ANY($1))
             AND ($2 OR EXISTS(SELECT FROM project_members WHERE project_id=s.project_id AND user_id=$3))) r",
        )
        .bind(ids)
        .bind(viewer.sees_all_projects())
        .bind(viewer.id)
        .fetch_all(&state.db)
        .await?;
        self.servers = state.cipher.decode_all("servers", servers)?;
        self.servers.sort_by_key(|s| s.name.to_lowercase());
        if self.can_view_assets {
            let assets = sqlx::query_scalar(
                "SELECT to_jsonb(r) FROM (SELECT id,tag,type_id,type AS asset_type,model,serial,status
                FROM asset_rows WHERE holder_id=ANY($1)) r",
            )
            .bind(ids)
            .fetch_all(&state.db)
            .await?;
            self.assets = state.cipher.decode_all("assets", assets)?;
            self.assets.sort_by_key(|a| a.tag.to_lowercase());
        }
        Ok(())
    }
}
