//! Made-up data for trying the application. Uses the same code as the web forms.

use serde_json::json;
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

use crate::{
    assets::{self, AssetInput, AssetStatus},
    auth::{Role, User},
    crud::{self, Resource},
    crypto::Cipher,
    directory::{CatalogItem, CatalogKind, Contact, ContactKind},
    error::{ApiError, ApiResult},
    ipam::{AssignedIp, InternetLink, Network, Prefix},
    maps::{self, MapData},
    servers::{self, Dependency, Environment, Port, Protocol, ServerInput, ServerStatus},
};

async fn add<R: Resource>(
    cipher: &Cipher,
    db: &mut sqlx::PgConnection,
    value: serde_json::Value,
) -> ApiResult<Uuid> {
    let mut resource: R = serde_json::from_value(value).map_err(ApiError::internal)?;
    resource.clean()?;
    let id = Uuid::now_v7();
    crud::insert(cipher, db, &R::TABLE, id, &resource).await?;
    Ok(id)
}

/// Code, name, owner, web servers, application servers, database, helpers, has a staging copy,
/// runs in the cloud.
type Project = (
    &'static str,
    &'static str,
    usize,
    usize,
    usize,
    &'static str,
    &'static [&'static str],
    bool,
    bool,
);

/// The first four have hand-written servers below.
const PROJECTS: &[Project] = &[
    ("PORTAL", "Cổng khách hàng", 0, 0, 0, "", &[], false, false),
    ("WMS", "Kho vận", 2, 0, 0, "", &[], false, false),
    ("PAY", "Thanh toán", 3, 0, 0, "", &[], false, false),
    ("INFRA", "Hạ tầng chung", 1, 0, 0, "", &[], false, false),
    ("SHOP", "Bán hàng online", 5, 2, 4, "PostgreSQL", &["cache", "queue", "search"], true, true),
    ("ERP", "Quản trị doanh nghiệp", 4, 2, 3, "Oracle", &["cache", "queue"], true, false),
    ("CRM", "Chăm sóc khách hàng", 6, 1, 2, "PostgreSQL", &["cache"], true, false),
    ("HRM", "Nhân sự và chấm công", 7, 1, 2, "MySQL", &[], true, false),
    ("BI", "Báo cáo dữ liệu", 8, 1, 2, "PostgreSQL", &["storage"], false, false),
    ("DMS", "Quản lý tài liệu", 9, 1, 2, "PostgreSQL", &["storage", "search"], false, false),
    ("MAIL", "Email nội bộ", 1, 1, 2, "MySQL", &["storage"], false, false),
    ("DEVOPS", "Git và CI/CD", 1, 1, 3, "PostgreSQL", &["cache", "storage"], false, false),
    ("CALL", "Tổng đài", 6, 1, 2, "MySQL", &["queue"], false, true),
    ("LMS", "Đào tạo trực tuyến", 7, 1, 2, "MySQL", &["cache", "storage"], true, true),
    ("IOT", "Giám sát thiết bị", 0, 1, 3, "MongoDB", &["queue"], false, false),
    ("TMS", "Quản lý vận tải", 2, 1, 2, "PostgreSQL", &["cache"], true, false),
];

struct Sample {
    project: &'static str,
    name: String,
    role: &'static str,
    address: String,
    port: i32,
    service: &'static str,
    depends_on: Vec<String>,
    environment: Environment,
    cloud: bool,
}

/// Project, name, role, last two parts of the address, port, service and what it depends on.
type Written = (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    i32,
    &'static str,
    &'static [&'static str],
);

const SERVERS: &[Written] = &[
    ("PORTAL", "portal-db-01", "Database", "30.11", 5432, "PostgreSQL", &[]),
    ("PORTAL", "portal-cache-01", "Cache", "30.12", 6379, "Redis", &[]),
    (
        "PORTAL",
        "portal-app-01",
        "Ứng dụng",
        "20.21",
        8080,
        "API",
        &["portal-db-01", "portal-cache-01"],
    ),
    (
        "PORTAL",
        "portal-app-02",
        "Ứng dụng",
        "20.22",
        8080,
        "API",
        &["portal-db-01", "portal-cache-01"],
    ),
    (
        "PORTAL",
        "portal-web-01",
        "Web server",
        "10.11",
        443,
        "HTTPS",
        &["portal-app-01", "portal-app-02"],
    ),
    ("WMS", "wms-db-01", "Database", "30.14", 5432, "PostgreSQL", &[]),
    ("WMS", "wms-app-01", "Ứng dụng", "20.41", 8080, "API", &["wms-db-01"]),
    ("WMS", "wms-app-02", "Ứng dụng", "20.42", 0, "", &["wms-db-01"]),
    ("WMS", "wms-app-old", "Ứng dụng", "20.40", 8080, "API", &[]),
    ("PAY", "pay-db-01", "Database", "30.13", 3306, "MariaDB", &[]),
    ("PAY", "pay-app-01", "Ứng dụng", "20.52", 8443, "HTTPS", &["pay-db-01"]),
    ("INFRA", "backup-01", "Backup", "20.5", 22, "SSH", &[]),
    ("INFRA", "monitor-01", "Giám sát", "20.6", 3000, "Dashboard", &[]),
    ("INFRA", "proxy-01", "Web server", "10.5", 443, "HTTPS", &["monitor-01"]),
    ("INFRA", "vpn-01", "VPN", "10.4", 1194, "VPN", &[]),
];

