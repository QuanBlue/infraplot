# Deployment Guide

InfraPlot ships as a **single Rust binary** with the compiled React frontend embedded directly inside it, paired with PostgreSQL 17 and Caddy for automatic HTTPS.

---

## Prerequisites

- Docker Engine & Docker Compose v2
- An internal or public hostname (e.g., `infraplot.example.internal`)
- Minimum 512 MB RAM and 1 vCPU

---

## 1. Quick Start (Docker Compose)

```bash
mkdir infraplot && cd infraplot
for f in docker-compose.yml Caddyfile setup.sh restore.sh .example.env; do
  curl -fsSLO "https://raw.githubusercontent.com/QuanBlue/infraplot/main/deploy/$f"
done
chmod +x setup.sh restore.sh
./setup.sh infraplot.example.internal
docker compose up -d
```

`setup.sh` automatically generates:
- `.env` with your hostname and database password (all settings are listed in `.example.env`)
- `secrets/infraplot.key` — 32-byte key for AES-256-GCM database encryption and the credential vault
- `secrets/backup.key` — key for the encrypted nightly backups

> **Important:** Keep a copy of both keys away from the server. Without `infraplot.key`, encrypted data cannot be read; without `backup.key`, backups cannot be restored.

---

## 2. Container Hardening

The default `deploy/docker-compose.yml` runs the `app` container with:
- Non-root user
- Read-only root filesystem (`read_only: true`)
- All Linux capabilities dropped (`cap_drop: [ALL]`)
- `no-new-privileges:true`
- Healthcheck on `/api/v1/health`

---

## 3. Upgrading

```bash
docker compose pull && docker compose up -d
```

Database migrations (`backend/migrations/*.sql`) and idempotent encryption backfills run automatically on startup inside a transaction.

---

## 4. Backup & Restore

Nightly encrypted backups are stored in the mounted backup volume. To restore from an encrypted backup archive:

```bash
./restore.sh /path/to/infraplot-....ipbak
```

To verify your deployment end-to-end (including wrong-key rejection and restore verification), run this from a clone of the repository:

```bash
deploy/smoke-test.sh
```
