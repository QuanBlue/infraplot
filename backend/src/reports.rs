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
    auth::{Permission, User},
    crud::{self, Resource, Table},
    error::{ApiError, ApiResult, Body, text},
    security::safe_spreadsheet_cell,
    table, vulnerabilities,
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
    Projects,
    Servers,
    ServerServices,
    Domains,
    Firewall,
    Ips,
    Assets,
    Contacts,
    Issues,
    Vulnerabilities,
}

impl Dataset {
    const ALL: [Self; 10] = [
        Self::Projects,
        Self::Servers,
        Self::ServerServices,
        Self::Domains,
        Self::Firewall,
        Self::Ips,
        Self::Assets,
        Self::Contacts,
        Self::Issues,
        Self::Vulnerabilities,
    ];

    /// Every column a report may contain, with its usual title.
    fn fields(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Projects => &[
                ("code", "Mã dự án"),
                ("name", "Tên dự án"),
                ("category", "Nhóm dự án"),
                ("summary", "Mô tả ngắn"),
                ("owner", "Owner"),
                ("pm", "PM"),
                ("bo", "BO hạ tầng"),
                ("app_bo", "BO ứng dụng"),
                ("deploy_dev", "Dev triển khai"),
                ("project_dev", "Dev dự án"),
                ("servers", "Số server"),
                ("domains", "Số tên miền"),
                ("maps", "Số sơ đồ"),
                ("archived", "Đã lưu trữ"),
                ("updated_at", "Cập nhật"),
            ],
            Self::Servers => &[
                ("name", "Tên server"),
                ("vmid", "VMID"),
                ("source", "Nguồn"),
                ("project", "Mã dự án"),
                ("project_name", "Tên dự án"),
                ("server_group_name", "Nhóm server"),
                ("vpc_name", "VPC"),
                ("owner", "Owner"),
                ("bo", "BO"),
                ("role", "Chức năng"),
                ("location", "Vị trí"),
                ("environment", "Môi trường"),
                ("status", "Trạng thái"),
                ("primary_ip", "IP chính"),
                ("ips", "Tất cả IP"),
                ("vip_ip", "IP VIP"),
                ("elastic_ip", "Elastic IP"),
                ("elastic_ip_id", "ID Elastic IP"),
                ("ports", "Port"),
                ("os", "Hệ điều hành"),
                ("services", "Dịch vụ chạy"),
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
            Self::ServerServices => &[
                ("project", "Mã dự án"),
                ("project_name", "Tên dự án"),
                ("server_name", "Tên server"),
                ("primary_ip", "IP chính"),
                ("environment", "Môi trường"),
                ("name", "Tên dịch vụ"),
                ("kind", "Loại dịch vụ"),
                ("version", "Phiên bản"),
                ("port", "Port"),
                ("status", "Trạng thái"),
                ("config_path", "Đường dẫn cấu hình"),
                ("note", "Ghi chú"),
            ],
            Self::Domains => &[
                ("kind", "Phân loại"),
                ("name", "Tên miền / SSL"),
                ("protocol", "Giao thức"),
                ("port", "Port"),
                ("path", "Subpath"),
                ("project", "Mã dự án"),
                ("project_name", "Tên dự án"),
                ("server", "Server"),
                ("record_type", "Loại DNS"),
                ("target", "Đích / Giá trị"),
                ("provider", "Nhà cung cấp"),
                ("proxied", "Qua Proxy"),
                ("zero_trust", "Zero Trust"),
                ("expires_on", "Ngày hết hạn"),
                ("auto_renew", "Tự gia hạn"),
                ("note", "Ghi chú"),
            ],
            Self::Firewall => &[
                ("project", "Mã dự án"),
                ("project_name", "Tên dự án"),
                ("direction", "Chiều"),
                ("action", "Hành động"),
                ("source", "Nguồn"),
                ("destination", "Đích"),
                ("port", "Port"),
                ("protocol", "Giao thức"),
                ("nat_public", "NAT Public"),
                ("nat_private", "NAT Private"),
                ("ticket", "Mã yêu cầu"),
                ("requester", "Người yêu cầu"),
                ("status", "Trạng thái"),
                ("note", "Ghi chú"),
            ],
            Self::Ips => &[
                ("address", "IP"),
                ("network", "Vùng mạng"),
                ("prefix", "Dải IP"),
                ("used_by", "Dùng cho"),
                ("server", "Server"),
                ("project", "Mã dự án"),
                ("asset", "Thiết bị"),
                ("contact", "Nhân sự"),
                ("contact_code", "Mã NV"),
                ("contact_department", "Phòng ban"),
                ("contact_active", "Nhân sự hoạt động"),
                ("mac", "MAC"),
                ("external_id", "External ID"),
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
            Self::Contacts => &[
                ("employee_code", "Mã NV"),
                ("username", "Tài khoản"),
                ("name", "Họ và tên"),
                ("kind", "Loại"),
                ("email", "Email"),
                ("phone", "Điện thoại"),
                ("department", "Phòng ban"),
                ("active", "Đang làm việc"),
            ],
            Self::Vulnerabilities => &[
                ("code", "Mã lỗ hổng"),
                ("project", "Mã dự án"),
                ("project_name", "Tên dự án"),
                ("title", "Tiêu đề"),
                ("severity", "Mức độ"),
                ("status", "Trạng thái"),
                ("cvss_score", "Điểm CVSS"),
                ("cvss_vector", "CVSS Vector"),
                ("cve", "CVE"),
                ("cwe", "CWE"),
                ("owasp", "OWASP"),
                ("rule_id", "Rule ID"),
                ("source", "Nguồn phát hiện"),
                ("assessment", "Đợt đánh giá"),
                ("affected_target", "Phạm vi ảnh hưởng"),
                ("description", "Mô tả"),
                ("poc", "PoC"),
                ("impact", "Tác động"),
                ("remediation", "Hướng dẫn khắc phục"),
                ("assignee_user_name", "Tài khoản phụ trách"),
                ("assignee_contact_name", "Liên hệ phụ trách"),
                ("reporter_name", "Người báo cáo"),
                ("due_date", "Hạn xử lý"),
                ("accepted_until", "Chấp nhận rủi ro đến"),
                ("fixed_at", "Ngày khắc phục"),
                ("verified_at", "Ngày xác minh"),
                ("verified_by_name", "Người xác minh"),
                ("asset_count", "Số tài nguyên"),
                ("comment_count", "Số bình luận"),
                ("attachment_count", "Số tệp"),
                ("created_at", "Ngày tạo"),
                ("updated_at", "Ngày cập nhật"),
                ("id", "ID"),
                ("project_id", "ID dự án"),
                ("seq", "Số thứ tự"),
                ("assignee_user_id", "ID tài khoản phụ trách"),
                ("assignee_contact_id", "ID liên hệ phụ trách"),
                ("reporter_user_id", "ID người báo cáo"),
                ("verified_by", "ID người xác minh"),
                ("version", "Phiên bản"),
                ("is_assigned_to_me", "Giao cho tôi"),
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

    /// Everyone may report on projects, servers, services, domains, firewall and issues;
    /// each query restricts results to projects the user may see.
    fn check(self, user: &User) -> ApiResult<()> {
        match self {
            Self::Projects
            | Self::Servers
            | Self::ServerServices
            | Self::Domains
            | Self::Firewall
            | Self::Issues
            | Self::Vulnerabilities => Ok(()),
            Self::Ips => user.require(Permission::NetworksView),
            Self::Assets => user.require(Permission::AssetsView),
            Self::Contacts => {
                if user.has_any_project_editor() {
                    Ok(())
                } else {
                    user.require_any(&[
                        Permission::ProjectsView,
                        Permission::ServersEdit,
                        Permission::AssetsView,
                        Permission::ReportsEdit,
                    ])
                }
            }
        }
    }

    async fn rows(self, state: &AppState, user: &User) -> ApiResult<Vec<Map<String, Value>>> {
        self.check(user)?;
        // $1 all projects, $2 the user, $3 may see assets.
        let sql = match self {
            Self::Vulnerabilities => {
                return vulnerabilities::report_rows(state, user, &Default::default()).await;
            }
            Self::ServerServices => {
                let list = crate::servers::all_services(state, user).await?;
                return Ok(list
                    .into_iter()
                    .filter_map(|row| match serde_json::to_value(row).ok()? {
                        Value::Object(map) => Some(map),
                        _ => None,
                    })
                    .collect());
            }
            Self::Projects => {
                "SELECT to_jsonb(rec) FROM (SELECT p.*, o.name AS owner, b.name AS bo, pm.name AS pm,
                        ab.name AS app_bo, dd.name AS deploy_dev, pd.name AS project_dev,
                        (SELECT count(*) FROM servers s WHERE s.project_id = p.id AND s.status <> 'retired') AS servers,
                        (SELECT count(*) FROM domains d WHERE d.project_id = p.id AND d.kind = 'domain') AS domains,
                        (SELECT count(*) FROM maps WHERE project_id = p.id AND NOT archived) AS maps
                 FROM projects p
                 LEFT JOIN contacts o ON o.id = p.owner_id
                 LEFT JOIN contacts b ON b.id = p.bo_id
                 LEFT JOIN contacts pm ON pm.id = p.pm_id
                 LEFT JOIN contacts ab ON ab.id = p.app_bo_id
                 LEFT JOIN contacts dd ON dd.id = p.deploy_dev_id
                 LEFT JOIN contacts pd ON pd.id = p.project_dev_id
                 WHERE p.deleted_at IS NULL
                   AND ($1 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = $2))
                   AND $3 IS NOT NULL) rec"
            }
            Self::Servers => {
                "SELECT to_jsonb(r) FROM server_rows r WHERE ($1 OR project_id IN
                    (SELECT project_id FROM project_members WHERE user_id = $2))
                    AND $3 IS NOT NULL"
            }
            Self::Domains => {
                "SELECT to_jsonb(r) FROM domain_rows r WHERE ($1 OR project_id IS NULL OR project_id IN
                    (SELECT project_id FROM project_members WHERE user_id = $2))
                    AND $3 IS NOT NULL"
            }
            Self::Firewall => {
                "SELECT to_jsonb(r) FROM firewall_rows r WHERE ($1 OR project_id IN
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
            Self::Contacts => {
                "SELECT to_jsonb(r) FROM (
                    SELECT id, kind, employee_code, username, name, email, phone, department, active
                    FROM contacts
                    WHERE $1 IS NOT NULL AND $2 IS NOT NULL AND $3 IS NOT NULL
                 ) r"
            }
            Self::Issues => {
                // Match server_rows: inherited contacts take precedence over legacy server contacts.
                // The selected contact IDs authenticate the owner and the inactive-contact names.
                "SELECT to_jsonb(i) || jsonb_build_object(
                    'owner_id',coalesce(o.id,a.holder_id,v.assignee_contact_id),'bo_id',b.id,
                    'owner_user_id',v.assignee_user_id,
                    'owner_inactive',CASE WHEN NOT o.active THEN o.name END,
                    'bo_inactive',CASE WHEN NOT b.active THEN b.name END,'cert_source',c.cert_source)
                 FROM issue_rows i
                 LEFT JOIN servers s ON i.entity='server' AND s.id=i.id
                 LEFT JOIN assets a ON i.entity='asset' AND a.id=i.id
                 LEFT JOIN projects p ON p.id=s.project_id
                 LEFT JOIN contacts o ON o.id=coalesce(p.owner_id,s.owner_id)
                 LEFT JOIN contacts b ON b.id=coalesce(p.bo_id,s.bo_id)
                 LEFT JOIN vulnerabilities v ON i.entity='vulnerability' AND v.id=i.id
                 LEFT JOIN domain_rows c ON i.issue='cert_expiring' AND c.id=i.id
                 WHERE CASE WHEN i.entity='asset' THEN $3
                    WHEN i.entity='vulnerability' THEN $4 OR v.assignee_user_id=$2
                      OR v.assignee_contact_id=ANY($5)
                      OR v.project_id IN (SELECT project_id FROM project_members WHERE user_id=$2)
                    ELSE $1 OR i.project_id IN
                    (SELECT project_id FROM project_members WHERE user_id=$2) END"
            }
        };
        let mut query = sqlx::query_scalar(sql)
            .bind(user.sees_all_projects())
            .bind(user.id)
            .bind(user.can(Permission::AssetsView));
        if self == Self::Issues {
            let can_view_all = user.can_view_all_vulnerabilities();
            let ids = if can_view_all {
                Vec::new()
            } else {
                let mut db = state.db.acquire().await?;
                vulnerabilities::user_contact_ids(&mut db, &state.cipher, user).await?
            };
            query = query.bind(can_view_all).bind(ids);
        }
        let raw_rows: Vec<Value> = query.fetch_all(&state.db).await?;

