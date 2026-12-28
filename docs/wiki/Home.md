# InfraPlot Wiki

Welcome to the official documentation for **InfraPlot** — a self-hosted infrastructure inventory, Cloud & VPC network tracker, IPAM, and live auto-generated architecture topology workspace built with **Rust (Axum + SQLx)**, **React 19**, and **PostgreSQL**.

- **Landing Page**: [infraplot.thanhquan.dev](https://infraplot.thanhquan.dev)
- **Repository**: [github.com/QuanBlue/infraplot](https://github.com/QuanBlue/infraplot)
- **Latest Release**: [v1.0.0](https://github.com/QuanBlue/infraplot/releases/latest)

---

## Documentation Index

| Page | Description |
| :--- | :--- |
| **[Features Overview](Features-Overview)** | Projects, Servers, Auto-Gen Server Map, Cloud & Network, Domains & SSL, Office IPAM, IT Assets, Reports & Appearance. |
| **[Deployment Guide](Deployment-Guide)** | 2-minute Docker Compose setup, Caddy HTTPS, environment variables, upgrades, backups & restore. |
| **[Architecture & Encryption](Architecture-and-Encryption)** | Single-binary Rust + React architecture, AES-256-GCM at-rest PostgreSQL encryption (128 columns / 36 tables), blind indexes & key rotation. |
| **[Security & RBAC](Security-and-RBAC)** | Two-factor authentication (TOTP + recovery codes), per-project RBAC, append-only audit logs, and security hardening. |
| **[CLI & API Reference](CLI-and-API-Reference)** | Built-in CLI subcommands (`serve`, `backup`, `restore`, `rotate-key`, `encrypt-backfill`) and REST API overview. |

---

## Quick Start

```bash
mkdir infraplot && cd infraplot
for f in docker-compose.yml Caddyfile setup.sh restore.sh .example.env; do
  curl -fsSLO "https://raw.githubusercontent.com/QuanBlue/infraplot/main/deploy/$f"
done
chmod +x setup.sh restore.sh
./setup.sh infraplot.example.internal
docker compose up -d
```

Then open `https://infraplot.example.internal:18443` to complete initial Super Admin onboarding and TOTP 2FA setup.
