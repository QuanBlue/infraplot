//! Project cloud services: load balancers, object storage, file storage and NAS.

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, patch},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::User,
    cloud_network::require_project_edit,
    crud::Edit,
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    ipam,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/projects/{id}/services", get(list).post(create))
        .route("/services/{id}", patch(update).delete(remove))
}

#[derive(Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct LbListener {
    pub protocol: String,
    pub port: String,
    #[serde(default)]
    pub target_port: String,
    #[serde(default)]
    pub server_ids: Vec<Uuid>,
}

#[derive(Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct FsAccessRule {
    pub cidr: String,
    /// `rw` or `ro`
    pub level: String,
}

/// Fields that only some kinds use; the rest stay empty.
#[derive(Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
#[serde(default)]
pub struct ServiceDetails {
    /// Load balancer type, or file system tier (Classic, ...).
    pub flavor: String,
    pub algorithm: String,
    pub listeners: Vec<LbListener>,
    /// Bucket access: `private` or `public`.
    pub access: String,
    pub encryption: String,
    pub storage_class: String,
    pub used: String,
    #[ts(type = "number | null")]
    pub objects: Option<i64>,
    pub ip_restriction: bool,
    /// `nfs`, `smb` or `iscsi`.
    pub protocol: String,
    pub zone: String,
    pub access_rules: Vec<FsAccessRule>,
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ProjectService {
    pub id: Uuid,
    pub project_id: Uuid,
    #[ts(type = "\"load_balancer\" | \"object_storage\" | \"file_storage\" | \"nas\"")]
    pub kind: String,
    pub name: String,
    pub external_id: String,
    pub region: String,
    #[ts(type = "\"active\" | \"pending\" | \"inactive\"")]
    pub status: String,
    pub vpc_id: Option<Uuid>,
    pub subnet_id: Option<Uuid>,
    pub endpoint: String,
    pub public_ip: String,
    pub size_gb: Option<i32>,
    #[ts(type = "ServiceDetails")]
    pub details: Value,
    pub note: String,
    pub version: i32,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ServiceInput {
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub external_id: String,
    #[serde(default)]
    pub region: String,
    pub status: String,
    #[serde(default)]
    pub vpc_id: Option<Uuid>,
    #[serde(default)]
    pub subnet_id: Option<Uuid>,
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub public_ip: String,
    #[serde(default)]
    pub size_gb: Option<i32>,
    #[serde(default)]
    pub details: ServiceDetails,
    #[serde(default)]
    pub note: String,
}

fn one_of(field: &'static str, value: &str, allowed: &[&str]) -> ApiResult<()> {
    if allowed.contains(&value) {
        Ok(())
    } else {
        Err(ApiError::invalid(field, format!("Giá trị \"{value}\" không hợp lệ.")))
    }
}

fn port(field: &'static str, value: &str) -> ApiResult<String> {
    match value.trim().parse::<u16>() {
        Ok(n) if n > 0 => Ok(n.to_string()),
        _ => Err(ApiError::invalid(field, "Port phải là số từ 1 đến 65535.")),
    }
}

async fn clean(db: &mut PgConnection, project_id: Uuid, input: &mut ServiceInput) -> ApiResult<()> {
    if input.details.listeners.len() > 100 {
        return Err(ApiError::invalid("listeners", "Tối đa 100 listener."));
    }
    one_of("kind", &input.kind, &["load_balancer", "object_storage", "file_storage", "nas"])?;
    one_of("status", &input.status, &["active", "pending", "inactive"])?;
    input.name = text("name", &input.name, 1, 150)?;
    input.external_id = text("external_id", &input.external_id, 0, 120)?;
    input.region = text("region", &input.region, 0, 100)?;
    input.endpoint = text("endpoint", &input.endpoint, 0, 300)?;
    input.public_ip = text("public_ip", &input.public_ip, 0, 60)?;
    input.note = text("note", &input.note, 0, 2000)?;
    if input.size_gb.is_some_and(|n| n <= 0) {
        return Err(ApiError::invalid("size_gb", "Dung lượng phải lớn hơn 0."));
    }
    if !input.public_ip.is_empty() {
        ipam::parse_ip("public_ip", &input.public_ip)?;
    }

    if let Some(vpc) = input.vpc_id {
        let ok: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM project_vpcs WHERE id = $1 AND project_id = $2)",
        )
        .bind(vpc)
        .bind(project_id)
        .fetch_one(&mut *db)
        .await?;
        if !ok {
            return Err(ApiError::invalid("vpc_id", "VPC không thuộc dự án này."));
        }
    }
    let mut subnet_cidr = None;
    if let Some(subnet) = input.subnet_id {
        let cidr: Option<String> =
            sqlx::query_scalar("SELECT cidr::text FROM prefixes WHERE id = $1 AND vpc_id = $2")
                .bind(subnet)
                .bind(input.vpc_id)
                .fetch_optional(&mut *db)
                .await?;
        subnet_cidr =
            Some(cidr.ok_or_else(|| {
                ApiError::invalid("subnet_id", "Subnet không thuộc VPC đã chọn.")
            })?);
    }

