//! CSV import. Every row goes through the same checks as the form; a preview does the
//! real work and rolls it back.

use std::collections::HashMap;

use axum::{Json, Router, extract::State, routing::post};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sqlx::{Acquire, PgConnection};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState,
    assets::{self, AssetInput},
    auth::{Permission, User},
    directory::CatalogKind,
    error::{ApiError, ApiResult, Body, text},
    ipam::AssignedIp,
    servers::{self, Port, Protocol, ServerInput},
};

const MAX_ROWS: usize = 5000;

pub fn routes() -> Router<AppState> {
    Router::new().route("/import/servers", post(servers)).route("/import/assets", post(assets))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ImportRequest {
    csv: String,
    /// Add contacts and list entries that do not exist yet.
    create_missing: bool,
    /// False only checks the file.
    commit: bool,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ImportError {
    /// Line in the file, counting the header as line 1.
    line: usize,
    message: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ImportResult {
    rows: usize,
    errors: Vec<ImportError>,
    /// Whether the rows were saved. Nothing is saved while any row has an error.
    saved: bool,
}

type Cells = HashMap<String, String>;

fn parse(csv: &str, known: &[&str]) -> ApiResult<Vec<(usize, Cells)>> {
    // The reader miscounts lines that end the Windows way.
    let csv = csv.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let header = csv.lines().next().unwrap_or_default();
    // Excel writes semicolons in many regions.
    let delimiter =
        if header.matches(';').count() > header.matches(',').count() { b';' } else { b',' };
    let mut reader =
        ::csv::ReaderBuilder::new().delimiter(delimiter).flexible(true).from_reader(csv.as_bytes());
    let bad =
        |error: ::csv::Error| ApiError::invalid("csv", format!("Không đọc được file: {error}"));
    let columns: Vec<String> =
        reader.headers().map_err(bad)?.iter().map(|name| name.trim().to_lowercase()).collect();
    if let Some(unknown) = columns.iter().find(|name| !known.contains(&name.as_str())) {
        let message =
            format!("Cột \"{unknown}\" không được hỗ trợ. Các cột: {}.", known.join(", "));
        return Err(ApiError::invalid("csv", message));
    }
    let mut rows = Vec::new();
    for record in reader.records() {
        let record = record.map_err(bad)?;
        if record.iter().all(|cell| cell.trim().is_empty()) {
            continue;
        }
        let line = record.position().map_or(0, |position| position.line() as usize);
        let cells = columns.iter().cloned().zip(record.iter().map(unescape)).collect();
        rows.push((line, cells));
        if rows.len() > MAX_ROWS {
            return Err(ApiError::invalid("csv", format!("Mỗi lần nhập tối đa {MAX_ROWS} dòng.")));
        }
    }
    if rows.is_empty() {
        return Err(ApiError::invalid("csv", "File không có dòng dữ liệu nào."));
    }
    Ok(rows)
}

/// Undoes the apostrophe our own export puts before text that looks like a formula.
fn unescape(cell: &str) -> String {
    let cell = cell.trim();
    match cell.strip_prefix('\'') {
        Some(rest) if rest.starts_with(['=', '+', '-', '@']) => rest.to_owned(),
        _ => cell.to_owned(),
    }
}

struct Row<'a> {
    db: &'a mut PgConnection,
    cells: &'a Cells,
    create_missing: bool,
}

impl Row<'_> {
    fn get(&self, column: &str) -> &str {
        self.cells.get(column).map_or("", String::as_str)
    }

    fn number<T: std::str::FromStr>(&self, column: &'static str) -> ApiResult<Option<T>> {
        match self.get(column) {
            "" => Ok(None),
            value => value.parse().map(Some).map_err(|_| {
                ApiError::invalid(column, format!("{column}: \"{value}\" không phải số."))
            }),
        }
    }

    /// Reads one of our fixed values, such as a status.
    fn choice<T: DeserializeOwned>(&self, column: &'static str, default: &str) -> ApiResult<T> {
        let value = match self.get(column) {
            "" => default.to_owned(),
            value => value.to_lowercase(),
        };
        serde_json::from_value(json!(value))
            .map_err(|_| ApiError::invalid(column, format!("{column}: \"{value}\" không đúng.")))
    }

    async fn catalog(
        &mut self,
        column: &'static str,
        kind: CatalogKind,
    ) -> ApiResult<Option<Uuid>> {
        let name = text(column, self.get(column), 0, 100)?;
        if name.is_empty() {
            return Ok(None);
        }
        let found: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM catalog WHERE kind = $1 AND lower(name) = lower($2)",
        )
        .bind(kind)
        .bind(&name)
        .fetch_optional(&mut *self.db)
        .await?;
        match found {
            Some(id) => Ok(Some(id)),
            // A new source is never guessed: whether it is a cloud decides if VMID is required.
            None if self.create_missing && kind != CatalogKind::Source => {
                let id = Uuid::now_v7();
                sqlx::query("INSERT INTO catalog (id, kind, name) VALUES ($1, $2, $3)")
                    .bind(id)
                    .bind(kind)
                    .bind(&name)
                    .execute(&mut *self.db)
                    .await?;
                Ok(Some(id))
            }
            None => Err(missing(column, &name)),
        }
    }

    async fn contact(&mut self, column: &'static str) -> ApiResult<Option<Uuid>> {
        let name = text(column, self.get(column), 0, 200)?;
        if name.is_empty() {
            return Ok(None);
        }
        let found: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM contacts WHERE lower(email) = lower($1) OR lower(name) = lower($1)
             ORDER BY lower(email) = lower($1) DESC LIMIT 2",
        )
        .bind(&name)
        .fetch_all(&mut *self.db)
        .await?;
        match found[..] {
            [id] => Ok(Some(id)),
            [_, _, ..] if !name.contains('@') => {
                let message = format!("{column}: có nhiều người tên \"{name}\". Hãy dùng email.");
                Err(ApiError::invalid(column, message))
            }
            [id, ..] => Ok(Some(id)),
            [] if self.create_missing => {
                let id = Uuid::now_v7();
                let email = if name.contains('@') { name.to_lowercase() } else { String::new() };
                sqlx::query(
                    "INSERT INTO contacts (id, kind, name, email) VALUES ($1, 'person', $2, $3)",
                )
                .bind(id)
                .bind(&name)
                .bind(email)
                .execute(&mut *self.db)
                .await?;
                Ok(Some(id))
            }
            [] => Err(missing(column, &name)),
        }
    }

    async fn named(&mut self, column: &'static str, sql: &'static str) -> ApiResult<Uuid> {
        let name = self.get(column).to_owned();
        if name.is_empty() {
            return Err(empty(column));
        }
        let found = sqlx::query_scalar(sql).bind(&name).fetch_optional(&mut *self.db).await?;
        found.ok_or_else(|| missing(column, &name))
    }
}

