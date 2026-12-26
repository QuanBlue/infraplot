use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch, post},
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
        .route("/servers/{id}/group", patch(assign_group))
        .route("/servers/{id}/review", post(review))
        .route("/servers/{id}/release-ips", post(release_ips))
        .route("/projects/{project_id}/server-groups", get(list_groups).post(create_group))
        .route("/server-groups/{id}", patch(update_group).delete(delete_group))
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
#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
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
    bandwidth: String,
    zone: String,
    gpu: Option<i32>,
    gpu_ram_gb: Option<i32>,
    vip_ip: String,
    vpc_id: Option<Uuid>,
    vpc_name: Option<String>,
    security_group_ids: Vec<Uuid>,
    server_group_id: Option<Uuid>,
    server_group_name: Option<String>,
    server_group_icon: Option<String>,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum DiskKind {
    Local,
    Hdd,
    Ssd,
    San,
    Ceph,
    Nas,
    Nvme,
    Other,
}

fn default_disk_kind() -> DiskKind {
    DiskKind::Local
}

#[derive(Clone, Debug, Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ServerDisk {
    #[serde(default)]
    pub disk_id: String,
    #[serde(default)]
    pub partition: String,
    pub size_gb: Option<i32>,
    #[serde(default = "default_disk_kind")]
    pub kind: DiskKind,
    #[serde(default)]
    pub note: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ServerDetail {
    server: ServerRow,
    ips: Vec<AssignedIp>,
    ports: Vec<Port>,
    disks: Vec<ServerDisk>,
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
    #[serde(default)]
    pub bandwidth: String,
    #[serde(default)]
    pub zone: String,
    #[serde(default)]
    pub gpu: Option<i32>,
    #[serde(default)]
    pub gpu_ram_gb: Option<i32>,
    #[serde(default)]
    pub vip_ip: String,
    #[serde(default)]
    pub vpc_id: Option<Uuid>,
    #[serde(default)]
    pub security_group_ids: Vec<Uuid>,
    #[serde(default)]
    pub server_group_id: Option<Uuid>,
    pub access: String,
    pub note: String,
    #[serde(default = "default_review_months")]
    pub review_months: i32,
    #[serde(skip_serializing)]
    pub ips: Vec<AssignedIp>,
    #[serde(skip_serializing)]
    pub ports: Vec<Port>,
    #[serde(default, skip_serializing)]
    pub disks: Vec<ServerDisk>,
    #[serde(skip_serializing)]
    pub depends_on: Vec<Dependency>,
}

pub fn default_review_months() -> i32 {
    3
}

const TABLE: Table = table!(
    "server",
    "servers",
    "name, vmid, vmid_bidx, source_id, project_id, owner_id, bo_id, role_id, location_id, environment,
     status, os, cpu, ram_gb, disk_gb, bandwidth, vip_ip, vpc_id, security_group_ids, server_group_id, access, note, review_months, zone, gpu, gpu_ram_gb",
    "",
    ("vmid", "VMID này đã có trong cùng nguồn.")
);

