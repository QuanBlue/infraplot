<div align="center">

<img src="docs/infraplot-icon-512.png" alt="InfraPlot logo" width="88" height="88">

# InfraPlot

**The open-source, self-hosted Server Inventory, IPAM, IT Asset Manager, and Auto-Generated Topology Map workspace.**<br>
Manage servers, Cloud VPCs & Security Groups, Domains & SSL certificates, office IPAM, PCs & IT devices, and live architecture diagrams in a single **Rust + React** binary backed by **AES-256-GCM encrypted PostgreSQL**.<br>
Lightweight NetBox & Snipe-IT alternative. Zero per-seat pricing. Zero telemetry. 100% on your own infrastructure.

[![Stars](https://img.shields.io/github/stars/QuanBlue/infraplot?color=f6cf8f)](https://github.com/QuanBlue/infraplot/stargazers)
[![Forks](https://img.shields.io/github/forks/QuanBlue/infraplot)](https://github.com/QuanBlue/infraplot/network/members)
[![Release](https://img.shields.io/github/v/release/QuanBlue/infraplot)](https://github.com/QuanBlue/infraplot/releases/latest)
[![Last Commit](https://img.shields.io/github/last-commit/QuanBlue/infraplot)](https://github.com/QuanBlue/infraplot/commits/main)
[![License](https://img.shields.io/badge/license-Apache--2.0-0a64d8)](LICENSE)
![Rust](https://img.shields.io/badge/Rust-Axum%20%2B%20SQLx-000000?logo=rust&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

**[Website](https://infraplot.thanhquan.dev/)** · **[Wiki](https://github.com/QuanBlue/infraplot/wiki)** · **[Releases](https://github.com/QuanBlue/infraplot/releases)** · **[Encryption Architecture](docs/encryption.md)** · **[Security](docs/security.md)** · **[Issues](https://github.com/QuanBlue/infraplot/issues)**

</div>

---

## Why InfraPlot

- **One workspace instead of four disconnected tools.** Replaces spreadsheets, static Draw.io diagrams, separate IPAM trackers, and IT asset lists with a single unified CMDB built for real operations teams.
- **Auto-generated live Server Maps.** Automatically generate interactive project architecture diagrams directly from your Cloud & Network inventory (VPCs, Subnets, VPC Peerings, Security Groups, Cloud Services, and custom Server Groups). When an IP or server status changes, diagrams stay in sync — with full version history and PNG/PDF export.
- **Full application-layer AES-256-GCM database encryption.** Encrypts **128 columns across 36 PostgreSQL tables** with per-row/column AAD binding, 17 HKDF-SHA256 blind indexes, a startup key-verification sentinel, and transactional zero-downtime key rotation (`infraplot rotate-key`). Even a raw SQL dump reveals zero plaintext.
- **Single static Rust binary + PostgreSQL.** Fast Axum + SQLx backend with the React 19 UI embedded inside. Runs in a hardened non-root, read-only container with all Linux capabilities dropped.
- **English & Vietnamese out of the box.** Instant language switching, 18 curated theme presets + custom hex color, custom brand logo upload, and Dark/Light mode.

---

## Features

**Project & Server Inventory**

- **Unified Overview & Triage**: Collapsible project-to-server tree table with instant `⌘K` / `Ctrl+K` global search across hostnames, IPs, VMIDs, projects, and owners. Automatically flags overdue reviews, undeclared ports, and inactive owners.
- **Custom Project Types & Server Groups**: Group projects by customer, SaaS, or internal category; organize servers into custom per-project Server Groups (with automatic role fallback).
- **Rich Server Records**: Hardware/VM specs, IP assignments, open ports, attached Security Groups, dependencies, change history, attachments, and 2FA-gated encrypted server credentials.
- **Bulk Excel & CSV Import/Export**: Downloadable Excel/CSV templates with column previews and formula-injection-safe exports across every major section.

**Cloud & Network + Live Topology Maps**

- **Cloud & Network**: Track VPCs, Subnets, VPC Peerings, Security Groups (dedicated Inbound / Outbound rule tabs with resizable scrollable tables), Firewall policies, and managed Cloud Services (DB, Cache, LB, Object Storage, File Storage).
- **Auto-Generated Server Map**: One-click topology generation from Cloud & Network + Server Groups, interactive drag-and-drop editing, version snapshots on every save, and PNG/PDF export.
- **Domains & SSL Vault**: Track domains, DNS records, TLS expiry alerts, and encrypted certificate file attachments.

**Office Management (IPAM & IT Assets)**

- **Office IPAM**: Visual IP matrix for office VLANs and employee subnets with database-level duplicate IP prevention.
- **PCs & Devices**: Track laptops, workstations, monitors, and peripherals with employee handover/return logs, stocktaking, and A4 printable QR inventory labels.

**Security, Encryption & Administration**

- **At-Rest PostgreSQL Encryption**: 128 encrypted columns across 36 tables (`AES-256-GCM` + per-row AAD + 17 HKDF blind indexes). See [docs/encryption.md](docs/encryption.md) and the [Architecture & Encryption Wiki](https://github.com/QuanBlue/infraplot/wiki/Architecture-and-Encryption).
- **Auth & Per-Project RBAC**: Argon2id passwords, RFC 6238 TOTP 2FA with single-use recovery codes, Super Admin / Admin / Project Admin / Member roles, and IP-restricted read-only API tokens.
- **Immutable Audit Log & Nightly Backups**: Append-only before/after audit trail, SSRF-protected alert webhooks, and automated encrypted nightly backups verified after writing.
- **Custom Reports & Appearance**: Column-picker report builder with multi-condition filters (`Filter rows where`) and saved Excel/CSV templates, plus 18 theme presets and custom brand icon upload.

---

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/overview.png" alt="InfraPlot unified server overview tree table and MinIO-style sidebar"><br><sub>Unified Overview &amp; Project Tree</sub></td>
    <td width="50%"><img src="docs/screenshots/server-map.png" alt="InfraPlot auto-generated live server and VPC topology map"><br><sub>Auto-Generated Server &amp; VPC Topology Map</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/cloud-network.png" alt="InfraPlot Cloud and Network Security Groups with Inbound and Outbound tabs"><br><sub>Cloud &amp; Network · Security Groups</sub></td>
    <td width="50%"><img src="docs/screenshots/appearance.png" alt="InfraPlot Appearance settings with 18 theme color presets and live preview"><br><sub>18 Theme Presets &amp; Live Workspace Preview</sub></td>
  </tr>
</table>

---

## FAQ

<details>
<summary><strong>Is InfraPlot free for commercial self-hosting?</strong></summary>

Yes. InfraPlot is open-source under the [Apache-2.0 License](LICENSE) with no per-seat fees, feature paywalls, or external cloud dependencies.
</details>

<details>
<summary><strong>How does at-rest PostgreSQL encryption work?</strong></summary>

InfraPlot encrypts 128 sensitive columns across 36 PostgreSQL tables at the application layer using `AES-256-GCM` with per-row/column AAD binding, using an external 32-byte `master_key` stored outside the database. Exact lookups and unique constraints use 17 HKDF-SHA256 blind-index columns. You can rotate keys transactionally with `infraplot rotate-key`. Full details in [docs/encryption.md](docs/encryption.md).
</details>

<details>
<summary><strong>How does Auto-Gen Server Map work?</strong></summary>

Define your project's VPCs, Subnets, VPC Peerings, Security Groups, Cloud Services, and custom Server Groups once — then click **Auto-gen** in Server Map to generate a grouped, live-linked architecture diagram automatically. You can refine positions manually, track version history, and export PNG/PDF.
</details>

<details>
<summary><strong>Can I import existing server and device spreadsheets?</strong></summary>

Yes. Both Servers and PCs & Devices support Excel (`.xlsx`) and CSV bulk import with downloadable reference templates and column mapping previews, plus Excel/CSV export across all sections.
</details>

---

## Quick Start

Requires **Docker Engine** and **Docker Compose v2**.

No source code or build needed: the image is pulled from `ghcr.io/quanblue/infraplot`.

```bash
mkdir infraplot && cd infraplot
for f in docker-compose.yml Caddyfile setup.sh restore.sh .example.env; do
  curl -fsSLO "https://raw.githubusercontent.com/QuanBlue/infraplot/main/deploy/$f"
done
chmod +x setup.sh restore.sh
./setup.sh infraplot.example.internal
docker compose up -d
docker compose exec app infraplot create-admin --username admin --email you@example.com --name "Your Name"
```

Open `https://infraplot.example.internal:18443` and sign in with that username or email and the printed one-time password. Caddy provisions HTTPS automatically.

To run without Caddy over plain HTTP (not encrypted, trusted networks only), also download `docker-compose.http.yml`, then:

```bash
echo 'COMPOSE_FILE=docker-compose.yml:docker-compose.http.yml' >> .env
echo 'HTTP_PORT=9080' >> .env
docker compose up -d --remove-orphans
```

To explore with realistic sample data first:

```bash
docker compose exec app infraplot demo-data
```

> [!IMPORTANT]
> **Back up `secrets/` off-server.** One key decrypts nightly backup archives and the other (`master_key`) decrypts [at-rest PostgreSQL fields](docs/encryption.md). See [Deployment Guide](https://github.com/QuanBlue/infraplot/wiki/Deployment-Guide) and [docs/backup.md](docs/backup.md).

### Upgrade & Recovery

```bash
docker compose pull && docker compose up -d
```

To build from source instead, clone the repository and run in `deploy/`:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Locked out of an account? Reset password and 2FA via CLI (it also prints the username):

```bash
docker compose exec app infraplot recover --email you@example.com
```

---

## Configuration

Set these in `.env` (see [`deploy/.example.env`](deploy/.example.env)), then run `docker compose up -d`:

| Variable | Default | Description |
|---|---|---|
| `INFRAPLOT_REQUIRE_2FA` | `staff` | 2FA policy: `optional`, `staff` (admins & IT), or `everyone` |
| `INFRAPLOT_BACKUP_HOUR` | `19` | Nightly encrypted backup schedule (UTC hour) |
| `INFRAPLOT_VERSION` | `latest` | Image tag to run |
| `HTTPS_PORT` | `18443` | The one published port (HTTPS) |

---

## Documentation

- **[GitHub Wiki](https://github.com/QuanBlue/infraplot/wiki)** — Complete operational documentation
  - [Features Overview](https://github.com/QuanBlue/infraplot/wiki/Features-Overview)
  - [Deployment Guide](https://github.com/QuanBlue/infraplot/wiki/Deployment-Guide)
  - [Architecture & At-Rest Encryption](https://github.com/QuanBlue/infraplot/wiki/Architecture-and-Encryption)
  - [Security & RBAC](https://github.com/QuanBlue/infraplot/wiki/Security-and-RBAC)
  - [CLI & API Reference](https://github.com/QuanBlue/infraplot/wiki/CLI-and-API-Reference)
- [Encryption Column Inventory (`docs/encryption.md`)](docs/encryption.md)
- [Security Architecture (`docs/security.md`)](docs/security.md) & [Security Policy (`SECURITY.md`)](SECURITY.md)

---

## Local Development

Requires **Rust stable**, **Node.js 22+**, and **Docker**.

```bash
docker compose -f deploy/docker-compose.dev.yml up -d
export DATABASE_URL=postgres://infraplot:dev@127.0.0.1:55432/infraplot

cd backend
cargo test                                     # runs unit/integration tests & regenerates frontend/src/api/types.ts
cargo run -- generate-key > /tmp/infraplot.key
cargo run -- serve --insecure-cookies --key-file /tmp/infraplot.key

cd frontend && npm install && npm run dev      # http://localhost:5180
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before submitting pull requests.

## License

Licensed under the [Apache-2.0 License](LICENSE). Bundled IBM Plex fonts use the [SIL Open Font License](frontend/src/fonts/OFL-LICENSE.txt).