fn missing(column: &'static str, name: &str) -> ApiError {
    ApiError::invalid(column, format!("{column}: chưa có \"{name}\"."))
}

fn empty(column: &'static str) -> ApiError {
    ApiError::invalid(column, format!("{column}: không được để trống."))
}

/// `443/tcp, 53/udp, 22` — the protocol defaults to TCP.
fn ports(value: &str) -> ApiResult<Vec<Port>> {
    let bad = |item: &str| ApiError::invalid("ports", format!("ports: \"{item}\" không đúng."));
    value
        .split([',', ';', ' '])
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(|item| {
            let (port, protocol) = item.split_once('/').unwrap_or((item, "tcp"));
            let protocol = match protocol.to_lowercase().as_str() {
                "tcp" => Protocol::Tcp,
                "udp" => Protocol::Udp,
                _ => return Err(bad(item)),
            };
            let port = port.parse().map_err(|_| bad(item))?;
            Ok(Port { port, protocol, service: String::new(), allowed_from: String::new() })
        })
        .collect()
}

const SERVER_COLUMNS: [&str; 20] = [
    "name",
    "vmid",
    "source",
    "project",
    "owner",
    "bo",
    "role",
    "location",
    "environment",
    "status",
    "network",
    "ips",
    "ports",
    "os",
    "cpu",
    "ram_gb",
    "disk_gb",
    "access",
    "note",
    "review_months",
];

async fn server(user: &User, mut row: Row<'_>) -> ApiResult<()> {
    let required = |column| move || empty(column);
    let source_id =
        row.catalog("source", CatalogKind::Source).await?.ok_or_else(required("source"))?;
    let role_id =
        row.catalog("role", CatalogKind::ServerRole).await?.ok_or_else(required("role"))?;
    let location_id = row.catalog("location", CatalogKind::Location).await?;
    let project_id =
        row.named("project", "SELECT id FROM projects WHERE lower(code) = lower($1)").await?;
    let owner_id = row.contact("owner").await?.ok_or_else(required("owner"))?;
    let bo_id = row.contact("bo").await?.ok_or_else(required("bo"))?;
    let addresses: Vec<String> = row
        .get("ips")
        .split([',', ';', ' '])
        .filter(|ip| !ip.is_empty())
        .map(str::to_owned)
        .collect();
    let mut ips = Vec::new();
    if !addresses.is_empty() {
        let network_id =
            row.named("network", "SELECT id FROM networks WHERE lower(name) = lower($1)").await?;
        // The first address in the cell is the main one.
        ips.extend(addresses.into_iter().enumerate().map(|(index, address)| AssignedIp {
            network_id,
            address,
            is_primary: index == 0,
            note: String::new(),
        }));
    }
    let input = ServerInput {
        name: row.get("name").into(),
        vmid: row.get("vmid").into(),
        source_id,
        project_id,
        owner_id,
        bo_id,
        role_id,
        location_id,
        environment: row.choice("environment", "production")?,
        status: row.choice("status", "active")?,
        os: row.get("os").into(),
        cpu: row.number("cpu")?,
        ram_gb: row.number("ram_gb")?,
        disk_gb: row.number("disk_gb")?,
        access: row.get("access").into(),
        note: row.get("note").into(),
        review_months: row.number("review_months")?.unwrap_or_else(servers::default_review_months),
        ips,
        ports: ports(row.get("ports"))?,
        depends_on: Vec::new(),
    };
    servers::save(row.db, user, None, input).await?;
    Ok(())
}

