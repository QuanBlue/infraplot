use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    crud::{self, Edit, Table},
    directory::{CatalogKind, check_catalog, check_contact},
    error::{ApiError, ApiResult, Body, text},
    ipam::{self, AssignedIp, IpOwner},
    table,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers", get(list).post(create))
        .route("/servers/bulk", post(bulk))
        .route("/servers/{id}", get(read).patch(change))
        .route("/servers/{id}/review", post(review))
        .route("/servers/{id}/release-ips", post(release_ips))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum Environment {
    Production,
    Staging,
    Development,
    Test,
    Dr,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum ServerStatus {
    Planned,
    Active,
    Maintenance,
    Retired,
}

/// A server with every name resolved, as in the `server_rows` view.
#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ServerRow {
    id: Uuid,
    name: String,
    vmid: String,
    source_id: Uuid,
    source: String,
    project_id: Uuid,
    project: String,
    project_name: String,
    owner_id: Uuid,
    owner: String,
    bo_id: Uuid,
    bo: String,
    role_id: Uuid,
    role: String,
    location_id: Option<Uuid>,
    location: Option<String>,
    environment: Environment,
    status: ServerStatus,
    primary_ip: Option<String>,
    ips: String,
    ports: String,
    os: String,
    cpu: Option<i32>,
    ram_gb: Option<i32>,
    disk_gb: Option<i32>,
    access: String,
    note: String,
    reviewed_at: DateTime<Utc>,
    review_months: i32,
    review_due: DateTime<Utc>,
    created_at: DateTime<Utc>,
    version: i32,
    updated_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum Protocol {
    Tcp,
    Udp,
}

#[derive(Clone, Debug, Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Port {
    pub port: i32,
    pub protocol: Protocol,
    pub service: String,
    /// Who may connect, in the team's own words.
    #[serde(default)]
    #[ts(as = "String")]
    pub allowed_from: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Dependency {
    pub server_id: Uuid,
    pub note: String,
}

/// The other end of a dependency. The name is missing when the user may not see it.
#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct LinkedServer {
    server_id: Uuid,
    name: Option<String>,
    primary_ip: Option<String>,
    note: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ServerDetail {
    server: ServerRow,
    ips: Vec<AssignedIp>,
    ports: Vec<Port>,
    depends_on: Vec<LinkedServer>,
    used_by: Vec<LinkedServer>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ServerInput {
    pub name: String,
    pub vmid: String,
    pub source_id: Uuid,
    pub project_id: Uuid,
    pub owner_id: Uuid,
    pub bo_id: Uuid,
    pub role_id: Uuid,
    pub location_id: Option<Uuid>,
    pub environment: Environment,
    pub status: ServerStatus,
    pub os: String,
    pub cpu: Option<i32>,
    pub ram_gb: Option<i32>,
    pub disk_gb: Option<i32>,
    pub access: String,
    pub note: String,
    #[serde(default = "default_review_months")]
    pub review_months: i32,
    #[serde(skip_serializing)]
    pub ips: Vec<AssignedIp>,
    #[serde(skip_serializing)]
    pub ports: Vec<Port>,
    #[serde(skip_serializing)]
    pub depends_on: Vec<Dependency>,
}

pub fn default_review_months() -> i32 {
    3
}

const TABLE: Table = table!(
    "server",
    "servers",
    "name, vmid, source_id, project_id, owner_id, bo_id, role_id, location_id, environment,
     status, os, cpu, ram_gb, disk_gb, access, note, review_months",
    "",
    ("vmid", "VMID này đã có trong cùng nguồn.")
);

impl ServerInput {
    fn clean(&mut self) -> ApiResult<()> {
        self.name = text("name", &self.name, 1, 200)?;
        self.vmid = text("vmid", &self.vmid, 0, 200)?;
        self.os = text("os", &self.os, 0, 200)?;
        self.access = text("access", &self.access, 0, 5000)?;
        self.note = text("note", &self.note, 0, 5000)?;
        for (field, value) in
            [("cpu", self.cpu), ("ram_gb", self.ram_gb), ("disk_gb", self.disk_gb)]
        {
            if value.is_some_and(|n| n < 1) {
                return Err(ApiError::invalid(field, "Phải lớn hơn 0."));
            }
        }
        let primaries = self.ips.iter().filter(|ip| ip.is_primary).count();
        if primaries > 1 || (primaries == 0 && self.status != ServerStatus::Retired) {
            return Err(ApiError::invalid("ips", "Server cần đúng một IP chính."));
        }
        if !(1..=24).contains(&self.review_months) {
            let message = "Chu kỳ rà soát từ 1 đến 24 tháng.";
            return Err(ApiError::invalid("review_months", message));
        }
        for port in &mut self.ports {
            if !(1..=65535).contains(&port.port) {
                return Err(ApiError::invalid("ports", format!("Port {} không đúng.", port.port)));
            }
            port.service = text("ports", &port.service, 0, 200)?;
            port.allowed_from = text("ports", &port.allowed_from, 0, 200)?;
        }
        let mut seen: Vec<_> = self.ports.iter().map(|p| (p.port, p.protocol as u8)).collect();
        seen.sort_unstable();
        if let Some(pair) = seen.windows(2).find(|pair| pair[0] == pair[1]) {
            return Err(ApiError::invalid("ports", format!("Port {} bị nhập hai lần.", pair[0].0)));
        }
        Ok(())
    }
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<ServerRow>>> {
    let servers = sqlx::query_as(
        "SELECT * FROM server_rows
         WHERE $1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)
         ORDER BY lower(name), id",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(servers))
}

/// Fails with "not found" when the user may not see the server.
pub async fn require_visible(db: &mut PgConnection, user: &User, id: Uuid) -> ApiResult<()> {
    sqlx::query(
        "SELECT 1 FROM servers WHERE id = $3
         AND ($1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(id)
    .fetch_one(db)
    .await?;
    Ok(())
}

async fn detail(db: &mut PgConnection, user: &User, id: Uuid) -> ApiResult<ServerDetail> {
    require_visible(db, user, id).await?;
    let server = sqlx::query_as("SELECT * FROM server_rows WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    let ports = sqlx::query_as(
        "SELECT port, protocol, service, allowed_from FROM server_ports WHERE server_id = $1
         ORDER BY port, protocol",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    let mut linked = Vec::new();
    for sql in [
        "SELECT d.depends_on_id AS server_id, d.note, s.name, s.primary_ip
         FROM server_dependencies d LEFT JOIN server_rows s ON s.id = d.depends_on_id
            AND ($1 OR s.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
         WHERE d.server_id = $3 ORDER BY lower(s.name)",
        "SELECT d.server_id, d.note, s.name, s.primary_ip
         FROM server_dependencies d LEFT JOIN server_rows s ON s.id = d.server_id
            AND ($1 OR s.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
         WHERE d.depends_on_id = $3 ORDER BY lower(s.name)",
    ] {
        let rows: Vec<LinkedServer> = sqlx::query_as(sql)
            .bind(user.sees_all_projects())
            .bind(user.id)
            .bind(id)
            .fetch_all(&mut *db)
            .await?;
        linked.push(rows);
    }
    let used_by = linked.pop().unwrap_or_default();
    let depends_on = linked.pop().unwrap_or_default();
    let ips = ipam::assigned(db, IpOwner::Server(id)).await?;
    Ok(ServerDetail { server, ips, ports, depends_on, used_by })
}

async fn read(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<ServerDetail>> {
    Ok(Json(detail(&mut *state.db.acquire().await?, &user, id).await?))
}

/// What the audit log keeps about a server.
async fn snapshot(db: &mut PgConnection, id: Uuid) -> ApiResult<Value> {
    Ok(sqlx::query_scalar(
        "SELECT to_jsonb(r) || jsonb_build_object('depends_on', ARRAY(
            SELECT s.name FROM server_dependencies d JOIN servers s ON s.id = d.depends_on_id
            WHERE d.server_id = r.id ORDER BY s.name))
         FROM server_rows r WHERE id = $1",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

/// Creates a server, or changes the one given with its version. All or nothing when the
/// caller uses a transaction.
pub async fn save(
    db: &mut PgConnection,
    user: &User,
    existing: Option<(Uuid, i32)>,
    mut input: ServerInput,
) -> ApiResult<Uuid> {
    user.require(Permission::ServersEdit)?;
    input.clean()?;
    let before = match existing {
        Some((id, version)) => {
            require_visible(db, user, id).await?;
            crud::lock(db, &TABLE, id, version).await?;
            Some(snapshot(db, id).await?)
        }
        None => None,
    };

    // Moving a server needs access to the target project as well.
    let project: Option<bool> = sqlx::query_scalar(
        "SELECT archived FROM projects WHERE id = $3
         AND ($1 OR id IN (SELECT project_id FROM project_members WHERE user_id = $2))",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(input.project_id)
    .fetch_optional(&mut *db)
    .await?;
    let moved = before.as_ref().is_none_or(|b| b["project_id"] != json!(input.project_id));
    match project {
        None => return Err(ApiError::invalid("project_id", "Hãy chọn một dự án.")),
        Some(true) if moved => {
            return Err(ApiError::invalid("project_id", "Dự án này đã được lưu trữ."));
        }
        Some(_) => {}
    }
    check_catalog(db, "source_id", CatalogKind::Source, input.source_id).await?;
    check_catalog(db, "role_id", CatalogKind::ServerRole, input.role_id).await?;
    if let Some(location) = input.location_id {
        check_catalog(db, "location_id", CatalogKind::Location, location).await?;
    }
    check_contact(db, "owner_id", input.owner_id).await?;
    check_contact(db, "bo_id", input.bo_id).await?;
    if input.vmid.is_empty() {
        let cloud: bool = sqlx::query_scalar("SELECT cloud FROM catalog WHERE id = $1")
            .bind(input.source_id)
            .fetch_one(&mut *db)
            .await?;
        if cloud {
            return Err(ApiError::invalid("vmid", "Server cloud cần có VMID."));
        }
    }

    let id = match existing {
        Some((id, _)) => {
            crud::update(db, &TABLE, id, &input).await?;
            sqlx::query("UPDATE servers SET updated_at = now() WHERE id = $1")
                .bind(id)
                .execute(&mut *db)
                .await?;
            id
        }
        None => {
            let id = Uuid::now_v7();
            crud::insert(db, &TABLE, id, &input).await?;
            id
        }
    };
    ipam::assign(db, user, IpOwner::Server(id), &input.ips).await?;

    sqlx::query("DELETE FROM server_ports WHERE server_id = $1").bind(id).execute(&mut *db).await?;
    for port in &input.ports {
        sqlx::query(
            "INSERT INTO server_ports (server_id, port, protocol, service, allowed_from)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(port.port)
        .bind(port.protocol)
        .bind(&port.service)
        .bind(&port.allowed_from)
        .execute(&mut *db)
        .await?;
    }

    let known: Vec<Uuid> = sqlx::query_scalar(
        "DELETE FROM server_dependencies WHERE server_id = $1 RETURNING depends_on_id",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    for dependency in &input.depends_on {
        let target = dependency.server_id;
        if target == id {
            return Err(ApiError::invalid("depends_on", "Server không thể phụ thuộc chính nó."));
        }
        // Links to servers the user cannot see may stay, but not be added.
        if !known.contains(&target) && require_visible(db, user, target).await.is_err() {
            return Err(ApiError::invalid("depends_on", "Không tìm thấy server phụ thuộc."));
        }
        sqlx::query(
            "INSERT INTO server_dependencies (server_id, depends_on_id, note) VALUES ($1, $2, $3)
             ON CONFLICT (server_id, depends_on_id) DO UPDATE SET note = excluded.note",
        )
        .bind(id)
        .bind(target)
        .bind(text("depends_on", &dependency.note, 0, 1000)?)
        .execute(&mut *db)
        .await?;
    }

    let after = snapshot(db, id).await?;
    let (action, detail) = match before {
        Some(before) => ("update", json!({ "before": before, "after": after })),
        None => ("create", after),
    };
    audit::record(db, Some(user), action, "server", id, detail).await?;
    Ok(id)
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<ServerInput>,
) -> ApiResult<(StatusCode, Json<ServerDetail>)> {
    let mut tx = state.db.begin().await?;
    let id = save(&mut tx, &user, None, input).await?;
    let created = detail(&mut tx, &user, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn change(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<Edit<ServerInput>>,
) -> ApiResult<Json<ServerDetail>> {
    let mut tx = state.db.begin().await?;
    save(&mut tx, &user, Some((id, input.version)), input.data).await?;
    let changed = detail(&mut tx, &user, id).await?;
    tx.commit().await?;
    Ok(Json(changed))
}

/// Records that someone checked the data and found it correct.
async fn review(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require(Permission::ServersEdit)?;
    let mut tx = state.db.begin().await?;
    require_visible(&mut tx, &user, id).await?;
    let name: String =
        sqlx::query_scalar("UPDATE servers SET reviewed_at = now() WHERE id = $1 RETURNING name")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    audit::record(&mut tx, Some(&user), "review", "server", id, json!({ "name": name })).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Frees the addresses of a retired server so they can be used again.
async fn release_ips(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require(Permission::ServersEdit)?;
    let mut tx = state.db.begin().await?;
    require_visible(&mut tx, &user, id).await?;
    let status: ServerStatus =
        sqlx::query_scalar("SELECT status FROM servers WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if status != ServerStatus::Retired {
        return Err(ApiError::invalid("status", "Chỉ thu hồi IP của server đã ngừng dùng."));
    }
    let released: Vec<String> =
        sqlx::query_scalar("DELETE FROM ip_addresses WHERE server_id = $1 RETURNING host(address)")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    let detail = json!({ "released": released });
    audit::record(&mut tx, Some(&user), "release_ips", "server", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The same change for several servers. Missing fields stay as they are.
#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts", optional_fields)]
pub struct BulkChange {
    ids: Vec<Uuid>,
    owner_id: Option<Uuid>,
    bo_id: Option<Uuid>,
    environment: Option<Environment>,
    status: Option<ServerStatus>,
}

async fn bulk(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<BulkChange>,
) -> ApiResult<StatusCode> {
    user.require(Permission::ServersEdit)?;
    let mut tx = state.db.begin().await?;
    for (field, contact) in [("owner_id", input.owner_id), ("bo_id", input.bo_id)] {
        if let Some(contact) = contact {
            check_contact(&mut tx, field, contact).await?;
        }
    }
    let mut ids = input.ids.clone();
    // A fixed order keeps two simultaneous bulk changes from blocking each other forever.
    ids.sort_unstable();
    ids.dedup();
    for id in ids {
        require_visible(&mut tx, &user, id).await?;
        sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR UPDATE")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        let before = snapshot(&mut tx, id).await?;
        if input.status.is_some_and(|s| s != ServerStatus::Retired)
            && before["primary_ip"].is_null()
        {
            let message = format!("Server {} chưa có IP chính.", before["name"]);
            return Err(ApiError::invalid("status", message));
        }
        sqlx::query(
            "UPDATE servers SET owner_id = coalesce($2, owner_id), bo_id = coalesce($3, bo_id),
                    environment = coalesce($4, environment), status = coalesce($5, status),
                    version = version + 1, updated_at = now()
             WHERE id = $1",
        )
        .bind(id)
        .bind(input.owner_id)
        .bind(input.bo_id)
        .bind(input.environment)
        .bind(input.status)
        .execute(&mut *tx)
        .await?;
        let detail = json!({ "before": before, "after": snapshot(&mut tx, id).await? });
        audit::record(&mut tx, Some(&user), "update", "server", id, detail).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
