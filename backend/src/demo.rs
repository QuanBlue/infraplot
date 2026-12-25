//! Made-up data for trying the application. Uses the same code as the web forms.

use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::HashMap;
use uuid::Uuid;

use crate::{
    assets::{self, AssetInput, AssetStatus},
    auth::{Role, User},
    crud::{self, Resource},
    directory::{CatalogItem, CatalogKind, Contact, ContactKind},
    error::{ApiError, ApiResult},
    ipam::{AssignedIp, InternetLink, Network, Prefix},
    maps::{self, MapData},
    servers::{self, Dependency, Environment, Port, Protocol, ServerInput, ServerStatus},
};

async fn add<R: Resource>(
    db: &mut sqlx::PgConnection,
    value: serde_json::Value,
) -> ApiResult<Uuid> {
    let mut resource: R = serde_json::from_value(value).map_err(ApiError::internal)?;
    resource.clean()?;
    let id = Uuid::now_v7();
    crud::insert(db, &R::TABLE, id, &resource).await?;
    Ok(id)
}

/// Project, name, role, last two parts of the address, port, service and what it depends on.
type Sample = (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    i32,
    &'static str,
    &'static [&'static str],
);

const SERVERS: &[Sample] = &[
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
    ("PAY", "pay-db-01", "Database", "30.13", 3306, "MySQL", &[]),
    ("PAY", "pay-app-01", "Ứng dụng", "20.52", 8443, "HTTPS", &["pay-db-01"]),
    ("INFRA", "backup-01", "Backup", "20.5", 22, "SSH", &[]),
    ("INFRA", "monitor-01", "Giám sát", "20.6", 3000, "Dashboard", &[]),
    ("INFRA", "proxy-01", "Web server", "10.5", 443, "HTTPS", &[]),
    ("INFRA", "vpn-01", "VPN", "10.4", 1194, "VPN", &[]),
];