const ASSET_COLUMNS: [&str; 12] = [
    "tag",
    "type",
    "model",
    "serial",
    "status",
    "holder",
    "location",
    "purchased_on",
    "price",
    "supplier",
    "warranty_until",
    "note",
];

async fn asset(user: &User, mut row: Row<'_>) -> ApiResult<()> {
    let type_id =
        row.catalog("type", CatalogKind::AssetType).await?.ok_or_else(|| empty("type"))?;
    let location_id = row.catalog("location", CatalogKind::Location).await?;
    let holder = row.contact("holder").await?;
    let date = |column: &'static str| match row.get(column) {
        "" => Ok(None),
        value => value.parse().map(Some).map_err(|_| {
            ApiError::invalid(column, format!("{column}: ngày phải có dạng 2026-12-31."))
        }),
    };
    let status: Value =
        row.choice("status", if holder.is_some() { "in_use" } else { "in_stock" })?;
    if (status == "in_use") != holder.is_some() {
        let message = "status: chỉ thiết bị đang có người giữ mới là in_use.";
        return Err(ApiError::invalid("status", message));
    }
    let input = AssetInput {
        tag: row.get("tag").into(),
        type_id,
        model: row.get("model").into(),
        serial: row.get("serial").into(),
        status: match holder {
            Some(_) => assets::AssetStatus::InStock,
            None => row.choice("status", "in_stock")?,
        },
        location_id,
        purchased_on: date("purchased_on")?,
        price: row.number("price")?,
        supplier: row.get("supplier").into(),
        warranty_until: date("warranty_until")?,
        note: row.get("note").into(),
    };
    let (id, version) = assets::save(row.db, user, None, input).await?;
    if let Some(holder) = holder {
        assets::hand_over(row.db, user, id, version, holder, "").await?;
    }
    Ok(())
}

macro_rules! importer {
    ($name:ident, $permission:expr, $columns:expr, $row:ident) => {
        async fn $name(
            user: User,
            State(state): State<AppState>,
            Body(input): Body<ImportRequest>,
        ) -> ApiResult<Json<ImportResult>> {
            user.require($permission)?;
            let rows = parse(&input.csv, &$columns)?;
            let mut errors = Vec::new();
            let mut tx = state.db.begin().await?;
            for (line, cells) in &rows {
                // A savepoint per row, so one bad row does not hide the next problem.
                let mut point = tx.begin().await?;
                let row = Row { db: &mut point, cells, create_missing: input.create_missing };
                match $row(&user, row).await {
                    Ok(()) => point.commit().await?,
                    Err(ApiError::Internal(error)) => return Err(ApiError::Internal(error)),
                    Err(error) => {
                        point.rollback().await?;
                        errors.push(ImportError { line: *line, message: error.to_string() });
                    }
                }
            }
            let saved = input.commit && errors.is_empty();
            if saved {
                tx.commit().await?
            } else {
                tx.rollback().await?
            }
            Ok(Json(ImportResult { rows: rows.len(), errors, saved }))
        }
    };
}
importer!(servers, Permission::ServersEdit, SERVER_COLUMNS, server);
importer!(assets, Permission::AssetsEdit, ASSET_COLUMNS, asset);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_excel_files() {
        let rows =
            parse("\u{feff}Name;VMID\r\nweb;'-1\r\n;\r\ndb;007\r\n", &["name", "vmid"]).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].0, rows[0].1["vmid"].as_str()), (2, "-1"));
        assert_eq!((rows[1].0, rows[1].1["vmid"].as_str()), (4, "007"));
        assert!(parse("name,oops\na,b", &["name"]).is_err());
        assert!(parse("name\n", &["name"]).is_err());
    }

    #[test]
    fn reads_ports() {
        let parsed = ports("443/tcp, 53/UDP,22").unwrap();
        let shown: Vec<_> = parsed.iter().map(|p| (p.port, p.protocol)).collect();
        assert_eq!(shown, [(443, Protocol::Tcp), (53, Protocol::Udp), (22, Protocol::Tcp)]);
        assert!(ports("http").is_err());
        assert!(ports("1/icmp").is_err());
    }
}