fn samples() -> Vec<Sample> {
    let mut all: Vec<Sample> = SERVERS
        .iter()
        .map(|&(project, name, role, address, port, service, depends_on)| Sample {
            project,
            name: name.into(),
            role,
            address: format!("10.20.{address}"),
            port,
            service,
            depends_on: depends_on.iter().map(|&name| name.into()).collect(),
            environment: Environment::Production,
            cloud: false,
        })
        .collect();
    // Next free address in each range.
    let mut next: HashMap<&str, u8> = HashMap::new();
    for &(project, _, _, webs, apps, engine, helpers, staging, cloud) in PROJECTS {
        let environments: &[Environment] = match (apps, staging) {
            (0, _) => &[],
            (_, true) => &[Environment::Production, Environment::Staging],
            _ => &[Environment::Production],
        };
        for &environment in environments {
            let test = environment == Environment::Staging;
            let mut push = |part: &str, number, role, range, port, service, depends_on| {
                let range = match (test, cloud) {
                    (true, _) => "10.20.50",
                    (_, true) => "10.30.0",
                    _ => range,
                };
                let host = next.entry(range).or_insert(100);
                *host += 1;
                let stage = if test { "stg-" } else { "" };
                let name = format!("{}-{stage}{part}-{number:02}", project.to_lowercase());
                all.push(Sample {
                    project,
                    name: name.clone(),
                    role,
                    address: format!("{range}.{host}"),
                    port,
                    service,
                    depends_on,
                    environment,
                    cloud: cloud && !test,
                });
                name
            };
            let port = match engine {
                "MySQL" => 3306,
                "MongoDB" => 27017,
                "Oracle" => 1521,
                _ => 5432,
            };
            let mut data = vec![push("db", 1, "Database", "10.20.31", port, engine, vec![])];
            for &helper in helpers.iter().filter(|_| !test) {
                let (role, port, service) = match helper {
                    "cache" => ("Cache", 6379, "Redis"),
                    "queue" if project == "IOT" => ("Hàng đợi", 9092, "Kafka"),
                    "queue" => ("Hàng đợi", 5672, "RabbitMQ"),
                    "search" => ("Tìm kiếm", 9200, "Elasticsearch"),
                    _ => ("Lưu trữ file", 9000, "MinIO"),
                };
                data.push(push(helper, 1, role, "10.20.31", port, service, vec![]));
            }
            // The shop charges its customers through the payment project.
            if project == "SHOP" && !test {
                data.push("pay-app-01".into());
            }
            let (webs, apps) = if test { (1, 1) } else { (webs, apps) };
            let apps: Vec<String> = (1..=apps)
                .map(|number| {
                    push("app", number, "Ứng dụng", "10.20.20", 8080, "API", data.clone())
                })
                .collect();
            for number in 1..=webs {
                push("web", number, "Web server", "10.20.10", 443, "HTTPS", apps.clone());
            }
        }
    }
    all
}