impl ServerInput {
    fn clean(&mut self) -> ApiResult<()> {
        for (field, count, limit) in [
            ("ips", self.ips.len(), 64),
            ("disks", self.disks.len(), 64),
            ("ports", self.ports.len(), 256),
            ("depends_on", self.depends_on.len(), 200),
        ] {
            if count > limit {
                return Err(ApiError::invalid(field, format!("Tối đa {limit} mục.")));
            }
        }
        self.name = text("name", &self.name, 1, 200)?;
        self.vmid = text("vmid", &self.vmid, 0, 200)?;
        self.os = text("os", &self.os, 0, 200)?;
        self.bandwidth = text("bandwidth", &self.bandwidth, 0, 100)?;
        self.zone = text("zone", &self.zone, 0, 100)?;
        self.vip_ip = text("vip_ip", &self.vip_ip, 0, 200)?;
        if !self.vip_ip.is_empty() {
            let mut normalized = Vec::new();
            for part in self.vip_ip.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                normalized.push(ipam::parse_ip("vip_ip", part)?.to_string());
            }
            self.vip_ip = normalized.join(", ");
        }
        self.access = text("access", &self.access, 0, 5000)?;
        self.note = text("note", &self.note, 0, 5000)?;
        for (field, value) in [
            ("cpu", self.cpu),
            ("ram_gb", self.ram_gb),
            ("disk_gb", self.disk_gb),
            ("gpu", self.gpu),
            ("gpu_ram_gb", self.gpu_ram_gb),
        ] {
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
        for disk in &mut self.disks {
            disk.disk_id = text("disks", &disk.disk_id, 0, 120)?;
            disk.partition = text("disks", &disk.partition, 0, 200)?;
            disk.note = text("disks", &disk.note, 0, 500)?;
            if disk.size_gb.is_some_and(|n| n < 1) {
                return Err(ApiError::invalid("disks", "Dung lượng ổ đĩa phải lớn hơn 0 GB."));
            }
        }
        self.disks.retain(|d| {
            !d.disk_id.is_empty()
                || !d.partition.is_empty()
                || d.size_gb.is_some()
                || !d.note.is_empty()
        });
        if !self.disks.is_empty() {
            let total: i32 =
                self.disks.iter().filter_map(|d| d.size_gb).fold(0, i32::saturating_add);
            self.disk_gb = (total > 0).then_some(total);
        }
        Ok(())
    }
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<ServerRow>>> {
    let servers = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM server_rows rec
         WHERE $1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2)",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    let mut servers: Vec<ServerRow> = state.cipher.decode_all("servers", servers)?;
    servers.sort_by_key(|r| (r.name.to_lowercase(), r.id));
    Ok(Json(servers))
}

/// Fails with "not found" when the user may not see the server. Returns its project_id.
pub async fn require_visible(db: &mut PgConnection, user: &User, id: Uuid) -> ApiResult<Uuid> {
    let project_id: Uuid = sqlx::query_scalar(
        "SELECT project_id FROM servers WHERE id = $3
         AND ($1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))",
    )
    .bind(user.sees_all_projects())
    .bind(user.id)
    .bind(id)
    .fetch_one(db)
    .await?;
    Ok(project_id)
}