    let lb = input.kind == "load_balancer";
    let bucket = input.kind == "object_storage";
    let files = input.kind == "file_storage" || input.kind == "nas";
    let d = &mut input.details;
    d.flavor = text("flavor", &d.flavor, 0, 80)?;
    d.algorithm = text("algorithm", &d.algorithm, 0, 80)?;
    d.encryption = text("encryption", &d.encryption, 0, 80)?;
    d.storage_class = text("storage_class", &d.storage_class, 0, 80)?;
    d.used = text("used", &d.used, 0, 60)?;
    d.zone = text("zone", &d.zone, 0, 80)?;
    if d.objects.is_some_and(|n| n < 0) {
        return Err(ApiError::invalid("objects", "Số file không được âm."));
    }

    if lb {
        // The VIP is an address, and must sit in the chosen subnet.
        if !input.endpoint.is_empty() {
            ipam::parse_ip("endpoint", &input.endpoint)?;
            if let Some(cidr) = &subnet_cidr {
                let inside: bool = sqlx::query_scalar("SELECT $1::inet <<= $2::cidr")
                    .bind(&input.endpoint)
                    .bind(cidr)
                    .fetch_one(&mut *db)
                    .await?;
                if !inside {
                    return Err(ApiError::invalid(
                        "endpoint",
                        format!("VIP phải nằm trong Subnet ({cidr})."),
                    ));
                }
            }
        }
        for l in &mut d.listeners {
            one_of("listeners", &l.protocol, &["http", "https", "tcp", "udp"])?;
            l.port = port("listeners", &l.port)?;
            if !l.target_port.trim().is_empty() {
                l.target_port = port("listeners", &l.target_port)?;
            }
            l.server_ids.sort();
            l.server_ids.dedup();
            let found: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM servers WHERE project_id = $1 AND id = ANY($2)",
            )
            .bind(project_id)
            .bind(&l.server_ids)
            .fetch_one(&mut *db)
            .await?;
            if found != l.server_ids.len() as i64 {
                return Err(ApiError::invalid("listeners", "Server backend phải thuộc dự án này."));
            }
        }
        let mut seen: Vec<_> =
            d.listeners.iter().map(|l| (l.port.clone(), l.protocol == "udp")).collect();
        seen.sort();
        if seen.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err(ApiError::invalid("listeners", "Một port listener bị khai báo hai lần."));
        }
    } else {
        d.listeners.clear();
    }

    if bucket {
        one_of("access", &d.access, &["private", "public"])?;
    }
    if files {
        one_of("protocol", &d.protocol, &["nfs", "smb", "iscsi"])?;
        for rule in &mut d.access_rules {
            rule.cidr = ipam::check_cidr("access_rules", rule.cidr.trim())?;
            one_of("access_rules", &rule.level, &["rw", "ro"])?;
        }
    } else {
        d.access_rules.clear();
    }
    Ok(())
}

pub(crate) async fn project_services(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    project_id: Uuid,
) -> ApiResult<Vec<ProjectService>> {
    let services =
        sqlx::query_scalar("SELECT to_jsonb(rec) FROM project_services rec WHERE project_id = $1")
            .bind(project_id)
            .fetch_all(db)
            .await?;
    let mut services: Vec<ProjectService> = cipher.decode_all("project_services", services)?;
    services.sort_by_key(|r| (r.kind.clone(), r.name.to_lowercase()));
    Ok(services)
}

async fn list(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
) -> ApiResult<Json<Vec<ProjectService>>> {
    let mut db = state.db.acquire().await?;
    crate::projects::require_visible(&mut db, &user, project_id).await?;
    Ok(Json(project_services(&state.cipher, &mut db, project_id).await?))
}

const DUPLICATE: &str = "Dự án đã có dịch vụ cùng loại mang tên này.";

