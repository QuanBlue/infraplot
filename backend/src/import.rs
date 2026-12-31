//! CSV import. Every row goes through the same checks as the form; a preview does the
//! real work and rolls it back.

use std::collections::HashMap;

use axum::{
    Json, Router,
    extract::{Path, State},
    http::header,
    response::IntoResponse,
    routing::{get, post},
};
use rust_xlsxwriter::{Color, Format, Workbook};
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
    Router::new()
        .route("/import/servers", post(servers))
        .route("/import/assets", post(assets))
        .route("/import/{kind}/template", get(template_xlsx))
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
        Some(rest) if crate::security::needs_spreadsheet_escape(rest) => rest.to_owned(),
        _ => cell.to_owned(),
    }
}

struct Row<'a> {
    cipher: &'a crate::crypto::Cipher,
    db: &'a mut PgConnection,
    user: &'a User,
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
        let bidx = self.cipher.index("catalog", "name", &name);
        let found: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM catalog WHERE kind = $1 AND name_bidx = $2")
                .bind(kind)
                .bind(bidx.as_slice())
                .fetch_optional(&mut *self.db)
                .await?;
        match found {
            Some(id) => Ok(Some(id)),
            // A new source is never guessed: whether it is a cloud decides if VMID is required.
            None if self.create_missing && kind != CatalogKind::Source => {
                kind.may_edit(self.user)?;
                let id = Uuid::now_v7();
                let enc_name = self.cipher.encrypt_text(&format!("catalog.name:{id}"), &name)?;
                sqlx::query(
                    "INSERT INTO catalog (id, kind, name, name_bidx) VALUES ($1, $2, $3, $4)",
                )
                .bind(id)
                .bind(kind)
                .bind(enc_name)
                .bind(bidx)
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
        let email_bidx = self.cipher.index("contacts", "email", &name);
        let name_bidx = self.cipher.index("contacts", "name", &name);
        let found: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM contacts WHERE email_bidx = $1 OR name_bidx = $2
             ORDER BY email_bidx = $1 DESC LIMIT 2",
        )
        .bind(email_bidx.as_slice())
        .bind(name_bidx.as_slice())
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
                crate::directory::may_edit(self.user)?;
                let id = Uuid::now_v7();
                let email = if name.contains('@') { name.to_lowercase() } else { String::new() };
                let contact = crate::directory::Contact {
                    account: None,
                    kind: crate::directory::ContactKind::Person,
                    employee_code: String::new(),
                    username: email.split('@').next().unwrap_or("").to_string(),
                    name: name.clone(),
                    email,
                    phone: String::new(),
                    department: String::new(),
                    active: true,
                    avatar_version: 0,
                };
                crate::crud::insert(
                    self.cipher,
                    &mut *self.db,
                    &<crate::directory::Contact as crate::crud::Resource>::TABLE,
                    id,
                    &contact,
                )
                .await?;
                Ok(Some(id))
            }
            [] => Err(missing(column, &name)),
        }
    }

    async fn named_bidx(
        &mut self,
        column: &'static str,
        table: &'static str,
        field: &'static str,
        sql: &'static str,
    ) -> ApiResult<Uuid> {
        let name = self.get(column).to_owned();
        if name.is_empty() {
            return Err(empty(column));
        }
        let bidx = self.cipher.index(table, field, &name);
        let found = sqlx::query_scalar(sql).bind(bidx).fetch_optional(&mut *self.db).await?;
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

const SERVER_COLUMNS: [&str; 29] = [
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
    "vip_ip",
    "elastic_ip",
    "elastic_ip_id",
    "ports",
    "os",
    "services",
    "cpu",
    "ram_gb",
    "disk_gb",
    "bandwidth",
    "bandwidth_mbps",
    "zone",
    "gpu",
    "gpu_ram_gb",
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
    let project_id = row
        .named_bidx("project", "projects", "code", "SELECT id FROM projects WHERE code_bidx = $1")
        .await?;
    let owner_id = row.contact("owner").await?;
    let bo_id = row.contact("bo").await?;
    let addresses: Vec<String> = row
        .get("ips")
        .split([',', ';', ' '])
        .filter(|ip| !ip.is_empty())
        .map(str::to_owned)
        .collect();
    let mut ips = Vec::new();
    if !addresses.is_empty() {
        let network_id = row
            .named_bidx(
                "network",
                "networks",
                "name",
                "SELECT id FROM networks WHERE name_bidx = $1",
            )
            .await?;
        // The first address in the cell is the main one.
        ips.extend(addresses.into_iter().enumerate().map(|(index, address)| AssignedIp {
            network_id,
            address,
            mac: String::new(),
            is_primary: index == 0,
            note: String::new(),
            external_id: String::new(),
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
        services: row.get("services").into(),
        cpu: row.number("cpu")?,
        ram_gb: row.number("ram_gb")?,
        disk_gb: row.number("disk_gb")?,
        bandwidth: row.get("bandwidth").into(),
        bandwidth_mbps: row.number("bandwidth_mbps")?,
        zone: row.get("zone").into(),
        gpu: row.number("gpu")?,
        gpu_ram_gb: row.number("gpu_ram_gb")?,
        vip_ip: row.get("vip_ip").into(),
        elastic_ip: row.get("elastic_ip").into(),
        elastic_ip_id: row.get("elastic_ip_id").into(),
        vpc_id: None,
        security_group_ids: Vec::new(),
        server_group_id: None,
        access: Some(row.get("access").into()),
        note: row.get("note").into(),
        review_months: row.number("review_months")?.unwrap_or_else(servers::default_review_months),
        ips,
        ports: ports(row.get("ports"))?,
        disks: Vec::new(),
        running_services: Vec::new(),
        depends_on: Vec::new(),
    };
    servers::save(row.cipher, row.db, user, None, input).await?;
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
        currency: row.get("currency").into(),
        supplier: row.get("supplier").into(),
        warranty_until: date("warranty_until")?,
        note: row.get("note").into(),
    };
    let (id, version) = assets::save(row.cipher, row.db, user, None, input).await?;
    if let Some(holder) = holder {
        assets::hand_over(row.cipher, row.db, user, id, version, holder, "").await?;
    }
    Ok(())
}

macro_rules! importer {
    ($name:ident, $guard:expr, $columns:expr, $row:ident) => {
        async fn $name(
            user: User,
            State(state): State<AppState>,
            Body(input): Body<ImportRequest>,
        ) -> ApiResult<Json<ImportResult>> {
            if !$guard(&user) {
                return Err(ApiError::Forbidden);
            }
            let rows = parse(&input.csv, &$columns)?;
            let mut errors = Vec::new();
            let mut tx = state.db.begin().await?;
            for (line, cells) in &rows {
                // A savepoint per row, so one bad row does not hide the next problem.
                let mut point = tx.begin().await?;
                let row = Row {
                    cipher: &state.cipher,
                    db: &mut point,
                    user: &user,
                    cells,
                    create_missing: input.create_missing,
                };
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
importer!(
    servers,
    |u: &User| u.can(Permission::ServersEdit) || u.has_any_project_editor(),
    SERVER_COLUMNS,
    server
);
importer!(assets, |u: &User| u.can(Permission::AssetsEdit), ASSET_COLUMNS, asset);

async fn template_xlsx(user: User, Path(kind): Path<String>) -> ApiResult<impl IntoResponse> {
    let (filename, rows): (&str, &[(&str, &str, &str)]) = match kind.as_str() {
        "assets" => (
            "template-assets.xlsx",
            &[
                ("tag", "Mã tài sản / Asset tag", "PC-0001"),
                ("type", "Loại / Type", "Laptop"),
                ("model", "Model", "Latitude 5440"),
                ("serial", "Số serial / Serial", "SN0001"),
                ("status", "in_stock, in_use, repair, lost, retired", "in_stock"),
                ("holder", "Tên hoặc email người giữ / Holder", "an@example.com"),
                ("location", "Vị trí / Location", "Văn phòng"),
                ("purchased_on", "Ngày mua (YYYY-MM-DD)", "2026-01-15"),
                ("price", "Đơn giá / Price", "20000000"),
                ("currency", "Tiền tệ (VND, USD, EUR...)", "VND"),
                ("supplier", "Nhà cung cấp / Supplier", "Dell VN"),
                ("warranty_until", "Hết bảo hành (YYYY-MM-DD)", "2029-01-15"),
                ("note", "Ghi chú / Notes", ""),
            ],
        ),
        _ => (
            "template-servers.xlsx",
            &[
                ("name", "Tên server / Server name", "web-01"),
                ("vmid", "VMID (bắt buộc với cloud)", "20111"),
                ("source", "Nguồn / Source", "Cloud"),
                ("project", "Mã dự án / Project code", "PORTAL"),
                ("owner", "Tên hoặc email owner", "an@example.com"),
                ("bo", "Tên hoặc email BO", "binh@example.com"),
                ("role", "Chức năng / Role", "Web server"),
                ("location", "Vị trí / Location", ""),
                ("environment", "production, staging, development, test, dr", "production"),
                ("status", "planned, active, maintenance, retired", "active"),
                ("network", "Vùng mạng / Network", "Nội bộ"),
                ("ips", "Các IP cách nhau bằng dấu phẩy; IP đầu là chính", "10.0.0.11"),
                ("vip_ip", "IP VIP (Keepalived / HA)", "10.0.0.100"),
                ("elastic_ip", "Elastic IP (IP public)", "203.0.113.10"),
                ("elastic_ip_id", "ID của Elastic IP / Elastic IP ID", ""),
                ("os", "Hệ điều hành / OS", "Ubuntu 24.04"),
                ("services", "Dịch vụ chạy / Services", "HAProxy, Keepalived"),
                ("cpu", "Số nhân CPU / CPU cores", "4"),
                ("ram_gb", "RAM (GB)", "8"),
                ("disk_gb", "Ổ đĩa (GB)", "100"),
                ("bandwidth", "Băng thông / Bandwidth", "1 Gbps"),
                (
                    "bandwidth_mbps",
                    "Số nguyên Mbps thay cho bandwidth / Whole Mbps instead of bandwidth",
                    "",
                ),
                ("zone", "Zone / Availability zone", "vn-central-1a"),
                ("gpu", "Số GPU", ""),
                ("gpu_ram_gb", "GPU RAM (GB)", ""),
                ("access", "Cách truy cập (không ghi mật khẩu)", "SSH qua VPN"),
                ("note", "Ghi chú / Notes", ""),
                ("review_months", "Chu kỳ rà soát (tháng)", "3"),
            ],
        ),
    };

    let show_access = user.is_project_credential_admin() || user.has_any_project_editor();
    let rows = rows.iter().filter(|(name, _, _)| *name != "access" || show_access);
    let mut book = Workbook::new();
    let head = Format::new()
        .set_bold()
        .set_background_color(Color::RGB(0xF1F5F9))
        .set_font_color(Color::RGB(0x0F172A));

    let data_sheet = book.add_worksheet();
    data_sheet.set_name("Data")?;
    for (col, (name, _, sample)) in rows.clone().enumerate() {
        data_sheet.write_string_with_format(0, col as u16, *name, &head)?;
        data_sheet.write_string(1, col as u16, *sample)?;
    }
    data_sheet.autofit();

    let guide_sheet = book.add_worksheet();
    guide_sheet.set_name("Guide")?;
    for (col, title) in ["Column", "Description", "Example"].iter().enumerate() {
        guide_sheet.write_string_with_format(0, col as u16, *title, &head)?;
    }
    for (i, (name, desc, sample)) in rows.enumerate() {
        let r = (i + 1) as u32;
        guide_sheet.write_string(r, 0, *name)?;
        guide_sheet.write_string(r, 1, *desc)?;
        guide_sheet.write_string(r, 2, *sample)?;
    }
    guide_sheet.autofit();

    let bytes = book.save_to_buffer()?;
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
    fn spreadsheet_escapes_round_trip() {
        for value in ["=2+2", " \u{feff}-text", "\tname", "\nabc", "regular", "'quoted"] {
            assert_eq!(unescape(&crate::security::safe_spreadsheet_cell(value)), value);
        }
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