        let mut out: Vec<Map<String, Value>> = Vec::with_capacity(raw_rows.len());
        match self {
            Self::Vulnerabilities | Self::ServerServices => unreachable!("returned above"),
            Self::Projects => {
                out = state.cipher.decode_all("projects", raw_rows)?;
                let display_names =
                    crate::directory::contact_display_names(&state.db, &state.cipher).await?;
                for row in &mut out {
                    for (id_key, name_key) in [
                        ("owner_id", "owner"),
                        ("pm_id", "pm"),
                        ("bo_id", "bo"),
                        ("app_bo_id", "app_bo"),
                        ("deploy_dev_id", "deploy_dev"),
                        ("project_dev_id", "project_dev"),
                    ] {
                        if let Some(cid) = row
                            .get(id_key)
                            .and_then(Value::as_str)
                            .and_then(|s| Uuid::parse_str(s).ok())
                            && let Some(full) = display_names.get(&cid)
                        {
                            row.insert(name_key.into(), Value::String(full.clone()));
                        }
                    }
                }
                out.sort_by_cached_key(|m| {
                    (
                        m["archived"].as_bool().unwrap_or(false),
                        m["name"].as_str().unwrap_or_default().to_lowercase(),
                    )
                });
            }
            Self::Servers => {
                out = state.cipher.decode_all("servers", raw_rows)?;
                // Redact before filtering, grouping or projecting the requested columns.
                for row in &mut out {
                    let project = row
                        .get("project_id")
                        .and_then(Value::as_str)
                        .and_then(|id| id.parse().ok());
                    if !project.is_some_and(|pid| user.can_view_project_secrets(pid)) {
                        row.insert("access".into(), Value::String(String::new()));
                    }
                }
                out.sort_by_cached_key(|m| {
                    (
                        m["project"].as_str().unwrap_or_default().to_owned(),
                        m["name"].as_str().unwrap_or_default().to_lowercase(),
                    )
                });
            }
            Self::Domains => {
                out = state.cipher.decode_all("domains", raw_rows)?;
                for row in &mut out {
                    if row["kind"] != "domain" {
                        row.remove("protocol");
                    }
                }
                out.sort_by_cached_key(|m| {
                    (
                        m["kind"].as_str().unwrap_or_default().to_owned(),
                        m["name"].as_str().unwrap_or_default().to_lowercase(),
                    )
                });
            }
            Self::Firewall => {
                out = state.cipher.decode_all("firewall_rules", raw_rows)?;
                out.sort_by_cached_key(|m| {
                    (
                        m["project"].as_str().unwrap_or_default().to_owned(),
                        m["destination"].as_str().unwrap_or_default().to_lowercase(),
                    )
                });
            }
            Self::Ips => {
                out = state.cipher.decode_all("ip_addresses", raw_rows)?;
                out.sort_by_cached_key(|m| m["network"].as_str().unwrap_or_default().to_owned());
            }
            Self::Assets => {
                out = state.cipher.decode_all("assets", raw_rows)?;
                out.sort_by_cached_key(|m| m["tag"].as_str().unwrap_or_default().to_lowercase());
            }
            Self::Contacts => {
                out = state.cipher.decode_all("contacts", raw_rows)?;
                out.sort_by_cached_key(|m| m["name"].as_str().unwrap_or_default().to_lowercase());
            }
            Self::Issues => {
                for raw in raw_rows {
                    let mut map = match raw {
                        Value::Object(m) => m,
                        _ => continue,
                    };
                    let entity = map.get("entity").and_then(Value::as_str).unwrap_or("").to_owned();
                    let id = map.get("id").and_then(Value::as_str).unwrap_or("").to_owned();
                    let project_id =
                        map.get("project_id").and_then(Value::as_str).map(str::to_owned);
                    // A date read from an uploaded file stays with those who may open the file.
                    let project = project_id.as_deref().and_then(|id| id.parse().ok());
                    if map.remove("cert_source").is_some_and(|source| source == "file")
                        && !user.can_access_domain_files(project)
                    {
                        continue;
                    }
                    let owner_id = map.get("owner_id").and_then(Value::as_str).map(str::to_owned);
                    let bo_id = map.get("bo_id").and_then(Value::as_str).map(str::to_owned);

                    if let Some(name) = map.get("name").and_then(Value::as_str) {
                        let source = match entity.as_str() {
                            "server" => Some(("servers", "name")),
                            "asset" => Some(("assets", "tag")),
                            "vulnerability" => Some(("vulnerabilities", "title")),
                            "domain" => Some(("domains", "name")),
                            _ => None,
                        };
                        if let Some((table, column)) = source {
                            let name = issue_text(state, table, column, &id, name)?;
                            map.insert("name".into(), Value::String(name));
                        }
                    }
                    if let (Some(pid), Some(proj)) =
                        (project_id.as_deref(), map.get("project").and_then(Value::as_str))
                    {
                        map.insert(
                            "project".into(),
                            Value::String(issue_text(state, "projects", "code", pid, proj)?),
                        );
                    }
                    if let Some(owner) = map.get("owner").and_then(Value::as_str) {
                        if entity == "domain" {
                            map.insert(
                                "owner".into(),
                                Value::String(issue_text(
                                    state, "domains", "provider", &id, owner,
                                )?),
                            );
                        } else if let Some(uid) = map.get("owner_user_id").and_then(Value::as_str) {
                            let name = issue_text(state, "users", "name", uid, owner)?;
                            map.insert("owner".into(), Value::String(name));
                        } else if let Some(oid) = owner_id.as_deref() {
                            map.insert(
                                "owner".into(),
                                Value::String(
                                    state
                                        .cipher
                                        .decrypt_text(&format!("contacts.name:{oid}"), owner)?,
                                ),
                            );
                        }
                    }
                    if map.get("issue").and_then(Value::as_str) == Some("inactive_contact")
                        && entity == "server"
                    {
                        let mut parts = Vec::new();
                        if let (Some(oid), Some(o)) =
                            (owner_id.as_deref(), map.get("owner_inactive").and_then(Value::as_str))
                        {
                            parts.push(issue_text(state, "contacts", "name", oid, o)?);
                        }
                        if let (Some(bid), Some(b)) =
                            (bo_id.as_deref(), map.get("bo_inactive").and_then(Value::as_str))
                        {
                            parts.push(issue_text(state, "contacts", "name", bid, b)?);
                        }
                        map.insert("detail".into(), Value::String(parts.join(", ")));
                    }
                    map.remove("owner_user_id");
                    map.remove("owner_id");
                    map.remove("bo_id");
                    map.remove("owner_inactive");
                    map.remove("bo_inactive");
                    out.push(map);
                }
                out.sort_by_cached_key(|m| {
                    (
                        m.get("issue").and_then(Value::as_str).unwrap_or("").to_owned(),
                        m.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase(),
                    )
                });
            }
        }
        Ok(out)
    }
}