/// Fills an empty installation. Refuses to touch one that already has projects.
pub async fn load(cipher: &Cipher, db: &PgPool) -> ApiResult<()> {
    let mut tx = db.begin().await?;
    let projects: i64 =
        sqlx::query_scalar("SELECT count(*) FROM projects").fetch_one(&mut *tx).await?;
    if projects > 0 {
        return Err(ApiError::invalid("demo", "Hệ thống đã có dữ liệu."));
    }
    let actor = User {
        id: Uuid::nil(),
        username: "demo".into(),
        email: "demo@example.com".into(),
        name: "Demo".into(),
        role: Role::SuperAdmin,
        must_change_password: false,
        two_factor: false,
        receive_emails: true,
        avatar_version: 0,
        granted: Vec::new(),
        owner_projects: Vec::new(),
        bo_projects: Vec::new(),
        viewer: None,
    };

    let mut contacts = Vec::new();
    for (name, email, department, active) in [
        ("Trần Thu Hà", "ha.tran@example.com", "Phát triển", true),
        ("Nguyễn Hoàng Long", "long.nguyen@example.com", "Hạ tầng", true),
        ("Đỗ Khánh Linh", "linh.do@example.com", "Kho vận", true),
        ("Vũ Đức Mạnh", "manh.vu@example.com", "Tài chính", false),
        ("Bùi Gia Hân", "han.bui@example.com", "Kế toán", true),
        ("Phạm Minh Tuấn", "tuan.pham@example.com", "Kinh doanh", true),
        ("Lê Ngọc Mai", "mai.le@example.com", "Chăm sóc khách hàng", true),
        ("Hoàng Thị Yến", "yen.hoang@example.com", "Nhân sự", true),
        ("Đặng Quốc Bảo", "bao.dang@example.com", "Phân tích dữ liệu", true),
        ("Ngô Thanh Tùng", "tung.ngo@example.com", "Hành chính", true),
    ] {
        let contact = json!(Contact {
            account: None,
            kind: ContactKind::Person,
            employee_code: format!("NV-{:03}", contacts.len() + 1),
            username: email.split('@').next().unwrap_or("").to_lowercase(),
            name: name.into(),
            email: email.into(),
            phone: String::new(),
            department: department.into(),
            active,
            avatar_version: 0,
        });
        contacts.push(add::<Contact>(cipher, &mut tx, contact).await?);
    }
    let mut catalog = HashMap::new();
    for (kind, name, cloud) in [
        (CatalogKind::Source, "Proxmox", false),
        (CatalogKind::Source, "Cloud HCM", true),
        (CatalogKind::ServerRole, "Web server", false),
        (CatalogKind::ServerRole, "Ứng dụng", false),
        (CatalogKind::ServerRole, "Database", false),
        (CatalogKind::ServerRole, "Cache", false),
        (CatalogKind::ServerRole, "Hàng đợi", false),
        (CatalogKind::ServerRole, "Tìm kiếm", false),
        (CatalogKind::ServerRole, "Lưu trữ file", false),
        (CatalogKind::ServerRole, "Backup", false),
        (CatalogKind::ServerRole, "Giám sát", false),
        (CatalogKind::ServerRole, "VPN", false),
        (CatalogKind::Location, "Phòng máy", false),
        (CatalogKind::Location, "Văn phòng", false),
        (CatalogKind::AssetType, "Laptop", false),
        (CatalogKind::AssetType, "Màn hình", false),
        (CatalogKind::AssetType, "Máy in", false),
    ] {
        let item = json!(CatalogItem { kind, name: name.into(), cloud, active: true });
        catalog.insert(name, add::<CatalogItem>(cipher, &mut tx, item).await?);
    }
    let network = json!({ "name": "Nội bộ", "note": "Phòng máy và văn phòng" });
    let network = add::<Network>(cipher, &mut tx, network).await?;
    for (cidr, vlan, gateway, note) in [
        ("10.20.10.0/24", 10, "10.20.10.1", "DMZ"),
        ("10.20.20.0/24", 20, "10.20.20.1", "LAN ứng dụng"),
        ("10.20.30.0/28", 30, "10.20.30.1", "LAN database"),
        ("10.20.31.0/24", 31, "10.20.31.1", "LAN dữ liệu"),
        ("10.20.40.0/23", 40, "10.20.40.1", "Văn phòng"),
        ("10.20.50.0/24", 50, "10.20.50.1", "Staging"),
        ("10.30.0.0/24", 300, "10.30.0.1", "Cloud HCM"),
    ] {
        let prefix = json!({
            "network_id": network, "cidr": cidr, "vlan": vlan, "gateway": gateway, "note": note,
        });
        add::<Prefix>(cipher, &mut tx, prefix).await?;
    }
    let line = json!({
        "name": "Đường chính", "provider": "Nhà mạng A", "public_ips": "203.0.113.10",
        "bandwidth": "300 Mbps", "note": "",
    });
    add::<InternetLink>(cipher, &mut tx, line).await?;

    let mut projects = HashMap::new();
    for &(code, name, owner, ..) in PROJECTS {
        let id = Uuid::now_v7();
        let enc_code = cipher.encrypt_text(&format!("projects.code:{id}"), code)?;
        let code_bidx = cipher.index("projects", "code", code);
        let enc_name = cipher.encrypt_text(&format!("projects.name:{id}"), name)?;
        let enc_desc = cipher.encrypt_text(&format!("projects.description:{id}"), "")?;
        let enc_summary = cipher.encrypt_text(&format!("projects.summary:{id}"), "")?;
        let enc_cat = cipher.encrypt_text(&format!("projects.category:{id}"), "")?;
        let enc_links = cipher.encrypt_json(&format!("projects.links:{id}"), &json!([]))?;
        sqlx::query(
            "INSERT INTO projects (id, code, code_bidx, name, description, summary, category, links, owner_id, bo_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(id)
        .bind(enc_code)
        .bind(code_bidx)
        .bind(enc_name)
        .bind(enc_desc)
        .bind(enc_summary)
        .bind(enc_cat)
        .bind(sqlx::types::Json(enc_links))
        .bind(contacts[owner])
        .bind(contacts[1])
        .execute(&mut *tx)
        .await?;
        projects.insert(code, (id, contacts[owner]));
    }

    let samples = samples();
    let mut servers: HashMap<&str, Uuid> = HashMap::new();
    for (index, sample) in samples.iter().enumerate() {
        let (project_id, owner_id) = projects[sample.project];
        let (cpu, ram_gb, disk_gb) = match sample.role {
            "Database" => (8, 32, 500),
            "Lưu trữ file" | "Backup" => (4, 16, 2000),
            "Web server" | "VPN" => (2, 4, 50),
            _ => (4, 8, 100),
        };
        let input = ServerInput {
            name: sample.name.clone(),
            vmid: (101 + index).to_string(),
            source_id: catalog[if sample.cloud { "Cloud HCM" } else { "Proxmox" }],
            project_id,
            owner_id: Some(owner_id),
            bo_id: Some(contacts[1]),
            role_id: catalog[sample.role],
            location_id: (!sample.cloud).then(|| catalog["Phòng máy"]),
            environment: sample.environment,
            status: match sample.name.as_str() {
                "wms-app-old" => ServerStatus::Retired,
                "pay-app-01" | "hrm-app-02" => ServerStatus::Maintenance,
                "bi-app-02" => ServerStatus::Planned,
                _ => ServerStatus::Active,
            },
            os: if index % 4 == 3 { "Debian 13" } else { "Ubuntu 24.04" }.into(),
            services: match sample.role {
                "Web server" if sample.name == "proxy-01" => "HAProxy, Keepalived",
                "Web server" => "Nginx, Node.js",
                "Ứng dụng" => "Node.js, Docker",
                "Hàng đợi" if sample.service == "RabbitMQ" => "RabbitMQ, Redis",
                "Giám sát" => "Prometheus, Grafana, Loki, Zabbix",
                "VPN" => "OpenVPN",
                "Backup" => "Restic, OpenSSH",
                _ => sample.service,
            }
            .into(),
            cpu: Some(cpu),
            ram_gb: Some(ram_gb),
            disk_gb: Some(disk_gb),
            bandwidth: "1 Gbps".into(),
            bandwidth_mbps: Some(1000),
            zone: String::new(),
            gpu: None,
            gpu_ram_gb: None,
            vip_ip: String::new(),
            elastic_ip: String::new(),
            elastic_ip_id: String::new(),
            vpc_id: None,
            security_group_ids: Vec::new(),
            server_group_id: None,
            access: Some("SSH qua VPN".into()),
            note: String::new(),
            ips: vec![AssignedIp {
                network_id: network,
                address: sample.address.clone(),
                mac: String::new(),
                is_primary: true,
                note: String::new(),
                external_id: String::new(),
            }],
            ports: (sample.port > 0)
                .then(|| Port {
                    port: sample.port,
                    protocol: Protocol::Tcp,
                    service: sample.service.into(),
                    allowed_from: String::new(),
                })
                .into_iter()
                .collect(),
            disks: Vec::new(),
            running_services: Vec::new(),
            review_months: 3,
            depends_on: sample
                .depends_on
                .iter()
                .map(|name| Dependency { server_id: servers[name.as_str()], note: String::new() })
                .collect(),
        };
        servers.insert(&sample.name, servers::save(cipher, &mut tx, &actor, None, input).await?);
    }
    sqlx::query("UPDATE servers SET reviewed_at = now() - interval '5 months' WHERE id = ANY($1)")
        .bind([servers["portal-cache-01"], servers["erp-db-01"], servers["mail-app-01"]])
        .execute(&mut *tx)
        .await?;

    for &(code, ..) in PROJECTS {
        for (environment, name) in
            [(Environment::Production, "Production"), (Environment::Staging, "Staging")]
        {
            let shown: Vec<&Sample> = samples
                .iter()
                .filter(|sample| sample.project == code && sample.environment == environment)
                .filter(|sample| sample.name != "wms-app-old")
                .collect();
            if !shown.is_empty() {
                maps::add(cipher, &mut tx, &actor, projects[code].0, name, draw(&shown, &servers)?)
                    .await?;
            }
        }
    }

    for number in 1..=40 {
        let (kind, model) = match number % 4 {
            0 => ("Máy in", "Máy in A4"),
            3 => ("Màn hình", "Màn hình 27 inch"),
            _ => ("Laptop", "Laptop 14 inch"),
        };
        let input = AssetInput {
            tag: format!("TS-{number:04}"),
            type_id: catalog[kind],
            model: model.into(),
            serial: format!("DEMO{number:05}"),
            status: if number % 15 == 7 { AssetStatus::Repair } else { AssetStatus::InStock },
            location_id: Some(catalog["Văn phòng"]),
            purchased_on: None,
            price: Some(18_000_000),
            currency: "VND".into(),
            supplier: "Nhà cung cấp mẫu".into(),
            warranty_until: None,
            note: String::new(),
        };
        let (id, version) = assets::save(cipher, &mut tx, &actor, None, input).await?;
        if number % 3 != 1 {
            let holder = contacts[[0, 1, 2, 4, 5, 6, 7, 8, 9][number % 9]];
            assets::hand_over(cipher, &mut tx, &actor, id, version, holder, "").await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

/// Draws servers in columns from the internet to the data, joined by what they depend on.
fn draw(shown: &[&Sample], servers: &HashMap<&str, Uuid>) -> ApiResult<MapData> {
    let block = |id: &str, kind: &str, label: &str, x: usize, y: usize| {
        json!({
            "id": id, "kind": kind, "server_id": servers.get(id), "label": label, "note": "",
            "x": x, "y": y, "width": null, "height": null,
        })
    };
    let line = |source: &str, target: &str, source_port: i32, target_port: i32| {
        let protocol = match target_port {
            443 => "HTTPS",
            80 | 8080 => "HTTP",
            5432 | 3306 | 1433 => "SQL",
            6379 => "Redis",
            22 => "SSH",
            _ if target_port > 0 => "TCP",
            _ => "",
        };
        json!({
            "id": format!("{source}-{target}"), "source": source, "target": target,
            "label": "",
            "source_port": if source_port > 0 { source_port.to_string() } else { String::new() },
            "target_port": if target_port > 0 { target_port.to_string() } else { String::new() },
            "protocol": protocol,
            "both_ways": false,
        })
    };
    let mut columns: [(&str, Vec<&Sample>); 3] =
        [("DMZ", vec![]), ("LAN ứng dụng", vec![]), ("LAN dữ liệu", vec![])];
    for sample in shown {
        let column = match sample.role {
            "Web server" | "VPN" => 0,
            "Ứng dụng" | "Backup" | "Giám sát" => 1,
            _ => 2,
        };
        columns[column].1.push(sample);
    }
    let tallest = columns.iter().map(|(_, column)| column.len()).max().unwrap_or(0);
    let middle = 48 + 64 * tallest.saturating_sub(1);
    let mut nodes = vec![
        block("internet", "internet", "Internet", 0, middle),
        block("firewall", "firewall", "Firewall", 184, middle),
        block("note", "note", "Chỉ mở 443 từ ngoài vào. Quản trị qua VPN.", 0, middle + 104),
    ];
    let mut edges = vec![line("internet", "firewall", 0, 443)];
    let filled = columns.iter().filter(|(_, column)| !column.is_empty());
    for (at, (label, column)) in filled.enumerate() {
        let x = 360 + 280 * at;
        let top = 64 * (tallest - column.len());
        let mut zone = block(label, "zone", label, x, top);
        zone["width"] = json!(232);
        zone["height"] = json!(40 + 128 * column.len());
        nodes.push(zone);
        for (row, sample) in column.iter().enumerate() {
            nodes.push(block(&sample.name, "server", "", x + 40, top + 48 + 128 * row));
            if at == 0 {
                edges.push(line("firewall", &sample.name, 443, sample.port));
            }
            for name in &sample.depends_on {
                if let Some(target) = shown.iter().find(|target| target.name == *name) {
                    edges.push(line(&sample.name, name, sample.port, target.port));
                }
            }
        }
    }
    serde_json::from_value(json!({ "nodes": nodes, "edges": edges })).map_err(ApiError::internal)
}
