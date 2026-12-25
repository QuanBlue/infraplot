//! Networks, address ranges, individual addresses and internet links.

use std::{collections::HashSet, net::IpAddr};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgConnection;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    AppState, audit,
    auth::{Permission, User},
    crud::{self, Resource, Table},
    error::{ApiError, ApiResult, Body, on_duplicate, text},
    table,
};

pub fn routes() -> Router<AppState> {
    crud::routes::<Network>("/networks")
        .merge(crud::routes::<Prefix>("/prefixes"))
        .merge(crud::routes::<InternetLink>("/internet-links"))
        .route("/prefixes/{id}/free", get(free))
        .route("/ips", get(list).post(reserve))
        .route("/ips/{id}", delete(unreserve))
}

/// People who enter servers must be able to choose a network.
fn may_view(user: &User) -> ApiResult<()> {
    user.require_any(&[Permission::NetworksView, Permission::ServersEdit])
}

fn may_edit(user: &User) -> ApiResult<()> {
    user.require(Permission::NetworksEdit)
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Network {
    name: String,
    note: String,
}

impl Resource for Network {
    const TABLE: Table = table!(
        "network",
        "networks",
        "name, note",
        "SELECT to_jsonb(t) FROM networks t ORDER BY lower(name)",
        ("name", "Tên vùng mạng này đã tồn tại.")
    );
    fn may_view(user: &User) -> ApiResult<()> {
        may_view(user)
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        may_edit(user)
    }
    fn clean(&mut self) -> ApiResult<()> {
        self.name = text("name", &self.name, 1, 100)?;
        self.note = text("note", &self.note, 0, 5000)?;
        Ok(())
    }
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Prefix {
    network_id: Uuid,
    cidr: String,
    vlan: Option<i32>,
    gateway: Option<String>,
    note: String,
}

impl Resource for Prefix {
    const TABLE: Table = table!(
        "prefix",
        "prefixes",
        "network_id, cidr, vlan, gateway, note",
        "SELECT to_jsonb(p) || jsonb_build_object('used',
            (SELECT count(*) FROM ip_addresses i
             WHERE i.network_id = p.network_id AND i.address <<= p.cidr))
         FROM prefixes p ORDER BY p.cidr",
        ("cidr", "Dải IP này đã có trong vùng mạng.")
    );
    fn may_view(user: &User) -> ApiResult<()> {
        may_view(user)
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        may_edit(user)
    }
    fn clean(&mut self) -> ApiResult<()> {
        let range = Range::parse(&self.cidr).ok_or_else(|| {
            ApiError::invalid("cidr", "Dải IP không đúng. Ví dụ đúng: 10.0.1.0/24.")
        })?;
        self.cidr = range.to_string();
        if self.vlan.is_some_and(|vlan| !(1..=4094).contains(&vlan)) {
            return Err(ApiError::invalid("vlan", "VLAN từ 1 đến 4094."));
        }
        self.gateway = match self.gateway.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(value) => {
                let gateway = parse_ip("gateway", value)?;
                if !range.contains(gateway) || range.bits == range.width() {
                    return Err(ApiError::invalid("gateway", "Gateway phải nằm trong dải IP."));
                }
                Some(gateway.to_string())
            }
        };
        self.note = text("note", &self.note, 0, 5000)?;
        Ok(())
    }
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct InternetLink {
    name: String,
    provider: String,
    public_ips: String,
    bandwidth: String,
    note: String,
}

impl Resource for InternetLink {
    const TABLE: Table = table!(
        "internet_link",
        "internet_links",
        "name, provider, public_ips, bandwidth, note",
        "SELECT to_jsonb(t) FROM internet_links t ORDER BY lower(name)",
        ("name", "Tên đường internet này đã tồn tại.")
    );
    fn may_view(user: &User) -> ApiResult<()> {
        may_view(user)
    }
    fn may_edit(user: &User) -> ApiResult<()> {
        may_edit(user)
    }
    fn clean(&mut self) -> ApiResult<()> {
        self.name = text("name", &self.name, 1, 100)?;
        self.provider = text("provider", &self.provider, 0, 200)?;
        self.public_ips = text("public_ips", &self.public_ips, 0, 1000)?;
        self.bandwidth = text("bandwidth", &self.bandwidth, 0, 100)?;
        self.note = text("note", &self.note, 0, 5000)?;
        Ok(())
    }
}

pub fn parse_ip(field: &'static str, value: &str) -> ApiResult<IpAddr> {
    value.trim().parse::<IpAddr>().map(|ip| ip.to_canonical()).map_err(|_| {
        ApiError::invalid(field, format!("\"{}\" không phải địa chỉ IP.", value.trim()))
    })
}

fn number(ip: IpAddr) -> u128 {
    match ip {
        IpAddr::V4(ip) => u32::from(ip).into(),
        IpAddr::V6(ip) => ip.into(),
    }
}

/// An address range such as 10.0.1.0/24.
#[derive(Clone, Copy, Debug)]
pub struct Range {
    first: IpAddr,
    bits: u32,
}

impl Range {
    /// Rejects ranges whose first address has host bits set, such as 10.0.1.5/24.
    pub fn parse(value: &str) -> Option<Self> {
        let (first, bits) = value.trim().split_once('/')?;
        let range = Self { first: first.parse().ok()?, bits: bits.parse().ok()? };
        (range.bits <= range.width() && number(range.first) & range.host_mask() == 0)
            .then_some(range)
    }

    fn width(self) -> u32 {
        if self.first.is_ipv4() { 32 } else { 128 }
    }

    fn host_mask(self) -> u128 {
        1u128.checked_shl(self.width() - self.bits).map_or(u128::MAX, |size| size - 1)
    }

    pub fn contains(self, ip: IpAddr) -> bool {
        ip.is_ipv4() == self.first.is_ipv4() && number(ip) & !self.host_mask() == number(self.first)
    }

    /// The first addresses a machine can use, skipping network and broadcast addresses.
    fn free(self, taken: &HashSet<IpAddr>, count: usize) -> Vec<IpAddr> {
        let first = number(self.first);
        let last = first + self.host_mask();
        let (from, to) =
            if self.width() - self.bits >= 2 { (first + 1, last - 1) } else { (first, last) };
        (from..=to)
            .map(|n| {
                if self.first.is_ipv4() {
                    IpAddr::V4((n as u32).into())
                } else {
                    IpAddr::V6(n.into())
                }
            })
            .filter(|ip| !taken.contains(ip))
            .take(count)
            .collect()
    }
}

impl std::fmt::Display for Range {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}/{}", self.first, self.bits)
    }
}

