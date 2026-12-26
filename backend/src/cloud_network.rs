//! Project-scoped cloud networking: VPCs, Peering/Transit/VPN, and Security Groups (Inbound/Outbound rules).

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::{delete, get, patch},
};
use chrono::{DateTime, Utc};
use rust_xlsxwriter::{Color, Format, Workbook};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    cloud_services,
    crud::Edit,
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    ipam,
    security::safe_spreadsheet_cell,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/projects/{id}/vpcs", get(list_vpcs).post(create_vpc))
        .route("/vpcs/{id}", patch(update_vpc).delete(delete_vpc))
        .route("/projects/{id}/subnets", get(list_subnets).post(create_subnet))
        .route("/subnets/{id}", delete(delete_subnet))
        .route("/projects/{id}/peerings", get(list_peerings).post(create_peering))
        .route("/peerings/{id}", patch(update_peering).delete(delete_peering))
        .route("/projects/{id}/security-groups", get(list_sgs).post(create_sg))
        .route("/security-groups/{id}", patch(update_sg).delete(delete_sg))
        .route("/projects/{id}/cloud-network/export", get(export_cloud_xlsx))
}

pub(crate) async fn require_project_edit(
    db: &mut PgConnection,
    user: &User,
    project_id: Uuid,
) -> ApiResult<()> {
    crate::projects::require_visible(db, user, project_id).await?;
    if user.can_edit_project_servers(project_id)
        || user.can(Permission::NetworksEdit)
        || user.can(Permission::ProjectsEdit)
    {
        Ok(())
    } else {
        Err(ApiError::Forbidden)
    }
}

async fn require_project_vpc(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    project_id: Uuid,
    field: &'static str,
    vpc_label: &str,
) -> ApiResult<()> {
    let trimmed = vpc_label.trim();
    if trimmed.is_empty() {
        return Err(ApiError::invalid(field, "Hãy tạo và chọn VPC của dự án trước."));
    }
    let candidates: Vec<(Uuid, String, String)> =
        sqlx::query_as("SELECT id,name,cidr FROM project_vpcs WHERE project_id=$1")
            .bind(project_id)
            .fetch_all(db)
            .await?;
    let mut exists = false;
    for (id, name, cidr) in candidates {
        let name = cipher.decrypt_text(&format!("project_vpcs.name:{id}"), &name)?;
        let cidr = cipher.decrypt_text(&format!("project_vpcs.cidr:{id}"), &cidr)?;
        let wanted = trimmed.to_lowercase();
        if wanted == name.to_lowercase()
            || (!cidr.is_empty() && wanted == format!("{name} ({cidr})").to_lowercase())
        {
            exists = true;
            break;
        }
    }
    if exists {
        Ok(())
    } else {
        Err(ApiError::invalid(field, "VPC không tồn tại trong dự án. Hãy chọn VPC đã tạo."))
    }
}

