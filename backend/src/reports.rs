//! CSV and Excel reports with columns, titles, filters and sheets chosen by the user.

use axum::{
    Json, Router,
    extract::State,
    http::header,
    response::IntoResponse,
    routing::{get, post},
};
use rust_xlsxwriter::{Format, Workbook, XlsxError};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashSet};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    security::safe_spreadsheet_cell,
    auth::{Permission, User},
    crud::{self, Resource, Table},
    error::{ApiError, ApiResult, Body, text},
    table,
};

pub fn routes() -> Router<AppState> {
    crud::routes::<ReportTemplate>("/report-templates")
        .route("/reports/fields", get(fields))
        .route("/reports/export", post(export))
        .route("/issues", get(issues))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum Dataset {
    Servers,
    Ips,
    Assets,
    Issues,
}

impl Dataset {
    const ALL: [Self; 4] = [Self::Servers, Self::Ips, Self::Assets, Self::Issues];

    /// Every column a report may contain, with its usual title.
    fn fields(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Servers => &[
                ("name", "Tên server"),
                ("vmid", "VMID"),
                ("source", "Nguồn"),
                ("project", "Mã dự án"),
                ("project_name", "Tên dự án"),
                ("owner", "Owner"),
                ("bo", "BO"),
                ("role", "Chức năng"),
                ("location", "Vị trí"),
                ("environment", "Môi trường"),
                ("status", "Trạng thái"),
                ("primary_ip", "IP chính"),
                ("ips", "Tất cả IP"),
                ("vip_ip", "IP VIP"),
                ("ports", "Port"),
                ("os", "Hệ điều hành"),
                ("cpu", "CPU"),
                ("ram_gb", "RAM (GB)"),
                ("disk_gb", "Ổ đĩa (GB)"),
                ("bandwidth", "Băng thông"),
                ("zone", "Zone"),
                ("gpu", "GPU"),
                ("gpu_ram_gb", "GPU RAM (GB)"),
                ("access", "Cách truy cập"),
                ("note", "Ghi chú"),
                ("reviewed_at", "Rà soát lần cuối"),
                ("review_due", "Hạn rà soát"),
            ],
            Self::Ips => &[
                ("address", "IP"),
                ("network", "Vùng mạng"),
                ("prefix", "Dải IP"),
                ("used_by", "Dùng cho"),
                ("server", "Server"),
                ("project", "Mã dự án"),
                ("asset", "Thiết bị"),
                ("is_primary", "IP chính"),
                ("note", "Ghi chú"),
            ],
            Self::Assets => &[
                ("tag", "Mã tài sản"),
                ("type", "Loại"),
                ("model", "Model"),
                ("serial", "Serial"),
                ("status", "Trạng thái"),
                ("holder", "Người giữ"),
                ("department", "Phòng ban"),
                ("location", "Vị trí"),
                ("purchased_on", "Ngày mua"),
                ("price", "Giá"),
                ("supplier", "Nhà cung cấp"),
                ("warranty_until", "Bảo hành đến"),
                ("note", "Ghi chú"),
            ],
            Self::Issues => &[
                ("issue", "Vấn đề"),
                ("entity", "Loại"),
                ("name", "Tên"),
                ("project", "Mã dự án"),
                ("owner", "Phụ trách"),
                ("detail", "Chi tiết"),
            ],
        }
    }

    /// Everyone may report on servers and issues; the query keeps only visible projects.
    fn check(self, user: &User) -> ApiResult<()> {
        match self {
            Self::Servers | Self::Issues => Ok(()),
            Self::Ips => user.require(Permission::NetworksView),
            Self::Assets => user.require(Permission::AssetsView),
        }
    }

    async fn rows(self, state: &AppState, user: &User) -> ApiResult<Vec<Map<String, Value>>> {
        self.check(user)?;
        // $1 all projects, $2 the user, $3 may see assets.
        let sql = match self {
            Self::Servers => {
                "SELECT to_jsonb(r) FROM server_rows r WHERE ($1 OR project_id IN
                    (SELECT project_id FROM project_members WHERE user_id = $2))
                    AND $3 IS NOT NULL"
            }
            Self::Ips => {
                "SELECT to_jsonb(r) FROM ip_rows r
                 WHERE $1 IS NOT NULL AND $2 IS NOT NULL AND $3 IS NOT NULL
                 ORDER BY sort_key"
            }
            Self::Assets => {
                "SELECT to_jsonb(r) FROM asset_rows r
                 WHERE $1 IS NOT NULL AND $2 IS NOT NULL AND $3"
            }
            Self::Issues => {
                "SELECT to_jsonb(r) FROM (
                    SELECT 'not_reviewed' AS issue, 'server' AS entity, id, name, project_id, project,
                           owner_id, owner, NULL::uuid AS bo_id, NULL::text AS bo_inactive,
                           NULL::text AS owner_inactive, to_char(reviewed_at, 'YYYY-MM-DD') AS detail
                    FROM server_rows WHERE status <> 'retired' AND review_due < now()
                      AND ($1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
                    UNION ALL
                    SELECT 'no_ports', 'server', id, name, project_id, project,
                           owner_id, owner, NULL, NULL, NULL, ''
                    FROM server_rows WHERE status = 'active' AND ports = ''
                      AND ($1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
                    UNION ALL
                    SELECT 'retired_with_ip', 'server', id, name, project_id, project,
                           owner_id, owner, NULL, NULL, NULL, ips
                    FROM server_rows WHERE status = 'retired' AND ips <> ''
                      AND ($1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
                    UNION ALL
                    SELECT 'inactive_contact', 'server', s.id, s.name, s.project_id, s.project,
                           s.owner_id, s.owner, s.bo_id,
                           CASE WHEN NOT b.active THEN b.name END,
                           CASE WHEN NOT o.active THEN o.name END, ''
                    FROM server_rows s JOIN contacts o ON o.id = s.owner_id JOIN contacts b ON b.id = s.bo_id
                    WHERE s.status <> 'retired' AND NOT (o.active AND b.active)
                      AND ($1 OR s.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
                    UNION ALL
                    SELECT 'inactive_contact', 'asset', a.id, a.tag, NULL, NULL,
                           a.holder_id, a.holder, NULL, NULL, NULL, ''
                    FROM asset_rows a JOIN contacts h ON h.id = a.holder_id WHERE NOT h.active AND $3
                    UNION ALL
                    SELECT 'warranty_ending', 'asset', id, tag, NULL, NULL,
                           holder_id, holder, NULL, NULL, NULL, to_char(warranty_until, 'YYYY-MM-DD')
                    FROM asset_rows
                    WHERE status <> 'retired' AND warranty_until BETWEEN current_date AND current_date + 30 AND $3
                    UNION ALL
                    SELECT 'domain_expiring', 'domain', d.id, d.name, d.project_id, d.project,
                           NULL, d.provider, NULL, NULL, NULL, to_char(d.expires_on, 'YYYY-MM-DD')
                    FROM domain_rows d
                    WHERE d.expires_on IS NOT NULL AND d.expires_on <= current_date + 30
                      AND ($1 OR d.project_id IS NULL OR d.project_id IN (SELECT project_id FROM project_members WHERE user_id = $2))
                ) r"
            }
        };
        let raw_rows: Vec<Value> = sqlx::query_scalar(sql)
            .bind(user.sees_all_projects())
            .bind(user.id)
            .bind(user.can(Permission::AssetsView))
            .fetch_all(&state.db)
            .await?;

        let mut out = Vec::with_capacity(raw_rows.len());
        match self {
            Self::Servers => {
                for raw in raw_rows {
                    if let Value::Object(map) = state.cipher.open_record("servers", raw)? {
                        out.push(map);
                    }
                }
                out.sort_by(|a, b| {
                    let key = |m: &Map<String, Value>| {
                        (
                            m.get("project").and_then(Value::as_str).unwrap_or("").to_lowercase(),
                            m.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase(),
                        )
                    };
                    key(a).cmp(&key(b))
                });
            }
            Self::Ips => {
                for raw in raw_rows {
                    if let Value::Object(map) = state.cipher.open_record("ip_addresses", raw)? {
                        out.push(map);
                    }
                }
                out.sort_by(|a, b| {
                    let net_a = a.get("network").and_then(Value::as_str).unwrap_or("").to_lowercase();
                    let net_b = b.get("network").and_then(Value::as_str).unwrap_or("").to_lowercase();
                    net_a.cmp(&net_b)
                });
            }
            Self::Assets => {
                for raw in raw_rows {
                    if let Value::Object(map) = state.cipher.open_record("assets", raw)? {
                        out.push(map);
                    }
                }
                out.sort_by(|a, b| {
                    let ta = a.get("tag").and_then(Value::as_str).unwrap_or("").to_lowercase();
                    let tb = b.get("tag").and_then(Value::as_str).unwrap_or("").to_lowercase();
                    ta.cmp(&tb)
                });
            }
            Self::Issues => {
                for raw in raw_rows {
                    let mut map = match raw {
                        Value::Object(m) => m,
                        _ => continue,
                    };
                    let entity = map.get("entity").and_then(Value::as_str).unwrap_or("").to_owned();
                    let id = map.get("id").and_then(Value::as_str).unwrap_or("").to_owned();
                    let project_id = map.get("project_id").and_then(Value::as_str).map(str::to_owned);
                    let owner_id = map.get("owner_id").and_then(Value::as_str).map(str::to_owned);
                    let bo_id = map.get("bo_id").and_then(Value::as_str).map(str::to_owned);

                    if let Some(name) = map.get("name").and_then(Value::as_str) {
                        let ctx = match entity.as_str() {
                            "server" => format!("servers.name:{id}"),
                            "asset" => format!("assets.tag:{id}"),
                            "domain" => format!("domains.name:{id}"),
                            _ => String::new(),
                        };
                        if !ctx.is_empty() {
                            map.insert("name".into(), Value::String(state.cipher.decrypt_text(&ctx, name)?));
                        }
                    }
                    if let (Some(pid), Some(proj)) = (project_id.as_deref(), map.get("project").and_then(Value::as_str)) {
                        map.insert("project".into(), Value::String(state.cipher.decrypt_text(&format!("projects.code:{pid}"), proj)?));
                    }
                    if let Some(owner) = map.get("owner").and_then(Value::as_str) {
                        if entity == "domain" {
                            map.insert("owner".into(), Value::String(state.cipher.decrypt_text(&format!("domains.provider:{id}"), owner)?));
                        } else if let Some(oid) = owner_id.as_deref() {
                            map.insert("owner".into(), Value::String(state.cipher.decrypt_text(&format!("contacts.name:{oid}"), owner)?));
                        }
                    }
                    if map.get("issue").and_then(Value::as_str) == Some("inactive_contact") && entity == "server" {
                        let mut parts = Vec::new();
                        if let (Some(oid), Some(o)) = (owner_id.as_deref(), map.get("owner_inactive").and_then(Value::as_str)) {
                            parts.push(state.cipher.decrypt_text(&format!("contacts.name:{oid}"), o)?);
                        }
                        if let (Some(bid), Some(b)) = (bo_id.as_deref(), map.get("bo_inactive").and_then(Value::as_str)) {
                            parts.push(state.cipher.decrypt_text(&format!("contacts.name:{bid}"), b)?);
                        }
                        map.insert("detail".into(), Value::String(parts.join(", ")));
                    }
                    map.remove("owner_id");
                    map.remove("bo_id");
                    map.remove("owner_inactive");
                    map.remove("bo_inactive");
                    out.push(map);
                }
                out.sort_by(|a, b| {
                    let key = |m: &Map<String, Value>| {
                        (
                            m.get("issue").and_then(Value::as_str).unwrap_or("").to_owned(),
                            m.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase(),
                        )
                    };
                    key(a).cmp(&key(b))
                });
            }
        }
        Ok(out)
    }
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ReportField {
    field: &'static str,
    title: &'static str,
}

async fn fields(user: User) -> Json<BTreeMap<Dataset, Vec<ReportField>>> {
    let allowed = Dataset::ALL.into_iter().filter(|dataset| dataset.check(&user).is_ok());
    let list = |dataset: Dataset| {
        dataset.fields().iter().map(|(field, title)| ReportField { field, title }).collect()
    };
    Json(allowed.map(|dataset| (dataset, list(dataset))).collect())
}

async fn issues(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<Value>>> {
    let rows = Dataset::Issues.rows(&state, &user).await?;
    Ok(Json(rows.into_iter().map(Value::Object).collect()))
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Column {
    field: String,
    title: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "types.ts")]
pub enum Operator {
    Is,
    IsNot,
    Contains,
    Empty,
    NotEmpty,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Filter {
    field: String,
    operator: Operator,
    value: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ReportDefinition {
    dataset: Dataset,
    columns: Vec<Column>,
    filters: Vec<Filter>,
    /// One Excel sheet per value of this field.
    split_by: Option<String>,
}

impl ReportDefinition {
    fn clean(&mut self) -> ApiResult<()> {
        let known: HashSet<&str> = self.dataset.fields().iter().map(|(field, _)| *field).collect();
        let used = self.columns.iter().map(|column| &column.field);
        let used =
            used.chain(self.filters.iter().map(|filter| &filter.field)).chain(&self.split_by);
        for field in used {
            if !known.contains(field.as_str()) {
                return Err(ApiError::invalid("definition", format!("Không có cột \"{field}\".")));
            }
        }
        if self.columns.is_empty() || self.columns.len() > 100 {
            return Err(ApiError::invalid("definition", "Hãy chọn ít nhất một cột."));
        }
        for column in &mut self.columns {
            column.title = text("definition", &column.title, 1, 200)?;
        }
        for filter in &mut self.filters {
            filter.value = text("definition", &filter.value, 0, 200)?;
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ReportTemplate {
    name: String,
    definition: ReportDefinition,
}

impl Resource for ReportTemplate {
    const TABLE: Table = table!(
        "report_template",
        "report_templates",
        "name, definition, name_bidx",
        "SELECT to_jsonb(t) FROM report_templates t ORDER BY lower(name)",
        ("name", "Tên mẫu báo cáo này đã tồn tại.")
    );
    /// A template holds no data; exporting checks what the user may see.
    fn may_view(_: &User) -> ApiResult<()> {
        Ok(())
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        user.require(Permission::ReportsEdit)
    }
    fn clean(&mut self) -> ApiResult<()> {
        self.name = text("name", &self.name, 1, 100)?;
        self.definition.clean()
    }
}

/// The text people see for a stored value.
fn show(field: &str, value: Option<&Value>) -> String {
    let label = |code: &str| {
        Some(match (field, code) {
            ("environment", "production") => "Production",
            ("environment", "staging") => "Staging",
            ("environment", "development") => "Dev",
            ("environment", "test") => "Test",
            ("environment", "dr") => "DR",
            ("status", "planned") => "Dự kiến",
            ("status", "active") => "Đang chạy",
            ("status", "maintenance") => "Bảo trì",
            ("status", "retired") => "Ngừng dùng",
            ("status", "in_stock") => "Trong kho",
            ("status", "in_use") => "Đang dùng",
            ("status", "repair") => "Đang sửa",
            ("status", "lost") => "Thất lạc",
            ("used_by" | "entity", "server") => "Server",
            ("used_by" | "entity", "asset") => "Thiết bị",
            ("used_by", "reserved") => "Giữ chỗ",
            ("issue", "not_reviewed") => "Quá hạn rà soát",
            ("issue", "no_ports") => "Chưa khai báo port",
            ("issue", "retired_with_ip") => "Ngừng dùng, còn giữ IP",
            ("issue", "inactive_contact") => "Người phụ trách đã nghỉ",
            ("issue", "warranty_ending") => "Sắp hết bảo hành",
            _ => return None,
        })
    };
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::Bool(yes)) => if *yes { "Có" } else { "" }.into(),
        // Timestamps are shown as dates.
        Some(Value::String(s)) if matches!(field, "reviewed_at" | "review_due") => {
            s.chars().take(10).collect()
        }
        Some(Value::String(s)) => label(s).map_or_else(|| s.clone(), Into::into),
        Some(other) => other.to_string(),
    }
}

fn matches(filter: &Filter, row: &Map<String, Value>) -> bool {
    let shown = show(&filter.field, row.get(&filter.field)).to_lowercase();
    let raw = row.get(&filter.field).and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let wanted = filter.value.to_lowercase();
    match filter.operator {
        Operator::Is => shown == wanted || raw == wanted,
        Operator::IsNot => shown != wanted && raw != wanted,
        Operator::Contains => shown.contains(&wanted),
        Operator::Empty => shown.is_empty(),
        Operator::NotEmpty => !shown.is_empty(),
    }
}

fn to_csv(columns: &[Column], rows: &[Map<String, Value>]) -> Result<Vec<u8>, ::csv::Error> {
    // The byte order mark makes Excel read Vietnamese correctly.
    let mut writer = ::csv::Writer::from_writer("\u{feff}".as_bytes().to_vec());
    writer.write_record(
        columns.iter().map(|column| safe_spreadsheet_cell(&column.title).into_owned()),
    )?;
    for row in rows {
        let cells = columns
            .iter()
            .map(|c| safe_spreadsheet_cell(&show(&c.field, row.get(&c.field))).into_owned());
        writer.write_record(cells)?;
    }
    writer.into_inner().map_err(|error| error.into_error().into())
}

/// Excel limits sheet names to 31 characters, forbids some, and ignores case.
fn sheet_name(wanted: &str, used: &mut HashSet<String>) -> String {
    let clean: String =
        wanted.chars().map(|c| if "[]:*?/\\'".contains(c) { ' ' } else { c }).take(27).collect();
    let clean = clean.trim();
    let base = if clean.is_empty() { "Khác" } else { clean };
    let mut name = base.to_owned();
    let mut number = 2;
    while !used.insert(name.to_lowercase()) {
        name = format!("{base} {number}");
        number += 1;
    }
    name
}

fn to_xlsx(
    definition: &ReportDefinition,
    rows: &[Map<String, Value>],
) -> Result<Vec<u8>, XlsxError> {
    let mut sheets: BTreeMap<String, Vec<&Map<String, Value>>> = BTreeMap::new();
    for row in rows {
        let sheet = match &definition.split_by {
            Some(field) => show(field, row.get(field)),
            None => "Báo cáo".into(),
        };
        sheets.entry(sheet).or_default().push(row);
    }
    if sheets.is_empty() {
        sheets.insert("Báo cáo".into(), Vec::new());
    }
    let header = Format::new().set_bold();
    let mut workbook = Workbook::new();
    let mut used = HashSet::new();
    for (name, rows) in sheets {
        let sheet = workbook.add_worksheet();
        sheet.set_name(sheet_name(&name, &mut used))?.set_freeze_panes(1, 0)?;
        for (x, column) in definition.columns.iter().enumerate() {
            sheet.write_string_with_format(0, x as u16, safe_spreadsheet_cell(&column.title), &header)?;
            for (y, row) in rows.iter().enumerate() {
                let (y, x) = (y as u32 + 1, x as u16);
                match row.get(&column.field) {
                    // Only real numbers. A VMID is text, so it keeps leading zeros.
                    Some(Value::Number(number)) => {
                        sheet.write_number(y, x, number.as_f64().unwrap_or_default())?;
                    }
                    value => {
                        // Written as text, so Excel never treats it as a formula.
                        sheet.write_string(y, x, safe_spreadsheet_cell(&show(&column.field, value)))?;
                    }
                }
            }
        }
        sheet.autofilter(0, 0, rows.len() as u32, definition.columns.len() as u16 - 1)?;
        sheet.autofit();
    }
    workbook.save_to_buffer()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "types.ts")]
pub enum FileFormat {
    Csv,
    Xlsx,
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct ExportRequest {
    definition: ReportDefinition,
    format: FileFormat,
    /// Only these records, for exporting what a screen shows.
    #[ts(optional)]
    ids: Option<Vec<Uuid>>,
}

async fn export(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<ExportRequest>,
) -> ApiResult<impl IntoResponse> {
    let ExportRequest { mut definition, format, ids } = input;
    definition.clean()?;
    let mut rows = definition.dataset.rows(&state, &user).await?;
    rows.retain(|row| definition.filters.iter().all(|filter| matches(filter, row)));
    if let Some(ids) = ids {
        let ids: HashSet<String> = ids.iter().map(Uuid::to_string).collect();
        rows.retain(|row| row["id"].as_str().is_some_and(|id| ids.contains(id)));
    }
    let count = rows.len();
    let detail = json!({ "format": format, "rows": count, "definition": definition });

    let (mime, bytes) = match format {
        FileFormat::Csv => (
            "text/csv; charset=utf-8",
            to_csv(&definition.columns, &rows).map_err(ApiError::internal)?,
        ),
        FileFormat::Xlsx => {
            // Building a large workbook would block other requests.
            let built = tokio::task::spawn_blocking(move || to_xlsx(&definition, &rows));
            let bytes = built.await.map_err(ApiError::internal)?.map_err(ApiError::internal)?;
            ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes)
        }
    };
    let mut db = state.db.acquire().await?;
    audit::record(&state.cipher, &mut db, Some(&user), "export", "report", "", detail).await?;
    let headers = [(header::CONTENT_TYPE, mime), (header::CONTENT_DISPOSITION, "attachment")];
    Ok((headers, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formulas_become_text() {
        for bad in ["=1+1", "+1", "-1", "@SUM(A1)", "\t=1"] {
            assert_eq!(safe_spreadsheet_cell(bad), format!("'{bad}"));
        }
        assert_eq!(safe_spreadsheet_cell("web-01"), "web-01");
    }

    #[test]
    fn sheet_names_are_valid_and_unique() {
        let mut used = HashSet::new();
        assert_eq!(sheet_name("a/b:c", &mut used), "a b c");
        assert_eq!(sheet_name("A B C", &mut used), "A B C 2");
        assert_eq!(sheet_name("", &mut used), "Khác");
        assert_eq!(sheet_name(&"x".repeat(50), &mut used).len(), 27);
    }
}