/// Suggests unused addresses. Saving still checks, so two people may see the same ones.
async fn free(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<String>>> {
    may_view(&user)?;
    let (cidr, gateway): (String, Option<String>) =
        sqlx::query_as("SELECT cidr::text, host(gateway) FROM prefixes WHERE id = $1")
            .bind(id)
            .fetch_one(&state.db)
            .await?;
    let taken: Vec<String> = sqlx::query_scalar(
        "SELECT host(i.address) FROM ip_addresses i JOIN prefixes p ON p.network_id = i.network_id
         WHERE p.id = $1 AND i.address <<= p.cidr",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    let taken = taken.iter().chain(&gateway).filter_map(|ip| ip.parse().ok()).collect();
    let range = Range::parse(&cidr).ok_or_else(|| ApiError::internal("stored range is invalid"))?;
    Ok(Json(range.free(&taken, 10).iter().map(IpAddr::to_string).collect()))
}

#[derive(Serialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct IpRow {
    id: Uuid,
    network_id: Uuid,
    network: String,
    address: String,
    /// `server`, `asset` or `reserved`.
    used_by: String,
    server_id: Option<Uuid>,
    server: Option<String>,
    project: Option<String>,
    asset_id: Option<Uuid>,
    asset: Option<String>,
    is_primary: bool,
    note: String,
    prefix: Option<String>,
}

async fn list(user: User, State(state): State<AppState>) -> ApiResult<Json<Vec<IpRow>>> {
    user.require(Permission::NetworksView)?;
    let rows = sqlx::query_as("SELECT * FROM ip_rows ORDER BY network, sort_key")
        .fetch_all(&state.db)
        .await?;
    Ok(Json(rows))
}

#[derive(Deserialize, TS)]
#[ts(export, export_to = "types.ts")]
pub struct Reservation {
    network_id: Uuid,
    address: String,
    note: String,
}

async fn reserve(
    user: User,
    State(state): State<AppState>,
    Body(input): Body<Reservation>,
) -> ApiResult<StatusCode> {
    may_edit(&user)?;
    let address = parse_ip("address", &input.address)?.to_string();
    let note = text("note", &input.note, 0, 1000)?;
    let id = Uuid::now_v7();
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "INSERT INTO ip_addresses (id, network_id, address, note) VALUES ($1, $2, $3::inet, $4)",
    )
    .bind(id)
    .bind(input.network_id)
    .bind(&address)
    .bind(&note)
    .execute(&mut *tx)
    .await
    .map_err(on_duplicate("address", "IP này đã được dùng hoặc giữ chỗ."))?;
    let detail = json!({ "address": address, "note": note });
    audit::record(&mut tx, Some(&user), "reserve", "ip", id, detail).await?;
    tx.commit().await?;
    Ok(StatusCode::CREATED)
}

