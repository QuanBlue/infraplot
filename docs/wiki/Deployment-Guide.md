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
git clone https://github.com/QuanBlue/infraplot.git
cd infraplot/deploy
./setup.sh infraplot.example.internal
docker compose up -d --build
```

`setup.sh` automatically generates:
- `deploy/.env` with your hostname and database configuration
- `deploy/secrets/` containing high-entropy cryptographic keys:
  - `db_password` — PostgreSQL password
  - `master_key` — 32-byte key for AES-256-GCM at-rest database encryption & credential vault
  - `backup_key` — Passphrase for encrypted nightly backups

> **Important:** Back up `deploy/secrets/master_key` and `deploy/secrets/backup_key` in an offline password manager / HSM. Without `master_key`, encrypted PostgreSQL rows cannot be decrypted.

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
cd infraplot
git pull origin main
cd deploy
docker compose up -d --build app
```

Database migrations (`backend/migrations/*.sql`) and idempotent encryption backfills run automatically on startup inside a transaction.

---

## 4. Backup & Restore

Nightly encrypted backups are stored in the mounted backup volume. To restore from an encrypted backup archive:

```bash
cd infraplot/deploy
./restore.sh /path/to/backup.enc
```

To verify your deployment end-to-end (including wrong-key rejection and restore verification), run:

```bash
./smoke-test.sh
```