async fn detail(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    user: &User,
    id: Uuid,
) -> ApiResult<ServerDetail> {
    require_visible(db, user, id).await?;
    let server = sqlx::query_scalar("SELECT to_jsonb(rec) FROM server_rows rec WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    let server: ServerRow = cipher.decode("servers", server)?;
    let ports = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT server_id,port, protocol, service, allowed_from FROM server_ports WHERE server_id = $1
         ORDER BY port, protocol) rec",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    let ports: Vec<Port> = cipher.decode_all("server_ports", ports)?;
    let disks = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT id,disk_id, partition, size_gb, kind, note FROM server_disks
         WHERE server_id = $1 ORDER BY sort_order) rec",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    let disks: Vec<ServerDisk> = cipher.decode_all("server_disks", disks)?;
    let mut linked = Vec::new();
    for sql in [
        "SELECT d.depends_on_id AS server_id, d.note, s.name, s.primary_ip
         FROM server_dependencies d LEFT JOIN server_rows s ON s.id = d.depends_on_id
            AND ($1 OR s.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
         WHERE d.server_id = $3",
        "SELECT d.server_id, d.note, s.name, s.primary_ip
         FROM server_dependencies d LEFT JOIN server_rows s ON s.id = d.server_id
            AND ($1 OR s.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
         WHERE d.depends_on_id = $3",
    ] {
        let mut rows: Vec<LinkedServer> = sqlx::query_as(sql)
            .bind(user.sees_all_projects())
            .bind(user.id)
            .bind(id)
            .fetch_all(&mut *db)
            .await?;
        for row in &mut rows {
            let (from, to) =
                if linked.is_empty() { (id, row.server_id) } else { (row.server_id, id) };
            row.note =
                cipher.decrypt_text(&format!("server_dependencies.note:{from}:{to}"), &row.note)?;
            row.name = cipher
                .decrypt_opt(&format!("servers.name:{}", row.server_id), row.name.as_deref())?;
        }
        rows.sort_by_key(|r| (r.name.is_none(), r.name.as_ref().map(|n| n.to_lowercase())));
        linked.push(rows);
    }
    let used_by = linked.pop().unwrap_or_default();
    let depends_on = linked.pop().unwrap_or_default();
    let ips = ipam::assigned(cipher, db, IpOwner::Server(id)).await?;
    Ok(ServerDetail { server, ips, ports, disks, depends_on, used_by })
}

async fn read(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<ServerDetail>> {
    Ok(Json(detail(&state.cipher, &mut *state.db.acquire().await?, &user, id).await?))
}

/// What the audit log keeps about a server.
async fn snapshot(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    id: Uuid,
) -> ApiResult<Value> {
    let stored = sqlx::query_scalar("SELECT to_jsonb(r) FROM server_rows r WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    let mut row = cipher.open_record("servers", stored)?;
    let linked:Vec<(Uuid,String)>=sqlx::query_as("SELECT s.id,s.name FROM server_dependencies d JOIN servers s ON s.id=d.depends_on_id WHERE d.server_id=$1").bind(id).fetch_all(db).await?;
    let mut names = linked
        .into_iter()
        .map(|(id, name)| cipher.decrypt_text(&format!("servers.name:{id}"), &name))
        .collect::<ApiResult<Vec<_>>>()?;
    names.sort();
    row["depends_on"] = json!(names);
    Ok(row)
}

/// Creates a server, or changes the one given with its version. All or nothing when the
/// caller uses a transaction.
pub async fn save(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    user: &User,
    existing: Option<(Uuid, i32)>,
    mut input: ServerInput,
) -> ApiResult<Uuid> {
    if !user.can_edit_project_servers(input.project_id) {
        return Err(ApiError::Forbidden);
    }
    input.clean()?;
    let before = match existing {
        Some((id, version)) => {
            let current_project = require_visible(db, user, id).await?;
            if !user.can_edit_project_servers(current_project) {
                return Err(ApiError::Forbidden);
            }
            crud::lock(cipher, db, &TABLE, id, version).await?;
            Some(snapshot(cipher, db, id).await?)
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
    if let Some(vpc_id) = input.vpc_id {
        let valid: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM project_vpcs WHERE id = $1 AND project_id = $2)",
        )
        .bind(vpc_id)
        .bind(input.project_id)
        .fetch_one(&mut *db)
        .await?;
        if !valid {
            return Err(ApiError::invalid("vpc_id", "VPC không thuộc dự án này."));
        }
    }
    if !input.security_group_ids.is_empty() {
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM project_security_groups WHERE project_id = $1 AND id = ANY($2)",
        )
        .bind(input.project_id)
        .bind(&input.security_group_ids)
        .fetch_one(&mut *db)
        .await?;
        if count as usize != input.security_group_ids.len() {
            return Err(ApiError::invalid(
                "security_group_ids",
                "Security Group không thuộc dự án này.",
            ));
        }
    }
    if let Some(group_id) = input.server_group_id {
        let valid: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM project_server_groups WHERE id = $1 AND project_id = $2)",
        )
        .bind(group_id)
        .bind(input.project_id)
        .fetch_one(&mut *db)
        .await?;
        if !valid {
            return Err(ApiError::invalid("server_group_id", "Nhóm server không thuộc dự án này."));
        }
    }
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
            crud::update(cipher, db, &TABLE, id, &input).await?;
            sqlx::query("UPDATE servers SET updated_at = now() WHERE id = $1")
                .bind(id)
                .execute(&mut *db)
                .await?;
            id
        }
        None => {
            let id = Uuid::now_v7();
            crud::insert(cipher, db, &TABLE, id, &input).await?;
            id
        }
    };
    ipam::assign(cipher, db, user, IpOwner::Server(id), &input.ips).await?;

    sqlx::query("DELETE FROM server_ports WHERE server_id = $1").bind(id).execute(&mut *db).await?;
    for port in &input.ports {
        let protocol = match port.protocol {
            Protocol::Tcp => "tcp",
            Protocol::Udp => "udp",
        };
        let key = format!("{id}:{}:{protocol}", port.port);
        sqlx::query(
            "INSERT INTO server_ports (server_id, port, protocol, service, allowed_from)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(port.port)
        .bind(port.protocol)
        .bind(cipher.encrypt_text(&format!("server_ports.service:{key}"), &port.service)?)
        .bind(cipher.encrypt_text(&format!("server_ports.allowed_from:{key}"), &port.allowed_from)?)
        .execute(&mut *db)
        .await?;
    }

    sqlx::query("DELETE FROM server_disks WHERE server_id = $1").bind(id).execute(&mut *db).await?;
    for (idx, disk) in input.disks.iter().enumerate() {
        let disk_key = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO server_disks (id, server_id, disk_id, partition, size_gb, kind, note, sort_order)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(disk_key)
        .bind(id)
        .bind(cipher.encrypt_text(&format!("server_disks.disk_id:{disk_key}"), &disk.disk_id)?)
        .bind(cipher.encrypt_text(&format!("server_disks.partition:{disk_key}"), &disk.partition)?)
        .bind(disk.size_gb)
        .bind(disk.kind)
        .bind(cipher.encrypt_text(&format!("server_disks.note:{disk_key}"), &disk.note)?)
        .bind(idx as i32)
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
        .bind(cipher.encrypt_text(
            &format!("server_dependencies.note:{id}:{target}"),
            &text("depends_on", &dependency.note, 0, 1000)?,
        )?)
        .execute(&mut *db)
        .await?;
    }

    let after = snapshot(cipher, db, id).await?;
    let (action, detail) = match before {
        Some(before) => ("update", json!({ "before": before, "after": after })),
        None => ("create", after),
    };
    audit::record(cipher, db, Some(user), action, "server", id, detail).await?;
    Ok(id)
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<ServerInput>,
) -> ApiResult<(StatusCode, Json<ServerDetail>)> {
    let mut tx = state.db.begin().await?;
    let id = save(&state.cipher, &mut tx, &user, None, input).await?;
    let created = detail(&state.cipher, &mut tx, &user, id).await?;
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
    save(&state.cipher, &mut tx, &user, Some((id, input.version)), input.data).await?;
    let changed = detail(&state.cipher, &mut tx, &user, id).await?;
    tx.commit().await?;
    Ok(Json(changed))
}