/// Only reservations: addresses in use are released from the server or asset itself.
async fn unreserve(
    user: User,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    may_edit(&user)?;
    let mut tx = state.db.begin().await?;
    let address: String = sqlx::query_scalar(
        "DELETE FROM ip_addresses WHERE id = $1 AND server_id IS NULL AND asset_id IS NULL
         RETURNING host(address)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(&mut tx, Some(&user), "release", "ip", id, json!({ "address": address })).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// An address given to a server or asset.
#[derive(Clone, Debug, Serialize, Deserialize, sqlx::FromRow, TS)]
#[ts(export, export_to = "types.ts")]
pub struct AssignedIp {
    pub network_id: Uuid,
    pub address: String,
    pub is_primary: bool,
    pub note: String,
}

#[derive(Clone, Copy)]
pub enum IpOwner {
    Server(Uuid),
    Asset(Uuid),
}

impl IpOwner {
    fn ids(self) -> (Option<Uuid>, Option<Uuid>) {
        match self {
            Self::Server(id) => (Some(id), None),
            Self::Asset(id) => (None, Some(id)),
        }
    }
}

pub async fn assigned(db: &mut PgConnection, owner: IpOwner) -> ApiResult<Vec<AssignedIp>> {
    let (server, asset) = owner.ids();
    Ok(sqlx::query_as(
        "SELECT network_id, host(address) AS address, is_primary, note FROM ip_addresses
         WHERE server_id = $1 OR asset_id = $2 ORDER BY is_primary DESC, address",
    )
    .bind(server)
    .bind(asset)
    .fetch_all(db)
    .await?)
}

/// Makes `ips` the complete list of addresses of a server or asset.
pub async fn assign(
    db: &mut PgConnection,
    user: &User,
    owner: IpOwner,
    ips: &[AssignedIp],
) -> ApiResult<()> {
    let mut wanted = Vec::with_capacity(ips.len());
    for ip in ips {
        let address = parse_ip("ips", &ip.address)?.to_string();
        if wanted.iter().any(|(network, other, _)| *network == ip.network_id && *other == address) {
            return Err(ApiError::invalid("ips", format!("IP {address} bị nhập hai lần.")));
        }
        wanted.push((ip.network_id, address, ip));
    }

    let (server, asset) = owner.ids();
    // Clear first: the unique index allows one primary address at any moment.
    sqlx::query("UPDATE ip_addresses SET is_primary = false WHERE server_id = $1")
        .bind(server)
        .execute(&mut *db)
        .await?;
    let networks: Vec<Uuid> = wanted.iter().map(|(network, ..)| *network).collect();
    let addresses: Vec<&str> = wanted.iter().map(|(_, address, _)| address.as_str()).collect();
    sqlx::query(
        "DELETE FROM ip_addresses WHERE (server_id = $1 OR asset_id = $2)
         AND (network_id, host(address)) NOT IN (SELECT * FROM unnest($3::uuid[], $4::text[]))",
    )
    .bind(server)
    .bind(asset)
    .bind(networks)
    .bind(addresses)
    .execute(&mut *db)
    .await?;

    for (network, address, ip) in &wanted {
        // The WHERE clause leaves an address alone when someone else holds it.
        let saved = sqlx::query(
            "INSERT INTO ip_addresses AS i
                    (id, network_id, address, server_id, asset_id, is_primary, note)
             VALUES ($1, $2, $3::inet, $4, $5, $6, $7)
             ON CONFLICT (network_id, address) DO UPDATE
                SET is_primary = excluded.is_primary, note = excluded.note
                WHERE i.server_id = $4 OR i.asset_id = $5",
        )
        .bind(Uuid::now_v7())
        .bind(network)
        .bind(address)
        .bind(server)
        .bind(asset)
        .bind(ip.is_primary)
        .bind(text("ips", &ip.note, 0, 1000)?)
        .execute(&mut *db)
        .await?;
        if saved.rows_affected() == 0 {
            return Err(taken(db, user, *network, address).await?);
        }
    }
    Ok(())
}

/// Says who holds the address, but only to people who may see that.
async fn taken(
    db: &mut PgConnection,
    user: &User,
    network: Uuid,
    address: &str,
) -> ApiResult<ApiError> {
    let holder: String = sqlx::query_scalar(
        "SELECT coalesce('server ' || server, 'thiết bị ' || asset, 'giữ chỗ')
         FROM ip_rows WHERE network_id = $1 AND address = $2",
    )
    .bind(network)
    .bind(address)
    .fetch_one(db)
    .await?;
    let holder =
        if user.can(Permission::NetworksView) { format!(": {holder}") } else { String::new() };
    Ok(ApiError::invalid("ips", format!("IP {address} đã được dùng{holder}.")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        let free = |cidr: &str, taken: &[&str], count| {
            let taken = taken.iter().map(|ip| ip.parse().unwrap()).collect();
            let free = Range::parse(cidr).unwrap().free(&taken, count);
            free.iter().map(IpAddr::to_string).collect::<Vec<_>>()
        };
        assert_eq!(
            free("10.0.0.0/29", &["10.0.0.1", "10.0.0.3"], 9),
            ["10.0.0.2", "10.0.0.4", "10.0.0.5", "10.0.0.6"]
        );
        assert_eq!(free("10.0.0.0/31", &[], 9), ["10.0.0.0", "10.0.0.1"]);
        assert_eq!(free("0.0.0.0/0", &[], 1), ["0.0.0.1"]);
        assert_eq!(free("::/0", &[], 1), ["::1"]);
        for bad in ["10.0.0.1/24", "10.0.0.0/33", "10.0.0.0", "x/8", "::1/64"] {
            assert!(Range::parse(bad).is_none(), "{bad}");
        }
        let range = Range::parse("10.0.1.0/24").unwrap();
        assert!(range.contains("10.0.1.255".parse().unwrap()));
        assert!(!range.contains("10.0.2.0".parse().unwrap()));
        assert!(!range.contains("::1".parse().unwrap()));
    }
}
