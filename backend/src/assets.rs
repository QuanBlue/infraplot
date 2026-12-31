//! Computers and other devices: who holds them, handing over, returning and stock-taking.

use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
    routing::{get, post, put},
};
use chrono::{DateTime, NaiveDate, Utc};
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
        .route("/assets", get(list).post(create))
        .route("/assets/{id}", get(read).patch(change))
        .route("/assets/{id}/hand-over", post(hand_over_route))
        .route("/assets/{id}/return", post(take_back))
        .route("/assets/{id}/ips", put(set_ips))
        .route("/assets/{id}/qr", get(qr))
        .route("/my/assets", get(mine))
        .route("/my/assets/{id}/confirm", post(confirm))
        .route("/inventories", get(inventories).post(start_inventory))
        .route("/inventories/{id}", get(inventory))
        .route("/inventories/{id}/items/{asset}", put(check_item))
        .route("/inventories/{id}/close", post(close_inventory))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum AssetStatus {
    InStock,
    InUse,
    Repair,
    Lost,
    Retired,
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AssetRow {
    id: Uuid,
    tag: String,
    type_id: Uuid,
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    kind: String,
    model: String,
    serial: String,
    status: AssetStatus,
    holder_id: Option<Uuid>,
    holder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    holder_account: Option<String>,
    department: Option<String>,
    location_id: Option<Uuid>,
    location: Option<String>,
    purchased_on: Option<NaiveDate>,
    #[ts(type = "number | null")]
    price: Option<i64>,
    currency: String,
    supplier: String,
    warranty_until: Option<NaiveDate>,
    note: String,
    version: i32,
    updated_at: DateTime<Utc>,
}

fn default_currency() -> String {
    "VND".into()
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AssetInput {
    pub tag: String,
    pub type_id: Uuid,
    pub model: String,
    pub serial: String,
    pub status: AssetStatus,
    pub location_id: Option<Uuid>,
    pub purchased_on: Option<NaiveDate>,
    #[ts(type = "number | null")]
    pub price: Option<i64>,
    #[serde(default = "default_currency")]
    pub currency: String,
    pub supplier: String,
    pub warranty_until: Option<NaiveDate>,
    pub note: String,
}

const TABLE: Table = table!(
    "asset",
    "assets",
    "tag, tag_bidx, type_id, model, serial, serial_bidx, status, location_id, purchased_on, price, currency, supplier,
     warranty_until, note",
    "",
    ("tag", "Mã tài sản hoặc serial này đã tồn tại.")
);

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<AssetRow>>> {
    user.require(Permission::AssetsView)?;
    let assets =
        sqlx::query_scalar("SELECT to_jsonb(rec) FROM asset_rows rec").fetch_all(&state.db).await?;
    let mut assets: Vec<AssetRow> = state.cipher.decode_all("assets", assets)?;
    let accounts = crate::directory::contact_accounts(
        &mut *state.db.acquire().await?,
        &state.cipher,
        assets.iter().filter_map(|row| row.holder_id).collect(),
    )
    .await?;
    for row in &mut assets {
        row.holder_account = row.holder_id.and_then(|id| accounts.get(&id)).cloned();
    }
    assets.sort_by_key(|r| r.tag.to_lowercase());
    Ok(Json(assets))
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Assignment {
    contact_id: Uuid,
    id: Uuid,
    contact: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    contact_account: Option<String>,
    note: String,
    assigned_by: String,
    assigned_at: DateTime<Utc>,
    confirmed_at: Option<DateTime<Utc>>,
    returned_by: Option<String>,
    returned_at: Option<DateTime<Utc>>,
    return_note: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AssetDetail {
    asset: AssetRow,
    ips: Vec<AssignedIp>,
    assignments: Vec<Assignment>,
}

async fn read(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<AssetDetail>> {
    user.require(Permission::AssetsView)?;
    let mut db = state.db.acquire().await?;
    let asset = sqlx::query_scalar("SELECT to_jsonb(rec) FROM asset_rows rec WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    let mut asset: AssetRow = state.cipher.decode("assets", asset)?;
    let assignments = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT a.*, c.name AS contact FROM asset_assignments a
         JOIN contacts c ON c.id = a.contact_id
         WHERE a.asset_id = $1 ORDER BY a.assigned_at DESC) rec",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    let mut assignments: Vec<Assignment> =
        state.cipher.decode_all("asset_assignments", assignments)?;
    let accounts = crate::directory::contact_accounts(
        &mut db,
        &state.cipher,
        asset.holder_id.into_iter().chain(assignments.iter().map(|row| row.contact_id)).collect(),
    )
    .await?;
    asset.holder_account = asset.holder_id.and_then(|id| accounts.get(&id)).cloned();
    for row in &mut assignments {
        row.contact_account = accounts.get(&row.contact_id).cloned();
    }
    let ips = ipam::assigned(&state.cipher, &mut db, IpOwner::Asset(id)).await?;
    Ok(Json(AssetDetail { asset, ips, assignments }))
}

fn version_of(row: &Value) -> i32 {
    row["version"].as_i64().unwrap_or_default() as i32
}

pub async fn save(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    user: &User,
    existing: Option<(Uuid, i32)>,
    mut input: AssetInput,
) -> ApiResult<(Uuid, i32)> {
    user.require(Permission::AssetsEdit)?;
    input.tag = text("tag", &input.tag, 1, 100)?;
    input.model = text("model", &input.model, 0, 200)?;
    input.serial = text("serial", &input.serial, 0, 200)?;
    input.supplier = text("supplier", &input.supplier, 0, 200)?;
    input.note = text("note", &input.note, 0, 5000)?;
    if input.price.is_some_and(|price| price < 0) {
        return Err(ApiError::invalid("price", "Giá không được âm."));
    }
    let currency = input.currency.trim().to_ascii_uppercase();
    input.currency = if currency.is_empty() {
        default_currency()
    } else if currency.len() <= 10 && currency.chars().all(|c| c.is_ascii_uppercase()) {
        currency
    } else {
        return Err(ApiError::invalid("currency", "Đơn vị tiền tệ không hợp lệ."));
    };
    check_catalog(db, "type_id", CatalogKind::AssetType, input.type_id).await?;
    if let Some(location) = input.location_id {
        check_catalog(db, "location_id", CatalogKind::Location, location).await?;
    }
    let before = match existing {
        Some((id, version)) => Some((id, crud::lock(cipher, db, &TABLE, id, version).await?)),
        None => None,
    };
    // Only handing over and returning move a device in or out of use.
    let was_in_use = before.as_ref().is_some_and(|(_, row)| row["status"] == "in_use");
    if was_in_use != (input.status == AssetStatus::InUse) {
        let message = "Hãy dùng Bàn giao hoặc Thu hồi để đổi trạng thái đang sử dụng.";
        return Err(ApiError::invalid("status", message));
    }
    let (id, after, action, detail) = match before {
        Some((id, before)) => {
            let after = crud::update(cipher, db, &TABLE, id, &input).await?;
            sqlx::query("UPDATE assets SET updated_at = now() WHERE id = $1")
                .bind(id)
                .execute(&mut *db)
                .await?;
            let detail = json!({ "before": before, "after": after });
            (id, after, "update", detail)
        }
        None => {
            let id = Uuid::now_v7();
            let row = crud::insert(cipher, db, &TABLE, id, &input).await?;
            (id, row.clone(), "create", row)
        }
    };
    audit::record(cipher, db, Some(user), action, "asset", id, detail).await?;
    Ok((id, version_of(&after)))
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct SavedAsset {
    id: Uuid,
}

async fn create(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<AssetInput>,
) -> ApiResult<(StatusCode, Json<SavedAsset>)> {
    let mut tx = state.db.begin().await?;
    let (id, _) = save(&state.cipher, &mut tx, &user, None, input).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(SavedAsset { id })))
}

async fn change(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<Edit<AssetInput>>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    save(&state.cipher, &mut tx, &user, Some((id, input.version)), input.data).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn hand_over(
    cipher: &crate::crypto::Cipher,
    db: &mut PgConnection,
    user: &User,
    id: Uuid,
    version: i32,
    contact: Uuid,
    note: &str,
) -> ApiResult<()> {
    user.require(Permission::AssetsEdit)?;
    let note = text("note", note, 0, 5000)?;
    let before = crud::lock(cipher, db, &TABLE, id, version).await?;
    if before["status"] != "in_stock" {
        return Err(ApiError::invalid("contact_id", "Chỉ bàn giao được thiết bị đang trong kho."));
    }
    check_contact(db, "contact_id", contact).await?;
    sqlx::query(
        "UPDATE assets SET status = 'in_use', holder_id = $2, version = version + 1,
                updated_at = now() WHERE id = $1",
    )
    .bind(id)
    .bind(contact)
    .execute(&mut *db)
    .await?;
    let assignment = Uuid::now_v7();
    let holder: String = sqlx::query_scalar(
        "INSERT INTO asset_assignments (id, asset_id, contact_id, note, assigned_by,return_note)
         VALUES ($1, $2, $3, $4, $5,$6)
         RETURNING (SELECT name FROM contacts WHERE id = contact_id)",
    )
    .bind(assignment)
    .bind(id)
    .bind(contact)
    .bind(cipher.encrypt_text(&format!("asset_assignments.note:{assignment}"), &note)?)
    .bind(cipher.encrypt_text(&format!("asset_assignments.assigned_by:{assignment}"), &user.email)?)
    .bind(cipher.encrypt_text(&format!("asset_assignments.return_note:{assignment}"), "")?)
    .fetch_one(&mut *db)
    .await?;
    let holder = cipher.decrypt_text(&format!("contacts.name:{contact}"), &holder)?;
    let detail = json!({ "tag": before["tag"], "holder": holder, "note": note });
    audit::record(cipher, db, Some(user), "hand_over", "asset", id, detail).await
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct HandOver {
    contact_id: Uuid,
    note: String,
    version: i32,
}

async fn hand_over_route(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<HandOver>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    hand_over(&state.cipher, &mut tx, &user, id, input.version, input.contact_id, &input.note)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Return {
    /// Where the device goes: stock, repair, lost or retired.
    status: AssetStatus,
    note: String,
    version: i32,
}

async fn take_back(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(input): Body<Return>,
) -> ApiResult<StatusCode> {
    user.require(Permission::AssetsEdit)?;
    let note = text("note", &input.note, 0, 5000)?;
    let mut tx = state.db.begin().await?;
    let before = crud::lock(&state.cipher, &mut tx, &TABLE, id, input.version).await?;
    if before["status"] != "in_use" || input.status == AssetStatus::InUse {
        return Err(ApiError::invalid("status", "Chỉ thu hồi được thiết bị đang có người giữ."));
    }
    sqlx::query(
        "UPDATE assets SET status = $2, holder_id = NULL, version = version + 1,
                updated_at = now() WHERE id = $1",
    )
    .bind(id)
    .bind(input.status)
    .execute(&mut *tx)
    .await?;
    let (assignment,contact):(Uuid,Uuid)=sqlx::query_as("SELECT id,contact_id FROM asset_assignments WHERE asset_id=$1 AND returned_at IS NULL FOR UPDATE").bind(id).fetch_one(&mut *tx).await?;
    let holder: String = sqlx::query_scalar(
        "UPDATE asset_assignments SET returned_at = now(), returned_by = $2, return_note = $3
         WHERE asset_id = $1 AND returned_at IS NULL
         RETURNING (SELECT name FROM contacts WHERE id = contact_id)",
    )
    .bind(id)
    .bind(
        state
            .cipher
            .encrypt_text(&format!("asset_assignments.returned_by:{assignment}"), &user.email)?,
    )
    .bind(state.cipher.encrypt_text(&format!("asset_assignments.return_note:{assignment}"), &note)?)
    .fetch_one(&mut *tx)
    .await?;
    let holder = state.cipher.decrypt_text(&format!("contacts.name:{contact}"), &holder)?;
    let detail =
        json!({ "tag": before["tag"], "holder": holder, "status": input.status, "note": note });
    audit::record(&state.cipher, &mut tx, Some(&user), "return", "asset", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn set_ips(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Body(mut ips): Body<Vec<AssignedIp>>,
) -> ApiResult<StatusCode> {
    user.require(Permission::AssetsView)?;
    user.require(Permission::NetworksEdit)?;
    // "Main address" only means something for servers.
    ips.iter_mut().for_each(|ip| ip.is_primary = false);
    let mut tx = state.db.begin().await?;
    let tag: String = sqlx::query_scalar("SELECT tag FROM assets WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let tag = state.cipher.decrypt_text(&format!("assets.tag:{id}"), &tag)?;
    ipam::assign(&state.cipher, &mut tx, &user, IpOwner::Asset(id), &ips).await?;
    let addresses: Vec<_> = ips.iter().map(|ip| &ip.address).collect();
    let detail = json!({ "tag": tag, "ips": addresses });
    audit::record(&state.cipher, &mut tx, Some(&user), "set_ips", "asset", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// QR code that opens the asset's page, for printed labels.
async fn qr(
    user: User,
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> ApiResult<impl IntoResponse> {
    user.require(Permission::AssetsView)?;
    sqlx::query("SELECT 1 FROM assets WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    let host = headers.get(header::HOST).and_then(|value| value.to_str().ok()).unwrap_or_default();
    let scheme = if state.secure_cookies { "https" } else { "http" };
    let svg = qrcode::QrCode::new(format!("{scheme}://{host}/assets/{id}"))
        .map_err(|error| ApiError::internal(error.to_string()))?
        .render::<qrcode::render::svg::Color>()
        .build();
    Ok(([(header::CONTENT_TYPE, "image/svg+xml")], svg))
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct MyAsset {
    id: Uuid,
    assignment_id: Uuid,
    tag: String,
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    kind: String,
    model: String,
    serial: String,
    assigned_at: DateTime<Utc>,
    confirmed_at: Option<DateTime<Utc>>,
}

/// Devices handed to the contact that has the signed-in user's email.
async fn mine(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<MyAsset>>> {
    let rows: Vec<(Value, Uuid, String)> = sqlx::query_as(
        "SELECT to_jsonb(rec), c.id, c.email FROM asset_assignments x
         JOIN asset_rows a ON a.id = x.asset_id
         JOIN contacts c ON c.id = x.contact_id
         CROSS JOIN LATERAL (SELECT a.id, a.type_id, x.id AS assignment_id, a.tag,
                                    a.type, a.model, a.serial, x.assigned_at, x.confirmed_at) rec
         WHERE x.returned_at IS NULL AND c.email_bidx = $1",
    )
    .bind(state.cipher.index("contacts", "email", &user.email))
    .fetch_all(&state.db)
    .await?;
    // An index match only selects candidates. Authenticate the owner's address too.
    let mut assets: Vec<MyAsset> = Vec::with_capacity(rows.len());
    for (row, contact, email) in rows {
        if state.cipher.decrypt_text(&format!("contacts.email:{contact}"), &email)? == user.email {
            assets.push(state.cipher.decode("assets", row)?);
        }
    }
    assets.sort_by_key(|r| r.tag.to_lowercase());
    Ok(Json(assets))
}

async fn confirm(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let (asset, contact, email): (Uuid, Uuid, String) = sqlx::query_as(
        "UPDATE asset_assignments x SET confirmed_at = coalesce(x.confirmed_at, now())
         FROM contacts c WHERE x.id = $1 AND c.id = x.contact_id AND c.email_bidx = $2
           AND x.returned_at IS NULL RETURNING x.asset_id, c.id, c.email",
    )
    .bind(id)
    .bind(state.cipher.index("contacts", "email", &user.email))
    .fetch_one(&mut *tx)
    .await?;
    if state.cipher.decrypt_text(&format!("contacts.email:{contact}"), &email)? != user.email {
        return Err(ApiError::NotFound);
    }
    audit::record(&state.cipher, &mut tx, Some(&user), "confirm", "asset", asset, json!({}))
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct InventorySummary {
    id: Uuid,
    name: String,
    created_by: String,
    created_at: DateTime<Utc>,
    closed_at: Option<DateTime<Utc>>,
    #[ts(type = "number")]
    total: i64,
    #[ts(type = "number")]
    checked: i64,
    #[ts(type = "number")]
    problems: i64,
}

async fn inventories(
    user: User,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<InventorySummary>>> {
    user.require(Permission::AssetsView)?;
    let rows = sqlx::query_scalar(
        "SELECT to_jsonb(rec) FROM (SELECT v.*, count(i.asset_id) AS total,
                count(*) FILTER (WHERE i.result <> 'pending') AS checked,
                count(*) FILTER (WHERE i.result IN ('missing', 'mismatch')) AS problems
         FROM inventories v LEFT JOIN inventory_items i ON i.inventory_id = v.id
         GROUP BY v.id ORDER BY v.created_at DESC) rec",
    )
    .fetch_all(&state.db)
    .await?;
    let rows: Vec<InventorySummary> = state.cipher.decode_all("inventories", rows)?;
    Ok(Json(rows))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct NewInventory {
    name: String,
    /// Check only one location. Everything when missing.
    location_id: Option<Uuid>,
}

async fn start_inventory(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<NewInventory>,
) -> ApiResult<(StatusCode, Json<SavedAsset>)> {
    user.require(Permission::AssetsEdit)?;
    let name = text("name", &input.name, 1, 200)?;
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO inventories (id, name, created_by) VALUES ($1, $2, $3)")
        .bind(id)
        .bind(state.cipher.encrypt_text(&format!("inventories.name:{id}"), &name)?)
        .bind(state.cipher.encrypt_text(&format!("inventories.created_by:{id}"), &user.email)?)
        .execute(&mut *tx)
        .await?;
    let assets:Vec<Uuid>=sqlx::query_scalar("SELECT id FROM assets WHERE status NOT IN ('retired','lost') AND ($1::uuid IS NULL OR location_id=$1)").bind(input.location_id).fetch_all(&mut *tx).await?;
    if assets.is_empty() {
        return Err(ApiError::invalid("location_id", "Không có thiết bị nào để kiểm kê."));
    }
    let notes = assets
        .iter()
        .map(|asset| state.cipher.encrypt_text(&format!("inventory_items.note:{id}:{asset}"), ""))
        .collect::<ApiResult<Vec<_>>>()?;
    let added=sqlx::query("INSERT INTO inventory_items(inventory_id,asset_id,note) SELECT $1,* FROM unnest($2::uuid[],$3::text[])").bind(id).bind(assets).bind(notes).execute(&mut *tx).await?;
    let detail = json!({ "name": name, "items": added.rows_affected() });
    audit::record(&state.cipher, &mut tx, Some(&user), "create", "inventory", id, detail).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(SavedAsset { id })))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, TS)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum CheckResult {
    Pending,
    Found,
    Missing,
    /// Present, but the holder, location or details differ.
    Mismatch,
}

#[derive(Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct InventoryItem {
    holder_id: Option<Uuid>,
    asset_id: Uuid,
    tag: String,
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    kind: String,
    model: String,
    holder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    #[sqlx(default)]
    holder_account: Option<String>,
    location: Option<String>,
    result: CheckResult,
    note: String,
    checked_by: Option<String>,
}

async fn inventory(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<InventoryItem>>> {
    user.require(Permission::AssetsView)?;
    sqlx::query("SELECT 1 FROM inventories WHERE id = $1").bind(id).fetch_one(&state.db).await?;
    let items = sqlx::query_scalar("SELECT to_jsonb(rec) FROM (SELECT i.inventory_id,a.holder_id,a.type_id,a.location_id,i.asset_id, a.tag, a.type, a.model, a.holder, a.location, i.result, i.note,
                i.checked_by
         FROM inventory_items i JOIN asset_rows a ON a.id = i.asset_id
         WHERE i.inventory_id = $1) rec",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let mut items: Vec<InventoryItem> = state.cipher.decode_all("inventory_items", items)?;
    let accounts = crate::directory::contact_accounts(
        &mut *state.db.acquire().await?,
        &state.cipher,
        items.iter().filter_map(|row| row.holder_id).collect(),
    )
    .await?;
    for row in &mut items {
        row.holder_account = row.holder_id.and_then(|id| accounts.get(&id)).cloned();
    }
    items.sort_by_key(|r| r.tag.to_lowercase());
    Ok(Json(items))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ItemCheck {
    result: CheckResult,
    note: String,
}

async fn check_item(
    user: User,
    State(state): State<AppState>,
    Path((id, asset)): Path<(Uuid, Uuid)>,
    Body(input): Body<ItemCheck>,
) -> ApiResult<StatusCode> {
    user.require(Permission::AssetsEdit)?;
    let note = text("note", &input.note, 0, 1000)?;
    let mut tx = state.db.begin().await?;
    lock_open(&mut tx, id).await?;
    let updated = sqlx::query(
        "UPDATE inventory_items SET result = $3, note = $4, checked_by = $5, checked_at = now()
         WHERE inventory_id = $1 AND asset_id = $2",
    )
    .bind(id)
    .bind(asset)
    .bind(input.result)
    .bind(state.cipher.encrypt_text(&format!("inventory_items.note:{id}:{asset}"), &note)?)
    .bind(
        state
            .cipher
            .encrypt_text(&format!("inventory_items.checked_by:{id}:{asset}"), &user.email)?,
    )
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Results of a closed stock-take can no longer change.
async fn lock_open(db: &mut PgConnection, id: Uuid) -> ApiResult<String> {
    let (name, closed): (String, bool) = sqlx::query_as(
        "SELECT name, closed_at IS NOT NULL FROM inventories WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(db)
    .await?;
    if closed {
        Err(ApiError::invalid("result", "Đợt kiểm kê đã đóng."))
    } else {
        Ok(name)
    }
}

async fn close_inventory(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    user.require(Permission::AssetsEdit)?;
    let mut tx = state.db.begin().await?;
    let name = lock_open(&mut tx, id).await?;
    let name = state.cipher.decrypt_text(&format!("inventories.name:{id}"), &name)?;
    sqlx::query("UPDATE inventories SET closed_at = now() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &state.cipher,
        &mut tx,
        Some(&user),
        "close",
        "inventory",
        id,
        json!({ "name": name }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