/// Records that someone checked the data and found it correct.
async fn review(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let project_id = require_visible(&mut tx, &user, id).await?;
    if !user.can_edit_project_servers(project_id) {
        return Err(ApiError::Forbidden);
    }
    let name: String =
        sqlx::query_scalar("UPDATE servers SET reviewed_at = now() WHERE id = $1 RETURNING name")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "review",
        "server",
        id,
        json!({ "name": state.cipher.decrypt_text(&format!("servers.name:{id}"),&name)? }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Frees the addresses of a retired server so they can be used again.
async fn release_ips(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let project_id = require_visible(&mut tx, &user, id).await?;
    if !user.can_edit_project_servers(project_id) {
        return Err(ApiError::Forbidden);
    }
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
    audit::record(&state.cipher, &mut tx, Some(&user), "release_ips", "server", id, detail).await?;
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
    if !user.can(Permission::ServersEdit) && !user.has_any_project_admin() {
        return Err(ApiError::Forbidden);
    }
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
        let project_id = require_visible(&mut tx, &user, id).await?;
        if !user.can_edit_project_servers(project_id) {
            return Err(ApiError::Forbidden);
        }
        sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR UPDATE")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        let before = snapshot(&state.cipher, &mut tx, id).await?;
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
        let detail =
            json!({ "before": before, "after": snapshot(&state.cipher,&mut tx, id).await? });
        audit::record(&state.cipher, &mut tx, Some(&user), "update", "server", id, detail).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Per-project custom Server Groups
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectServerGroup {
    pub id: Uuid,
    pub project_id: Uuid,
    pub name: String,
    pub icon: String,
    pub note: String,
    pub sort_order: i32,
    pub version: i32,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ServerGroupInput {
    pub name: String,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AssignGroupInput {
    pub server_group_id: Option<Uuid>,
}

async fn list_groups(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectServerGroup>>> {
    let mut conn = state.db.acquire().await?;
    crate::projects::require_visible(&mut conn, &user, project_id).await?;
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT id, project_id, name, icon, note, sort_order, version
         FROM project_server_groups
         WHERE project_id = $1) rec",
    )
    .bind(project_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut rows: Vec<ProjectServerGroup> =
        state.cipher.decode_all("project_server_groups", rows)?;
    rows.sort_by_key(|r| (r.sort_order, r.name.to_lowercase()));
    Ok(Json(rows))
}

async fn require_group_edit(db: &mut PgConnection, user: &User, project_id: Uuid) -> ApiResult<()> {
    crate::projects::require_visible(db, user, project_id).await?;
    if !user.can_edit_project_servers(project_id) {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

async fn create_group(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(input): Body<ServerGroupInput>,
) -> ApiResult<(StatusCode, Json<ProjectServerGroup>)> {
    let name = text("name", &input.name, 1, 100)?;
    let icon =
        text("icon", if input.icon.trim().is_empty() { "server" } else { &input.icon }, 1, 40)?;
    let note = text("note", &input.note, 0, 500)?;
    let mut tx = state.db.begin().await?;
    require_group_edit(&mut tx, &user, project_id).await?;
    let id = Uuid::now_v7();
    let row = sqlx::query_scalar(
        "INSERT INTO project_server_groups (id, project_id, name, icon, note, sort_order,name_bidx)
         VALUES ($1, $2, $3, $4, $5, $6,$7)
         RETURNING to_jsonb(project_server_groups)",
    )
    .bind(id)
    .bind(project_id)
    .bind(state.cipher.encrypt_text(&format!("project_server_groups.name:{id}"), &name)?)
    .bind(&icon)
    .bind(state.cipher.encrypt_text(&format!("project_server_groups.note:{id}"), &note)?)
    .bind(input.sort_order)
    .bind(state.cipher.index("project_server_groups", "name", &name))
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| match &e {
        sqlx::Error::Database(db_err) if db_err.code().as_deref() == Some("23505") => {
            ApiError::invalid("name", "Tên nhóm server đã tồn tại trong dự án này.")
        }
        _ => ApiError::from(e),
    })?;
    let row: ProjectServerGroup = state.cipher.decode("project_server_groups", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        "server_group",
        id,
        json!({ "name": name, "project_id": project_id }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn update_group(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<ServerGroupInput>,
) -> ApiResult<Json<ProjectServerGroup>> {
    let name = text("name", &input.name, 1, 100)?;
    let icon =
        text("icon", if input.icon.trim().is_empty() { "server" } else { &input.icon }, 1, 40)?;
    let note = text("note", &input.note, 0, 500)?;
    let mut tx = state.db.begin().await?;
    let project_id: Uuid =
        sqlx::query_scalar("SELECT project_id FROM project_server_groups WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    require_group_edit(&mut tx, &user, project_id).await?;
    let row = sqlx::query_scalar("UPDATE project_server_groups
         SET name = $2, icon = $3, note = $4, sort_order = $5,name_bidx=$6, version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_server_groups)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("project_server_groups.name:{id}"), &name)?)
    .bind(&icon)
    .bind(state.cipher.encrypt_text(&format!("project_server_groups.note:{id}"), &note)?)
    .bind(input.sort_order)
    .bind(state.cipher.index("project_server_groups","name",&name))
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| match &e {
        sqlx::Error::Database(db_err) if db_err.code().as_deref() == Some("23505") => {
            ApiError::invalid("name", "Tên nhóm server đã tồn tại trong dự án này.")
        }
        _ => ApiError::from(e),
    })?;
    let row: ProjectServerGroup = state.cipher.decode("project_server_groups", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "server_group",
        id,
        json!({ "name": name }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

async fn delete_group(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (project_id, name): (Uuid, String) = sqlx::query_as(
        "SELECT project_id, name FROM project_server_groups WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    require_group_edit(&mut tx, &user, project_id).await?;
    sqlx::query("DELETE FROM project_server_groups WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "server_group", id, json!({ "name": state.cipher.decrypt_text(&format!("project_server_groups.name:{id}"),&name)? }))
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn assign_group(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<AssignGroupInput>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let project_id = require_visible(&mut tx, &user, id).await?;
    if !user.can_edit_project_servers(project_id) {
        return Err(ApiError::Forbidden);
    }
    if let Some(group_id) = input.server_group_id {
        let valid: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM project_server_groups WHERE id = $1 AND project_id = $2)",
        )
        .bind(group_id)
        .bind(project_id)
        .fetch_one(&mut *tx)
        .await?;
        if !valid {
            return Err(ApiError::invalid("server_group_id", "Nhóm server không thuộc dự án này."));
        }
    }
    let before = snapshot(&state.cipher, &mut tx, id).await?;
    sqlx::query(
        "UPDATE servers SET server_group_id = $2, version = version + 1, updated_at = now() WHERE id = $1",
    )
    .bind(id)
    .bind(input.server_group_id)
    .execute(&mut *tx)
    .await?;
    let after = snapshot(&state.cipher, &mut tx, id).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "server",
        id,
        json!({ "before": before, "after": after }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