async fn create(
    user: User,
    State(state): State<AppState>,
    Path(project_id): Path<Uuid>,
    Body(mut input): Body<ServiceInput>,
) -> ApiResult<(StatusCode, Json<ProjectService>)> {
    let mut tx = state.db.begin().await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    clean(&mut tx, project_id, &mut input).await?;
    let id = Uuid::now_v7();
    let row = sqlx::query_scalar("INSERT INTO project_services (id, project_id, kind, name, external_id, region, status, vpc_id, subnet_id,
                                       endpoint, public_ip, size_gb, details, note,name_bidx)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,$15)
         RETURNING to_jsonb(project_services)",
    )
    .bind(id)
    .bind(project_id)
    .bind(&input.kind)
    .bind(state.cipher.encrypt_text(&format!("project_services.name:{id}"), &input.name)?)
    .bind(state.cipher.encrypt_text(&format!("project_services.external_id:{id}"), &input.external_id)?)
    .bind(state.cipher.encrypt_text(&format!("project_services.region:{id}"), &input.region)?)
    .bind(&input.status)
    .bind(input.vpc_id)
    .bind(input.subnet_id)
    .bind(state.cipher.encrypt_text(&format!("project_services.endpoint:{id}"), &input.endpoint)?)
    .bind(state.cipher.encrypt_text(&format!("project_services.public_ip:{id}"), &input.public_ip)?)
    .bind(input.size_gb)
    .bind(state.cipher.encrypt_json(&format!("project_services.details:{id}"), &json!(input.details))?)
    .bind(state.cipher.encrypt_text(&format!("project_services.note:{id}"), &input.note)?)
    .bind(state.cipher.index("project_services", "name", &input.name))
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate("name", DUPLICATE))?;
    let row: ProjectService = state.cipher.decode("project_services", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "create",
        &input.kind,
        id,
        json!({ "name": row.name }),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn update(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut input): Body<Edit<ServiceInput>>,
) -> ApiResult<Json<ProjectService>> {
    let mut tx = state.db.begin().await?;
    let (project_id, kind, version): (Uuid, String, i32) = sqlx::query_as(
        "SELECT project_id, kind, version FROM project_services WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    if version != input.version {
        return Err(ApiError::Stale);
    }
    input.data.kind = kind;
    clean(&mut tx, project_id, &mut input.data).await?;
    let data = &input.data;
    let row = sqlx::query_scalar(
        "UPDATE project_services
         SET name = $2, external_id = $3, region = $4, status = $5, vpc_id = $6, subnet_id = $7,
             endpoint = $8, public_ip = $9, size_gb = $10, details = $11, note = $12, name_bidx=$13,
             version = version + 1, updated_at = now()
         WHERE id = $1
         RETURNING to_jsonb(project_services)",
    )
    .bind(id)
    .bind(state.cipher.encrypt_text(&format!("project_services.name:{id}"), &data.name)?)
    .bind(
        state
            .cipher
            .encrypt_text(&format!("project_services.external_id:{id}"), &data.external_id)?,
    )
    .bind(state.cipher.encrypt_text(&format!("project_services.region:{id}"), &data.region)?)
    .bind(&data.status)
    .bind(data.vpc_id)
    .bind(data.subnet_id)
    .bind(state.cipher.encrypt_text(&format!("project_services.endpoint:{id}"), &data.endpoint)?)
    .bind(state.cipher.encrypt_text(&format!("project_services.public_ip:{id}"), &data.public_ip)?)
    .bind(data.size_gb)
    .bind(
        state
            .cipher
            .encrypt_json(&format!("project_services.details:{id}"), &json!(data.details))?,
    )
    .bind(state.cipher.encrypt_text(&format!("project_services.note:{id}"), &data.note)?)
    .bind(state.cipher.index("project_services", "name", &data.name))
    .fetch_one(&mut *tx)
    .await
    .map_err(on_duplicate("name", DUPLICATE))?;
    let row: ProjectService = state.cipher.decode("project_services", row)?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "update",
        &data.kind,
        id,
        json!({ "name": row.name }),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

async fn remove(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (project_id, kind, name): (Uuid, String, String) =
        sqlx::query_as("SELECT project_id, kind, name FROM project_services WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    require_project_edit(&mut tx, &user, project_id).await?;
    sqlx::query("DELETE FROM project_services WHERE id = $1").bind(id).execute(&mut *tx).await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "delete",
        &kind,
        id,
        json!({ "name": state.cipher.decrypt_text(&format!("project_services.name:{id}"),&name)? }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