/// Fills an empty installation. Refuses to touch one that already has projects.
pub async fn load(db: &PgPool) -> ApiResult<()> {
    let mut tx = db.begin().await?;
    let projects: i64 =
        sqlx::query_scalar("SELECT count(*) FROM projects").fetch_one(&mut *tx).await?;
    if projects > 0 {
        return Err(ApiError::invalid("demo", "Hệ thống đã có dữ liệu."));
    }
    let actor = User {
        id: Uuid::nil(),
        email: "demo@example.com".into(),
        name: "Demo".into(),
        role: Role::Admin,
        must_change_password: false,
        two_factor: false,
        granted: Vec::new(),
    };

    let mut contacts = Vec::new();
    for (name, email, department, active) in [
        ("Trần Thu Hà", "ha.tran@example.com", "Phát triển", true),
        ("Nguyễn Hoàng Long", "long.nguyen@example.com", "Hạ tầng", true),
        ("Đỗ Khánh Linh", "linh.do@example.com", "Kho vận", true),
        ("Vũ Đức Mạnh", "manh.vu@example.com", "Tài chính", false),
        ("Bùi Gia Hân", "han.bui@example.com", "Kế toán", true),
    ] {
        let contact = json!(Contact {
            kind: ContactKind::Person,
            name: name.into(),
            email: email.into(),
            phone: String::new(),
            department: department.into(),
            active,
        });
        contacts.push(add::<Contact>(&mut tx, contact).await?);
    }
    let mut catalog = HashMap::new();
    for (kind, name, cloud) in [
        (CatalogKind::Source, "Proxmox", false),
        (CatalogKind::Source, "Cloud HCM", true),
        (CatalogKind::ServerRole, "Web server", false),
        (CatalogKind::ServerRole, "Ứng dụng", false),
        (CatalogKind::ServerRole, "Database", false),
        (CatalogKind::ServerRole, "Cache", false),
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
        catalog.insert(name, add::<CatalogItem>(&mut tx, item).await?);
    }
    let network = json!({ "name": "Nội bộ", "note": "Phòng máy và văn phòng" });
    let network = add::<Network>(&mut tx, network).await?;
    for (cidr, vlan, gateway, note) in [
        ("10.20.10.0/24", 10, "10.20.10.1", "DMZ"),
        ("10.20.20.0/24", 20, "10.20.20.1", "LAN ứng dụng"),
        ("10.20.30.0/28", 30, "10.20.30.1", "LAN database"),
        ("10.20.40.0/23", 40, "10.20.40.1", "Văn phòng"),
    ] {
        let prefix = json!({
            "network_id": network, "cidr": cidr, "vlan": vlan, "gateway": gateway, "note": note,
        });
        add::<Prefix>(&mut tx, prefix).await?;
    }
    let line = json!({
        "name": "Đường chính", "provider": "Nhà mạng A", "public_ips": "203.0.113.10",
        "bandwidth": "300 Mbps", "note": "",
    });
    add::<InternetLink>(&mut tx, line).await?;

    let mut projects = HashMap::new();
    for (code, name, owner) in [
        ("PORTAL", "Cổng khách hàng", 0),
        ("WMS", "Kho vận", 2),
        ("PAY", "Thanh toán", 3),
        ("INFRA", "Hạ tầng chung", 1),
    ] {
        let id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO projects (id, code, name, owner_id, bo_id) VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(code)
        .bind(name)
        .bind(contacts[owner])
        .bind(contacts[1])
        .execute(&mut *tx)
        .await?;
        projects.insert(code, (id, contacts[owner]));
    }

    let mut servers = HashMap::new();
    for (index, (project, name, role, address, port, service, depends_on)) in
        SERVERS.iter().enumerate()
    {
        let (project_id, owner_id) = projects[project];
        let input = ServerInput {
            name: (*name).into(),
            vmid: (101 + index).to_string(),
            source_id: catalog["Proxmox"],
            project_id,
            owner_id,
            bo_id: contacts[1],
            role_id: catalog[role],
            location_id: Some(catalog["Phòng máy"]),
            environment: if index % 7 == 6 {
                Environment::Staging
            } else {
                Environment::Production
            },
            status: match *name {
                "wms-app-old" => ServerStatus::Retired,
                "pay-app-01" => ServerStatus::Maintenance,
                _ => ServerStatus::Active,
            },
            os: "Ubuntu 24.04".into(),
            cpu: Some(4),
            ram_gb: Some(8),
            disk_gb: Some(100),
            access: "SSH qua VPN".into(),
            note: String::new(),
            ips: vec![AssignedIp {
                network_id: network,
                address: format!("10.20.{address}"),
                is_primary: true,
                note: String::new(),
            }],
            ports: (*port > 0)
                .then(|| Port {
                    port: *port,
                    protocol: Protocol::Tcp,
                    service: (*service).into(),
                    allowed_from: String::new(),
                })
                .into_iter()
                .collect(),
            review_months: 3,
            depends_on: depends_on
                .iter()
                .map(|name| Dependency { server_id: servers[name], note: String::new() })
                .collect(),
        };
        servers.insert(*name, servers::save(&mut tx, &actor, None, input).await?);
    }
    sqlx::query("UPDATE servers SET reviewed_at = now() - interval '5 months' WHERE name = $1")
        .bind("portal-cache-01")
        .execute(&mut *tx)
        .await?;

    let map = portal_map(&servers)?;
    maps::add(&mut tx, &actor, projects["PORTAL"].0, "Production", map).await?;

    for number in 1..=12 {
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
            status: if number == 7 { AssetStatus::Repair } else { AssetStatus::InStock },
            location_id: Some(catalog["Văn phòng"]),
            purchased_on: None,
            price: Some(18_000_000),
            supplier: "Nhà cung cấp mẫu".into(),
            warranty_until: None,
            note: String::new(),
        };
        let (id, version) = assets::save(&mut tx, &actor, None, input).await?;
        if number % 3 != 1 {
            let holder = contacts[number % 3];
            assets::hand_over(&mut tx, &actor, id, version, holder, "").await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

fn portal_map(servers: &HashMap<&str, Uuid>) -> ApiResult<MapData> {
    let block = |id: &str, kind: &str, label: &str, x: i32, y: i32| {
        json!({
            "id": id, "kind": kind, "server_id": servers.get(id), "label": label, "note": "",
            "x": x, "y": y, "width": null, "height": null,
        })
    };
    let zone = |id: &str, label: &str, x: i32| {
        let mut zone = block(id, "zone", label, x, 0);
        zone["width"] = json!(232);
        zone["height"] = json!(296);
        zone
    };
    let line = |source: &str, target: &str, label: &str| {
        json!({
            "id": format!("{source}-{target}"), "source": source, "target": target,
            "label": label, "both_ways": false,
        })
    };
    let nodes: Vec<Value> = vec![
        zone("dmz", "DMZ 10.20.10.0/24", 360),
        zone("lan", "LAN ứng dụng 10.20.20.0/24", 640),
        zone("db", "LAN database 10.20.30.0/28", 920),
        block("internet", "internet", "Internet", 0, 120),
        block("firewall", "firewall", "Firewall", 184, 120),
        block("portal-web-01", "server", "", 400, 110),
        block("portal-app-01", "server", "", 680, 48),
        block("portal-app-02", "server", "", 680, 176),
        block("portal-db-01", "server", "", 960, 48),
        block("portal-cache-01", "server", "", 960, 176),
        block("note", "note", "Chỉ mở 443 từ ngoài vào. Quản trị qua VPN.", 0, 224),
    ];
    let edges: Vec<Value> = vec![
        line("internet", "firewall", "443"),
        line("firewall", "portal-web-01", "443"),
        line("portal-web-01", "portal-app-01", "8080"),
        line("portal-web-01", "portal-app-02", "8080"),
        line("portal-app-01", "portal-db-01", "5432"),
        line("portal-app-02", "portal-cache-01", "6379"),
    ];
    serde_json::from_value(json!({ "nodes": nodes, "edges": edges })).map_err(ApiError::internal)
}