fn issue_text(
    state: &AppState,
    table: &'static str,
    column: &'static str,
    id: &str,
    stored: &str,
) -> ApiResult<String> {
    state.cipher.decrypt_text(&format!("{table}.{column}:{id}"), stored).inspect_err(|_| {
        tracing::error!(table, column, record_id = id, "cannot decrypt issue field");
    })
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
        dataset
            .fields()
            .iter()
            .filter(|(field, _)| {
                dataset != Dataset::Servers
                    || *field != "access"
                    || user.is_project_credential_admin()
                    || user.has_any_project_editor()
            })
            .map(|(field, title)| ReportField { field, title })
            .collect()
    };
    Json(allowed.map(|dataset| (dataset, list(dataset))).collect())
}

#[tracing::instrument(skip_all, fields(endpoint = "/issues"))]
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
        "SELECT to_jsonb(t) FROM report_templates t",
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
            ("status", "running") => "Đang chạy",
            ("status", "stopped") => "Đã dừng",
            ("status", "degraded") => "Cảnh báo",
            ("status", "requested") => "Đang yêu cầu",
            ("status", "disabled") => "Đã tắt",
            ("kind", "domain") => "Tên miền",
            ("kind", "ssl") => "Chứng chỉ SSL",
            ("kind", "license") => "Bản quyền",
            ("kind", "person") => "Nhân sự",
            ("kind", "team") => "Nhóm",
            ("kind", "systemd") => "Systemd",
            ("kind", "docker") => "Docker",
            ("kind", "k8s") => "Kubernetes",
            ("kind", "pm2") => "PM2",
            ("kind", "supervisor") => "Supervisor",
            ("kind", "web") => "Web / Proxy",
            ("kind", "database") => "Database",
            ("kind", "queue") => "Queue / MQ",
            ("kind", "cache") => "Cache",
            ("kind", "monitoring") => "Giám sát",
            ("kind", "binary") => "Binary / App",
            ("kind", "other") => "Khác",
            ("direction", "inbound") => "Vào (Inbound)",
            ("direction", "outbound") => "Ra (Outbound)",
            ("action", "allow") => "Cho phép",
            ("action", "deny") => "Chặn",
            ("used_by" | "entity", "server") => "Server",
            ("used_by" | "entity", "asset") => "Thiết bị",
            ("used_by", "contact") => "Nhân sự",
            ("used_by", "reserved") => "Giữ chỗ",
            ("entity", "vulnerability") => "Lỗ hổng",
            ("entity", "domain") => "Tên miền / SSL",
            ("issue", "domain_expiring") => "Tên miền / SSL sắp hết hạn",
            ("issue", "cert_expiring") => "Chứng chỉ TLS sắp hết hạn",
            ("issue", "vuln_overdue") => "Lỗ hổng quá hạn",
            ("issue", "vuln_due_soon") => "Lỗ hổng sắp đến hạn",
            ("issue", "vuln_pending_retest") => "Lỗ hổng chờ kiểm tra lại",
            ("issue", "vuln_risk_expiring") => "Sắp hết hạn chấp nhận rủi ro",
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
        Some(Value::String(s))
            if matches!(field, "reviewed_at" | "review_due" | "updated_at" | "created_at") =>
        {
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
            sheet.write_string_with_format(
                0,
                x as u16,
                safe_spreadsheet_cell(&column.title),
                &header,
            )?;
            for (y, row) in rows.iter().enumerate() {
                let (y, x) = (y as u32 + 1, x as u16);
                match row.get(&column.field) {
                    // Only real numbers. A VMID is text, so it keeps leading zeros.
                    Some(Value::Number(number)) => {
                        sheet.write_number(y, x, number.as_f64().unwrap_or_default())?;
                    }
                    value => {
                        // Written as text, so Excel never treats it as a formula.
                        sheet.write_string(
                            y,
                            x,
                            safe_spreadsheet_cell(&show(&column.field, value)),
                        )?;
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
    render(&state, &user, definition, format, rows, "attachment").await
}

pub(crate) async fn vulnerability_export(
    state: &AppState,
    user: &User,
    format: FileFormat,
    rows: Vec<Map<String, Value>>,
) -> ApiResult<impl IntoResponse + use<>> {
    let dataset = Dataset::Vulnerabilities;
    let columns = dataset
        .fields()
        .iter()
        .map(|&(field, title)| Column { field: field.into(), title: title.into() })
        .collect();
    let definition = ReportDefinition { dataset, columns, filters: vec![], split_by: None };
    let disposition = match format {
        FileFormat::Csv => "attachment; filename=vulnerabilities.csv",
        FileFormat::Xlsx => "attachment; filename=vulnerabilities.xlsx",
    };
    render(state, user, definition, format, rows, disposition).await
}

async fn render(
    state: &AppState,
    user: &User,
    definition: ReportDefinition,
    format: FileFormat,
    rows: Vec<Map<String, Value>>,
    disposition: &'static str,
) -> ApiResult<impl IntoResponse + use<>> {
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
    audit::record(&state.cipher, &mut db, Some(user), "export", "report", "", detail).await?;
    let headers = [(header::CONTENT_TYPE, mime), (header::CONTENT_DISPOSITION, disposition)];
    Ok((headers, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_distinguish_tls_from_registration_expiry() {
        assert_eq!(show("issue", Some(&Value::from("cert_expiring"))), "Chứng chỉ TLS sắp hết hạn");
        assert_eq!(
            show("issue", Some(&Value::from("domain_expiring"))),
            "Tên miền / SSL sắp hết hạn"
        );
    }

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