// --------------------------------------------------------------------------- VPCs

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectVpc {
    pub id: Uuid,
    pub project_id: Uuid,
    pub name: String,
    pub provider: String,
    pub region: String,
    pub vpc_id: String,
    pub cidr: String,
    pub subnets: String,
    pub note: String,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct VpcInput {
    pub name: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub vpc_id: String,
    #[serde(default)]
    pub cidr: String,
    #[serde(default)]
    pub subnets: String,
    #[serde(default)]
    pub note: String,
}

fn clean_vpc(input: &mut VpcInput) -> ApiResult<()> {
    input.name = text("name", &input.name, 1, 150)?;
    input.provider = text("provider", &input.provider, 0, 100)?;
    input.region = text("region", &input.region, 0, 100)?;
    input.vpc_id = text("vpc_id", &input.vpc_id, 0, 120)?;
    input.cidr = text("cidr", &input.cidr, 0, 100)?;
    if !input.cidr.is_empty() {
        input.cidr = ipam::check_cidr("cidr", &input.cidr)?;
        if ipam::Range::parse(&input.cidr).is_none() {
            return Err(ApiError::invalid(
                "cidr",
                "CIDR của VPC phải là địa chỉ mạng, ví dụ 10.0.38.0/24.",
            ));
        }
    }
    input.subnets = text("subnets", &input.subnets, 0, 2000)?;
    input.note = text("note", &input.note, 0, 2000)?;
    Ok(())
}

async fn list_vpcs(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectVpc>>> {
    let mut db = state.db.acquire().await?;
    crate::projects::require_visible(&mut db, &user, project_id).await?;
    let rows =
        sqlx::query_scalar("SELECT to_jsonb(rec) FROM project_vpcs rec WHERE project_id = $1")
            .bind(project_id)
            .fetch_all(&mut *db)
            .await?;
    let mut rows: Vec<ProjectVpc> = state.cipher.decode_all("project_vpcs", rows)?;
    rows.sort_by_key(|r| r.name.to_lowercase());
    Ok(Json(rows))
}

async fn create_vpc(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(mut input): Body<VpcInput>,
) -> ApiResult<(StatusCode, Json<ProjectVpc>)> {
    let mut tx = state.db.begin().await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    clean_vpc(&mut input)?;
    let id = Uuid::now_v7();
    let row = sqlx::query_scalar("INSERT INTO project_vpcs (id, project_id, name, provider, region, vpc_id, cidr, subnets, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING to_jsonb(project_vpcs)",
    )
    .bind(id)
    .bind(project_id)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.name:{id}"), &input.name)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.provider:{id}"), &input.provider)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.region:{id}"), &input.region)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.vpc_id:{id}"), &input.vpc_id)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.cidr:{id}"), &input.cidr)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.subnets:{id}"), &input.subnets)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.note:{id}"), &input.note)?)
    .fetch_one(&mut *tx)
    .await?;
    let row: ProjectVpc = state.cipher.decode("project_vpcs", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        "vpc",
        id,
        json!({ "name": row.name, "cidr": row.cidr }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn update_vpc(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<Edit<VpcInput>>,
) -> ApiResult<Json<ProjectVpc>> {
    clean_vpc(&mut input.data)?;
    let mut tx = state.db.begin().await?;
    let (project_id, version): (Uuid, i32) =
        sqlx::query_as("SELECT project_id, version FROM project_vpcs WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    if version != input.version {
        return Err(ApiError::Stale);
    }
    let row = sqlx::query_scalar(
        "UPDATE project_vpcs
         SET name = $2, provider = $3, region = $4, vpc_id = $5, cidr = $6, subnets = $7, note = $8,
             version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_vpcs)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.name:{id}"), &input.data.name)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.provider:{id}"), &input.data.provider)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.region:{id}"), &input.data.region)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.vpc_id:{id}"), &input.data.vpc_id)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.cidr:{id}"), &input.data.cidr)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.subnets:{id}"), &input.data.subnets)?)
    .bind(state.cipher.encrypt_text(&format!("project_vpcs.note:{id}"), &input.data.note)?)
    .fetch_one(&mut *tx)
    .await?;
    let row: ProjectVpc = state.cipher.decode("project_vpcs", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "vpc",
        id,
        json!({ "name": row.name, "cidr": row.cidr }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

async fn delete_vpc(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (project_id, name): (Uuid, String) =
        sqlx::query_as("SELECT project_id, name FROM project_vpcs WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    sqlx::query("DELETE FROM project_vpcs WHERE id = $1").bind(id).execute(&mut *tx).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "vpc",
        id,
        json!({ "name": state.cipher.decrypt_text(&format!("project_vpcs.name:{id}"),&name)? }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --------------------------------------------------------------------------- Subnets

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectSubnet {
    pub id: Uuid,
    pub vpc_id: Uuid,
    pub vpc_name: String,
    pub network_id: Uuid,
    pub name: String,
    pub external_id: String,
    pub cidr: String,
    pub note: String,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SubnetInput {
    pub vpc_id: Uuid,
    pub name: String,
    #[serde(default)]
    pub external_id: String,
    pub cidr: String,
    #[serde(default)]
    pub note: String,
}

async fn project_subnets(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    project_id: Uuid,
) -> ApiResult<Vec<ProjectSubnet>> {
    let subnets = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT p.id, v.id AS vpc_id, v.name AS vpc_name, p.network_id, p.name, p.external_id,
                p.cidr::text AS cidr, p.note
         FROM prefixes p JOIN project_vpcs v ON v.id = p.vpc_id
         WHERE v.project_id = $1 ORDER BY p.cidr) rec",
    )
    .bind(project_id)
    .fetch_all(db)
    .await?;
    let mut subnets: Vec<ProjectSubnet> = cipher.decode_all("prefixes", subnets)?;
    subnets.sort_by_key(|r| r.vpc_name.to_lowercase());
    Ok(subnets)
}

async fn list_subnets(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectSubnet>>> {
    let mut db = state.db.acquire().await?;
    crate::projects::require_visible(&mut db, &user, project_id).await?;
    Ok(Json(project_subnets(&state.cipher, &mut db, project_id).await?))
}

/// Each VPC gets its own network in IP management the first time it has a subnet.
async fn create_subnet(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(input): Body<SubnetInput>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    let name = text("name", &input.name, 1, 150)?;
    let external_id = text("external_id", &input.external_id, 0, 120)?;
    let note = text("note", &input.note, 0, 2000)?;
    let cidr = ipam::check_cidr("cidr", &input.cidr)?;
    if ipam::Range::parse(&cidr).is_none() {
        return Err(ApiError::invalid(
            "cidr",
            "CIDR của Subnet phải là địa chỉ mạng, ví dụ 10.0.38.0/25.",
        ));
    }
    let (vpc_name, vpc_cidr, code): (String, String, String) = sqlx::query_as(
        "SELECT v.name, v.cidr, p.code FROM project_vpcs v JOIN projects p ON p.id = v.project_id
         WHERE v.id = $1 AND v.project_id = $2 FOR UPDATE OF v",
    )
    .bind(input.vpc_id)
    .bind(project_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::invalid("vpc_id", "VPC không thuộc dự án này."))?;
    let vpc_name =
        state.cipher.decrypt_text(&format!("project_vpcs.name:{}", input.vpc_id), &vpc_name)?;
    let vpc_cidr =
        state.cipher.decrypt_text(&format!("project_vpcs.cidr:{}", input.vpc_id), &vpc_cidr)?;
    let code = state.cipher.decrypt_text(&format!("projects.code:{project_id}"), &code)?;
    if !vpc_cidr.is_empty() {
        let inside: bool = sqlx::query_scalar("SELECT $1::cidr <<= $2::cidr")
            .bind(&cidr)
            .bind(&vpc_cidr)
            .fetch_one(&mut *tx)
            .await?;
        if !inside {
            return Err(ApiError::invalid(
                "cidr",
                format!("Subnet phải nằm trong CIDR của VPC ({vpc_cidr})."),
            ));
        }
    }
    let overlaps: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM prefixes WHERE vpc_id = $1 AND cidr && $2::cidr)",
    )
    .bind(input.vpc_id)
    .bind(&cidr)
    .fetch_one(&mut *tx)
    .await?;
    if overlaps {
        return Err(ApiError::invalid("cidr", "Dải này chồng lấn với Subnet khác của VPC."));
    }
    let existing: Option<Uuid> =
        sqlx::query_scalar("SELECT network_id FROM prefixes WHERE vpc_id = $1 LIMIT 1")
            .bind(input.vpc_id)
            .fetch_optional(&mut *tx)
            .await?;
    let network_id = match existing {
        Some(id) => id,
        None => {
            let network = Uuid::now_v7();
            let label = format!("{code} · {vpc_name}");
            sqlx::query_scalar(
                "INSERT INTO networks (id, name, note,name_bidx) VALUES ($1,$2,$3,$4)
                 ON CONFLICT (name_bidx) DO UPDATE SET note = networks.note
                 RETURNING id",
            )
            .bind(network)
            .bind(state.cipher.encrypt_text(&format!("networks.name:{network}"), &label)?)
            .bind(state.cipher.encrypt_text(&format!("networks.note:{network}"), "VPC")?)
            .bind(state.cipher.index("networks", "name", &label))
            .fetch_one(&mut *tx)
            .await?
        }
    };
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO prefixes (id, network_id, project_id, vpc_id, name, external_id, cidr, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7::cidr, $8)",
    )
    .bind(id)
    .bind(network_id)
    .bind(project_id)
    .bind(input.vpc_id)
    .bind(state.cipher.encrypt_text(&format!("prefixes.name:{id}"), &name)?)
    .bind(state.cipher.encrypt_text(&format!("prefixes.external_id:{id}"), &external_id)?)
    .bind(&cidr)
    .bind(state.cipher.encrypt_text(&format!("prefixes.note:{id}"), &note)?)
    .execute(&mut *tx)
    .await
    .map_err(on_duplicate("cidr", "Dải IP này đã có trong vùng mạng."))?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        "subnet",
        id,
        json!({ "name": name, "cidr": cidr }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::CREATED)
}

async fn delete_subnet(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (project_id, name, used): (Uuid, String, bool) = sqlx::query_as(
        "SELECT v.project_id, p.name, EXISTS (SELECT 1 FROM ip_addresses i
                 WHERE i.network_id = p.network_id AND i.address <<= p.cidr)
                 OR EXISTS (SELECT 1 FROM project_services s WHERE s.subnet_id = p.id)
         FROM prefixes p JOIN project_vpcs v ON v.id = p.vpc_id WHERE p.id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    if used {
        return Err(ApiError::invalid(
            "cidr",
            "Subnet còn IP hoặc dịch vụ đang dùng, hãy gỡ trước.",
        ));
    }
    sqlx::query("DELETE FROM prefixes WHERE id = $1").bind(id).execute(&mut *tx).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "subnet",
        id,
        json!({ "name": state.cipher.decrypt_text(&format!("prefixes.name:{id}"),&name)? }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --------------------------------------------------------------------------- Peerings

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectPeering {
    pub id: Uuid,
    pub project_id: Uuid,
    pub name: String,
    #[ts(type = "\"peering\" | \"transit_gw\" | \"vpn\" | \"direct_connect\"")]
    pub kind: String,
    pub local_vpc: String,
    pub remote_vpc: String,
    pub remote_cidr: String,
    #[ts(type = "\"active\" | \"pending\" | \"inactive\"")]
    pub status: String,
    pub note: String,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct PeeringInput {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub local_vpc: String,
    #[serde(default)]
    pub remote_vpc: String,
    #[serde(default)]
    pub remote_cidr: String,
    pub status: String,
    #[serde(default)]
    pub note: String,
}

fn clean_peering(input: &mut PeeringInput) -> ApiResult<()> {
    input.name = text("name", &input.name, 1, 150)?;
    if !matches!(input.kind.as_str(), "peering" | "transit_gw" | "vpn" | "direct_connect") {
        return Err(ApiError::invalid("kind", "Loại kết nối không hợp lệ."));
    }
    if !matches!(input.status.as_str(), "active" | "pending" | "inactive") {
        return Err(ApiError::invalid("status", "Trạng thái không hợp lệ."));
    }
    input.local_vpc = text("local_vpc", &input.local_vpc, 1, 150)?;
    input.remote_vpc = text("remote_vpc", &input.remote_vpc, 1, 150)?;
    input.remote_cidr = text("remote_cidr", &input.remote_cidr, 0, 150)?;
    if !input.remote_cidr.is_empty() {
        input.remote_cidr = ipam::check_cidr("remote_cidr", &input.remote_cidr)?;
    }
    input.note = text("note", &input.note, 0, 2000)?;
    Ok(())
}

async fn list_peerings(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectPeering>>> {
    let mut db = state.db.acquire().await?;
    crate::projects::require_visible(&mut db, &user, project_id).await?;
    let rows =
        sqlx::query_scalar("SELECT to_jsonb(rec) FROM project_peerings rec WHERE project_id = $1")
            .bind(project_id)
            .fetch_all(&mut *db)
            .await?;
    let mut rows: Vec<ProjectPeering> = state.cipher.decode_all("project_peerings", rows)?;
    rows.sort_by_key(|r| r.name.to_lowercase());
    Ok(Json(rows))
}

async fn create_peering(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(mut input): Body<PeeringInput>,
) -> ApiResult<(StatusCode, Json<ProjectPeering>)> {
    let mut tx = state.db.begin().await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    clean_peering(&mut input)?;
    let id = Uuid::now_v7();
    require_project_vpc(&state.cipher, &mut tx, project_id, "local_vpc", &input.local_vpc).await?;
    let row = sqlx::query_scalar("INSERT INTO project_peerings (id, project_id, name, kind, local_vpc, remote_vpc, remote_cidr, status, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING to_jsonb(project_peerings)",
    )
    .bind(id)
    .bind(project_id)
    .bind(state.cipher.encrypt_text(&format!("project_peerings.name:{id}"), &input.name)?)
    .bind(&input.kind)
    .bind(state.cipher.encrypt_text(&format!("project_peerings.local_vpc:{id}"), &input.local_vpc)?)
    .bind(state.cipher.encrypt_text(&format!("project_peerings.remote_vpc:{id}"), &input.remote_vpc)?)
    .bind(state.cipher.encrypt_text(&format!("project_peerings.remote_cidr:{id}"), &input.remote_cidr)?)
    .bind(&input.status)
    .bind(state.cipher.encrypt_text(&format!("project_peerings.note:{id}"), &input.note)?)
    .fetch_one(&mut *tx)
    .await?;
    let row: ProjectPeering = state.cipher.decode("project_peerings", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        "peering",
        id,
        json!({ "name": row.name }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn update_peering(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<Edit<PeeringInput>>,
) -> ApiResult<Json<ProjectPeering>> {
    clean_peering(&mut input.data)?;
    let mut tx = state.db.begin().await?;
    let (project_id, version): (Uuid, i32) =
        sqlx::query_as("SELECT project_id, version FROM project_peerings WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    require_project_vpc(&state.cipher, &mut tx, project_id, "local_vpc", &input.data.local_vpc)
        .await?;
    if version != input.version {
        return Err(ApiError::Stale);
    }
    let row = sqlx::query_scalar(
        "UPDATE project_peerings
         SET name = $2, kind = $3, local_vpc = $4, remote_vpc = $5, remote_cidr = $6,
             status = $7, note = $8, version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_peerings)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("project_peerings.name:{id}"), &input.data.name)?)
    .bind(&input.data.kind)
    .bind(
        state
            .cipher
            .encrypt_text(&format!("project_peerings.local_vpc:{id}"), &input.data.local_vpc)?,
    )
    .bind(
        state
            .cipher
            .encrypt_text(&format!("project_peerings.remote_vpc:{id}"), &input.data.remote_vpc)?,
    )
    .bind(
        state
            .cipher
            .encrypt_text(&format!("project_peerings.remote_cidr:{id}"), &input.data.remote_cidr)?,
    )
    .bind(&input.data.status)
    .bind(state.cipher.encrypt_text(&format!("project_peerings.note:{id}"), &input.data.note)?)
    .fetch_one(&mut *tx)
    .await?;
    let row: ProjectPeering = state.cipher.decode("project_peerings", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "peering",
        id,
        json!({ "name": row.name }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

async fn delete_peering(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (project_id, name): (Uuid, String) =
        sqlx::query_as("SELECT project_id, name FROM project_peerings WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    sqlx::query("DELETE FROM project_peerings WHERE id = $1").bind(id).execute(&mut *tx).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        "peering",
        id,
        json!({ "name": state.cipher.decrypt_text(&format!("project_peerings.name:{id}"),&name)? }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --------------------------------------------------------------------------- Security Groups

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SgRule {
    pub direction: String,
    pub protocol: String,
    #[serde(default)]
    pub port: String,
    #[serde(default)]
    pub cidr_or_sg: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub rule_id: String,
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectSecurityGroup {
    pub id: Uuid,
    pub project_id: Uuid,
    pub name: String,
    pub sg_id: String,
    pub vpc_name: String,
    pub description: String,
    #[ts(type = "Array<SgRule>")]
    pub rules: Value,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SecurityGroupInput {
    pub name: String,
    #[serde(default)]
    pub sg_id: String,
    #[serde(default)]
    pub vpc_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub rules: Vec<SgRule>,
}

fn clean_sg(input: &mut SecurityGroupInput) -> ApiResult<()> {
    input.name = text("name", &input.name, 1, 150)?;
    input.sg_id = text("sg_id", &input.sg_id, 0, 120)?;
    input.vpc_name = text("vpc_name", &input.vpc_name, 0, 150)?;
    input.description = text("description", &input.description, 0, 1000)?;
    if input.rules.len() > 500 {
        return Err(ApiError::invalid("rules", "Tối đa 500 luật."));
    }
    for r in &mut input.rules {
        if !matches!(r.direction.as_str(), "inbound" | "outbound") {
            return Err(ApiError::invalid("rules", "Chiều rule chỉ nhận inbound hoặc outbound."));
        }
        if !matches!(r.protocol.as_str(), "tcp" | "udp" | "icmp" | "all") {
            return Err(ApiError::invalid("rules", "Giao thức rule không hợp lệ."));
        }
        r.port = ipam::check_ports("rules", &text("rules", &r.port, 0, 80)?)?;
        r.cidr_or_sg = text("rules", &r.cidr_or_sg, 0, 200)?;
        r.note = text("rules", &r.note, 0, 500)?;
        r.rule_id = text("rules", &r.rule_id, 0, 120)?;
    }
    input.rules.retain(|r| !r.port.is_empty() || !r.cidr_or_sg.is_empty() || !r.note.is_empty());
    Ok(())
}

async fn validate_sg_rules(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    project_id: Uuid,
    rules: &[SgRule],
) -> ApiResult<()> {
    let mut sg_refs: Vec<(Uuid, String, String)> =
        sqlx::query_as("SELECT id,name, sg_id FROM project_security_groups WHERE project_id = $1")
            .bind(project_id)
            .fetch_all(db)
            .await?;
    for (id, name, sg_id) in &mut sg_refs {
        *name = cipher.decrypt_text(&format!("project_security_groups.name:{id}"), name)?;
        *sg_id = cipher.decrypt_text(&format!("project_security_groups.sg_id:{id}"), sg_id)?;
    }
    for r in rules {
        let target = r.cidr_or_sg.trim();
        if target.is_empty() {
            return Err(ApiError::invalid("rules", "Source / Destination không được để trống."));
        }
        let is_cidr = ipam::check_cidr("rules", target).is_ok();
        let is_ip = ipam::parse_ip("rules", target).is_ok();
        let is_sg = sg_refs.iter().any(|(_, name, sg_id)| {
            target.eq_ignore_ascii_case(name)
                || (!sg_id.is_empty()
                    && (target.eq_ignore_ascii_case(sg_id)
                        || target.eq_ignore_ascii_case(&format!("{name} ({sg_id})"))))
        });
        if !is_cidr && !is_ip && !is_sg {
            return Err(ApiError::invalid(
                "rules",
                format!(
                    "Source/Destination \"{target}\" không phải CIDR/IP hợp lệ hoặc Security Group của dự án."
                ),
            ));
        }
    }
    Ok(())
}

async fn list_sgs(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectSecurityGroup>>> {
    let mut db = state.db.acquire().await?;
    crate::projects::require_visible(&mut db, &user, project_id).await?;
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM project_security_groups rec WHERE project_id = $1",
    )
    .bind(project_id)
    .fetch_all(&mut *db)
    .await?;
    let mut rows: Vec<ProjectSecurityGroup> =
        state.cipher.decode_all("project_security_groups", rows)?;
    rows.sort_by_key(|r| r.name.to_lowercase());
    Ok(Json(rows))
}

async fn create_sg(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(mut input): Body<SecurityGroupInput>,
) -> ApiResult<(StatusCode, Json<ProjectSecurityGroup>)> {
    let mut tx = state.db.begin().await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    clean_sg(&mut input)?;
    let id = Uuid::now_v7();
    let rules_json =
        serde_json::to_value(&input.rules).map_err(|_| ApiError::internal("json error"))?;
    if !input.vpc_name.is_empty() {
        require_project_vpc(&state.cipher, &mut tx, project_id, "vpc_name", &input.vpc_name)
            .await?;
    }
    validate_sg_rules(&state.cipher, &mut tx, project_id, &input.rules).await?;
    let row = sqlx::query_scalar("INSERT INTO project_security_groups (id, project_id, name, sg_id, vpc_name, description, rules)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING to_jsonb(project_security_groups)",
    )
    .bind(id)
    .bind(project_id)
    .bind(state.cipher.encrypt_text(&format!("project_security_groups.name:{id}"), &input.name)?)
    .bind(state.cipher.encrypt_text(&format!("project_security_groups.sg_id:{id}"), &input.sg_id)?)
    .bind(state.cipher.encrypt_text(&format!("project_security_groups.vpc_name:{id}"), &input.vpc_name)?)
    .bind(state.cipher.encrypt_text(&format!("project_security_groups.description:{id}"), &input.description)?)
    .bind(state.cipher.encrypt_json(&format!("project_security_groups.rules:{id}"),&rules_json)?)
    .fetch_one(&mut *tx)
    .await?;
    let row: ProjectSecurityGroup = state.cipher.decode("project_security_groups", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        "security_group",
        id,
        json!({ "name": row.name }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn update_sg(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<Edit<SecurityGroupInput>>,
) -> ApiResult<Json<ProjectSecurityGroup>> {
    clean_sg(&mut input.data)?;
    let rules_json =
        serde_json::to_value(&input.data.rules).map_err(|_| ApiError::internal("json error"))?;
    let mut tx = state.db.begin().await?;
    let (project_id, version): (Uuid, i32) = sqlx::query_as(
        "SELECT project_id, version FROM project_security_groups WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    if !input.data.vpc_name.is_empty() {
        require_project_vpc(&state.cipher, &mut tx, project_id, "vpc_name", &input.data.vpc_name)
            .await?;
    }
    validate_sg_rules(&state.cipher, &mut tx, project_id, &input.data.rules).await?;
    if version != input.version {
        return Err(ApiError::Stale);
    }
    let row = sqlx::query_scalar(
        "UPDATE project_security_groups
         SET name = $2, sg_id = $3, vpc_name = $4, description = $5, rules = $6,
             version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_security_groups)",
    )
    .bind(id)
    .bind(
        state
            .cipher
            .encrypt_text(&format!("project_security_groups.name:{id}"), &input.data.name)?,
    )
    .bind(
        state
            .cipher
            .encrypt_text(&format!("project_security_groups.sg_id:{id}"), &input.data.sg_id)?,
    )
    .bind(
        state.cipher.encrypt_text(
            &format!("project_security_groups.vpc_name:{id}"),
            &input.data.vpc_name,
        )?,
    )
    .bind(state.cipher.encrypt_text(
        &format!("project_security_groups.description:{id}"),
        &input.data.description,
    )?)
    .bind(state.cipher.encrypt_json(&format!("project_security_groups.rules:{id}"), &rules_json)?)
    .fetch_one(&mut *tx)
    .await?;
    let row: ProjectSecurityGroup = state.cipher.decode("project_security_groups", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        "security_group",
        id,
        json!({ "name": row.name }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

async fn delete_sg(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (project_id, name): (Uuid, String) =
        sqlx::query_as("SELECT project_id, name FROM project_security_groups WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    sqlx::query("DELETE FROM project_security_groups WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(&state.cipher, &mut tx, Some(&user), "delete", "security_group", id, json!({ "name": state.cipher.decrypt_text(&format!("project_security_groups.name:{id}"),&name)? }))
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct CloudExportQuery {
    #[serde(default)]
    section: Option<String>,
}

async fn export_cloud_xlsx(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Query(query): Query<CloudExportQuery>,
) -> ApiResult<impl IntoResponse> {
    let mut db = state.db.acquire().await?;
    crate::projects::require_visible(&mut db, &user, project_id).await?;
    // The service tabs also offer individual exports.
    const SECTIONS: [&str; 10] = [
        "all",
        "vpcs",
        "subnets",
        "peerings",
        "sgs",
        "services",
        "load_balancer",
        "object_storage",
        "file_storage",
        "nas",
    ];
    let section = SECTIONS
        .into_iter()
        .find(|&name| name == query.section.as_deref().unwrap_or("all"))
        .ok_or_else(|| ApiError::invalid("section", "Mục xuất dữ liệu không hợp lệ."))?;

    let mut book = Workbook::new();
    let head = Format::new()
        .set_bold()
        .set_background_color(Color::RGB(0xF1F5F9))
        .set_font_color(Color::RGB(0x0F172A));

    if section == "all" || section == "vpcs" {
        let rows =
            sqlx::query_scalar("SELECT to_jsonb(rec) FROM project_vpcs rec WHERE project_id = $1")
                .bind(project_id)
                .fetch_all(&mut *db)
                .await?;
        let mut rows: Vec<ProjectVpc> = state.cipher.decode_all("project_vpcs", rows)?;
        rows.sort_by_key(|r| r.name.to_lowercase());
        let sheet = book.add_worksheet();
        sheet.set_name("VPC_Subnets")?;
        for (c, h) in
            ["STT", "Tên VPC", "Provider", "Region", "VPC ID", "CIDR", "Subnets", "Ghi chú"]
                .iter()
                .enumerate()
        {
            sheet.write_string_with_format(0, c as u16, *h, &head)?;
        }
        for (i, r) in rows.iter().enumerate() {
            let row = (i + 1) as u32;
            sheet.write_number(row, 0, (i + 1) as f64)?;
            sheet.write_string(row, 1, safe_spreadsheet_cell(&r.name))?;
            sheet.write_string(row, 2, safe_spreadsheet_cell(&r.provider))?;
            sheet.write_string(row, 3, safe_spreadsheet_cell(&r.region))?;
            sheet.write_string(row, 4, safe_spreadsheet_cell(&r.vpc_id))?;
            sheet.write_string(row, 5, safe_spreadsheet_cell(&r.cidr))?;
            sheet.write_string(row, 6, safe_spreadsheet_cell(&r.subnets))?;
            sheet.write_string(row, 7, safe_spreadsheet_cell(&r.note))?;
        }
        sheet.autofit();
    }
    if matches!(section, "all" | "vpcs" | "subnets") {
        let subnets = project_subnets(&state.cipher, &mut db, project_id).await?;
        let sheet = book.add_worksheet();
        sheet.set_name("Subnets")?;
        for (c, h) in ["STT", "Subnet", "Subnet ID", "VPC", "CIDR", "Ghi chú"].iter().enumerate() {
            sheet.write_string_with_format(0, c as u16, *h, &head)?;
        }
        for (i, r) in subnets.iter().enumerate() {
            let row = (i + 1) as u32;
            sheet.write_number(row, 0, (i + 1) as f64)?;
            sheet.write_string(row, 1, safe_spreadsheet_cell(&r.name))?;
            sheet.write_string(row, 2, safe_spreadsheet_cell(&r.external_id))?;
            sheet.write_string(row, 3, safe_spreadsheet_cell(&r.vpc_name))?;
            sheet.write_string(row, 4, safe_spreadsheet_cell(&r.cidr))?;
            sheet.write_string(row, 5, safe_spreadsheet_cell(&r.note))?;
        }
        sheet.autofit();
    }

    if section == "all" || section == "peerings" {
        let rows = sqlx::query_scalar(
            "SELECT to_jsonb(rec) FROM project_peerings rec WHERE project_id = $1",
        )
        .bind(project_id)
        .fetch_all(&mut *db)
        .await?;
        let mut rows: Vec<ProjectPeering> = state.cipher.decode_all("project_peerings", rows)?;
        rows.sort_by_key(|r| r.name.to_lowercase());
        let sheet = book.add_worksheet();
        sheet.set_name("VPC_Peering")?;
        for (c, h) in [
            "STT",
            "Tên kết nối",
            "Loại",
            "Local VPC",
            "Remote VPC",
            "Remote CIDR",
            "Trạng thái",
            "Ghi chú",
        ]
        .iter()
        .enumerate()
        {
            sheet.write_string_with_format(0, c as u16, *h, &head)?;
        }
        for (i, r) in rows.iter().enumerate() {
            let row = (i + 1) as u32;
            sheet.write_number(row, 0, (i + 1) as f64)?;
            sheet.write_string(row, 1, safe_spreadsheet_cell(&r.name))?;
            sheet.write_string(row, 2, safe_spreadsheet_cell(&r.kind))?;
            sheet.write_string(row, 3, safe_spreadsheet_cell(&r.local_vpc))?;
            sheet.write_string(row, 4, safe_spreadsheet_cell(&r.remote_vpc))?;
            sheet.write_string(row, 5, safe_spreadsheet_cell(&r.remote_cidr))?;
            sheet.write_string(row, 6, safe_spreadsheet_cell(&r.status))?;
            sheet.write_string(row, 7, safe_spreadsheet_cell(&r.note))?;
        }
        sheet.autofit();
    }

    if section == "all" || section == "sgs" {
        let rows = sqlx::query_scalar(
            "SELECT to_jsonb(rec) FROM project_security_groups rec WHERE project_id = $1",
        )
        .bind(project_id)
        .fetch_all(&mut *db)
        .await?;
        let mut rows: Vec<ProjectSecurityGroup> =
            state.cipher.decode_all("project_security_groups", rows)?;
        rows.sort_by_key(|r| r.name.to_lowercase());
        let sheet = book.add_worksheet();
        sheet.set_name("Security_Groups")?;
        for (c, h) in [
            "STT",
            "Security Group",
            "SG ID",
            "VPC",
            "Chiều",
            "Protocol",
            "Port",
            "Source/Dest (CIDR/SG)",
            "Ghi chú",
            "Rule ID",
        ]
        .iter()
        .enumerate()
        {
            sheet.write_string_with_format(0, c as u16, *h, &head)?;
        }
        let mut row: u32 = 1;
        for sg in &rows {
            let rules: Vec<SgRule> = serde_json::from_value(sg.rules.clone()).unwrap_or_default();
            if rules.is_empty() {
                sheet.write_number(row, 0, row as f64)?;
                sheet.write_string(row, 1, safe_spreadsheet_cell(&sg.name))?;
                sheet.write_string(row, 2, safe_spreadsheet_cell(&sg.sg_id))?;
                sheet.write_string(row, 3, safe_spreadsheet_cell(&sg.vpc_name))?;
                sheet.write_string(row, 8, safe_spreadsheet_cell(&sg.description))?;
                row += 1;
            } else {
                for r in &rules {
                    sheet.write_number(row, 0, row as f64)?;
                    sheet.write_string(row, 1, safe_spreadsheet_cell(&sg.name))?;
                    sheet.write_string(row, 2, safe_spreadsheet_cell(&sg.sg_id))?;
                    sheet.write_string(row, 3, safe_spreadsheet_cell(&sg.vpc_name))?;
                    sheet.write_string(row, 4, safe_spreadsheet_cell(&r.direction))?;
                    sheet.write_string(
                        row,
                        5,
                        safe_spreadsheet_cell(&r.protocol.to_uppercase()),
                    )?;
                    sheet.write_string(
                        row,
                        6,
                        safe_spreadsheet_cell(if r.port.is_empty() { "All" } else { &r.port }),
                    )?;
                    sheet.write_string(row, 7, safe_spreadsheet_cell(&r.cidr_or_sg))?;
                    sheet.write_string(row, 8, safe_spreadsheet_cell(&r.note))?;
                    sheet.write_string(row, 9, safe_spreadsheet_cell(&r.rule_id))?;
                    row += 1;
                }
            }
        }
        sheet.autofit();
    }

    let services = cloud_services::project_services(&state.cipher, &mut db, project_id).await?;
    let mut vpc_names: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id, name FROM project_vpcs WHERE project_id = $1")
            .bind(project_id)
            .fetch_all(&mut *db)
            .await?;
    let subnet_names = project_subnets(&state.cipher, &mut db, project_id).await?;
    let mut server_names: Vec<(Uuid, String)> =
        sqlx::query_as("SELECT id, name FROM servers WHERE project_id = $1")
            .bind(project_id)
            .fetch_all(&mut *db)
            .await?;
    for (id, name) in &mut vpc_names {
        *name = state.cipher.decrypt_text(&format!("project_vpcs.name:{id}"), name)?;
    }
    for (id, name) in &mut server_names {
        *name = state.cipher.decrypt_text(&format!("servers.name:{id}"), name)?;
    }
    for (kind, title) in [
        ("load_balancer", "Load_Balancer"),
        ("object_storage", "Object_Storage"),
        ("file_storage", "File_Storage"),
        ("nas", "NAS"),
    ] {
        if !matches!(section, "all" | "services") && section != kind {
            continue;
        }
        let sheet = book.add_worksheet();
        sheet.set_name(title)?;
        let headers = [
            "STT",
            "Tên",
            "ID",
            "Region",
            "Trạng thái",
            "VPC",
            "Subnet",
            "Endpoint / VIP / Mount",
            "IP public",
            "Dung lượng (GB)",
            "Loại / Flavor",
            "Giao thức",
            "Listener",
            "Truy cập",
            "Mã hóa",
            "Storage class",
            "Đã dùng",
            "Số file",
            "Ghi chú",
        ];
        for (c, h) in headers.iter().enumerate() {
            sheet.write_string_with_format(0, c as u16, *h, &head)?;
        }
        for (i, r) in services.iter().filter(|r| r.kind == kind).enumerate() {
            let row = (i + 1) as u32;
            let d: cloud_services::ServiceDetails =
                serde_json::from_value(r.details.clone()).unwrap_or_default();
            let vpc = vpc_names.iter().find(|v| Some(v.0) == r.vpc_id).map_or("", |v| v.1.as_str());
            let subnet = subnet_names
                .iter()
                .find(|s| Some(s.id) == r.subnet_id)
                .map_or(String::new(), |s| format!("{} ({})", s.name, s.cidr));
            let listeners = d
                .listeners
                .iter()
                .map(|l| {
                    let targets: Vec<&str> = server_names
                        .iter()
                        .filter(|s| l.server_ids.contains(&s.0))
                        .map(|s| s.1.as_str())
                        .collect();
                    format!(
                        "{} {} -> {} [{}]",
                        l.protocol.to_uppercase(),
                        l.port,
                        l.target_port,
                        targets.join(", ")
                    )
                })
                .collect::<Vec<_>>()
                .join("; ");
            let access = if d.access_rules.is_empty() {
                d.access.clone()
            } else {
                d.access_rules
                    .iter()
                    .map(|a| format!("{} {}", a.cidr, a.level.to_uppercase()))
                    .collect::<Vec<_>>()
                    .join("; ")
            };
            sheet.write_number(row, 0, (i + 1) as f64)?;
            let cells = [
                r.name.as_str(),
                &r.external_id,
                &r.region,
                &r.status,
                vpc,
                &subnet,
                &r.endpoint,
                &r.public_ip,
            ];
            for (c, value) in cells.iter().enumerate() {
                sheet.write_string(row, (c + 1) as u16, safe_spreadsheet_cell(value))?;
            }
            if let Some(size) = r.size_gb {
                sheet.write_number(row, 9, size)?;
            }
            let cells = [
                d.flavor.as_str(),
                &d.protocol,
                &listeners,
                &access,
                &d.encryption,
                &d.storage_class,
                &d.used,
            ];
            for (c, value) in cells.iter().enumerate() {
                sheet.write_string(row, (c + 10) as u16, safe_spreadsheet_cell(value))?;
            }
            if let Some(objects) = d.objects {
                sheet.write_number(row, 17, objects as f64)?;
            }
            sheet.write_string(row, 18, safe_spreadsheet_cell(&r.note))?;
        }
        sheet.autofit();
    }

    let bytes = book.save_to_buffer()?;
    let filename = format!("cloud-{section}.xlsx");
    Ok((
        [
            (
                header::CONTENT_TYPE,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".to_string(),
            ),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{filename}\"")),
        ],
        bytes,
    ))
}
