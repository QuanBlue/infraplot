# Architecture & At-Rest Encryption

## System Architecture

```
Browser (React 19 + Vite + Tailwind v4)
   │ HTTPS (Caddy reverse proxy, strict CSP & HSTS)
   ▼
InfraPlot Single Binary (Rust · Axum · SQLx)
   ├── Embedded Static SPA + REST API (/api/v1/*)
   ├── Application-Layer Crypto Engine (AES-256-GCM + HKDF-SHA256)
   └── Background Scheduler (Nightly encrypted backups & expiry alerts)
   │
   ▼
PostgreSQL 17 (128 encrypted columns across 36 tables)
```

---

## Application-Layer At-Rest PostgreSQL Encryption

Even if an attacker obtains a full SQL dump or raw disk snapshot of the PostgreSQL server, sensitive application data remains unreadable without the external `master_key`.

### Coverage
- **128 columns across 36 tables** encrypted using **AES-256-GCM**:
  - 114 text columns (`enc:v1:...` envelope)
  - 7 JSONB columns (`{"_enc": "enc:v1:..."}`)
  - 7 binary columns (versioned binary envelope)
- **Per-Row & Per-Column AAD Binding**: Every ciphertext authenticates `(table_name, column_name, row_id)` as Additional Authenticated Data (AAD), preventing ciphertext swapping between rows or columns.

### Blind Indexes for Exact Lookups & Uniqueness
- **17 HKDF-SHA256 + HMAC-SHA256 blind-index columns** (including 13 replacement unique indexes) allow PostgreSQL to enforce uniqueness and serve exact-match lookups without storing plaintext.

### Key Verification Sentinel & Rotation
- **`crypto_meta` sentinel**: On startup, InfraPlot verifies `master_key` against the sentinel before serving traffic and fails fast if the wrong key is supplied.
- **Automatic Startup Backfill**: Legacy plaintext rows are encrypted transactionally and idempotently on boot.
- **Zero-Downtime Key Rotation**: Rotate `master_key` cleanly via the built-in CLI (`infraplot rotate-key`), which re-wraps all 128 encrypted columns and recomputes all 17 blind indexes inside a single transaction with automatic rollback on failure.

For the full column-by-column inventory, see [`docs/encryption.md`](https://github.com/QuanBlue/infraplot/blob/main/docs/encryption.md).
