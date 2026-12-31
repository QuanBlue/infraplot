# CLI & API Reference

## CLI Subcommands

Run inside the `app` container (e.g., `docker compose exec app infraplot <command>`):

| Command | Description |
| :--- | :--- |
| `infraplot serve` | Start the HTTP server (default port `8200`), run pending migrations and encryption backfill. |
| `infraplot rotate-key --new-key-file <path>` | Transactionally re-encrypt protected columns and blind indexes with a new 32-byte master key. |
| `infraplot backup` | Trigger an immediate encrypted database backup. |
| `infraplot restore <file>` | Restore an encrypted backup archive and verify cryptographic integrity. |

---

## REST API (`/api/v1`)

All endpoints are mounted under `/api/v1` and return JSON (except binary file/export endpoints):

| Group | Base Path | Highlights |
| :--- | :--- | :--- |
| **Health** | `/api/v1/health` | Database connectivity probe (`200 { "status": "ok" }`). |
| **Auth & Profile** | `/api/v1/auth/*` | Login, 2FA verify, session list/revoke, password change, avatar upload. |
| **Account requests** | `/api/v1/auth/requests`, `/api/v1/mail/inbox` | Public POST, admin GET and POST to `/mail/inbox/{id}` with an `approve` boolean. |
| **Login OTP** | `/api/v1/auth/2fa/email` | Check availability with GET and send with POST. Submit `email: true` and `code` to the 2FA verification endpoint. |
| **SMTP** | `/api/v1/mail/boxes`, `/api/v1/mail/logs` | Super Admin list, save, delete, POST to `/mail/boxes/{id}/test` and read delivery logs. See [email configuration](Security-and-RBAC.md#email-delivery-and-sign-in). |
| **Projects** | `/api/v1/projects/*` | CRUD, project types, custom server groups, members, cloud & network, cloud services, exports. |
| **Servers** | `/api/v1/servers/*` | Inventory CRUD, open ports, credentials vault, attachments, history. |
| **Server Maps** | `/api/v1/maps/*` | Topology CRUD, auto-generate from Cloud & Network, version snapshots. |
| **Domains & SSL** | `/api/v1/domains/*` | Domains, DNS/SSL metadata, encrypted cert file upload/download, Excel export. |
| **IPAM & Assets** | `/api/v1/ipam/*`, `/api/v1/assets/*` | Office subnets, IP matrix, IT devices, QR label SVG generation. |
| **Import / Reports** | `/api/v1/import/*`, `/api/v1/reports/*` | Excel/CSV templates & bulk import, custom filtered report exports. |
| **System** | `/api/v1/settings/*`, `/api/v1/audit`, `/api/v1/backups` | Appearance (18 theme presets & brand icon), immutable audit log, encrypted backups. |

Domain records accept `protocol` as `"https"` or `"http"`. It defaults to HTTPS on create. An update that omits it keeps the stored protocol. You can supply a URL such as `http://app.example.org:8080/status` in `name`. Its scheme, explicit port, and non-root path populate `protocol`, `port`, and `path`. Without an explicit port, the address uses the protocol default (443 for HTTPS, 80 for HTTP). New website checks default to the domain protocol and retain their own settings after creation.
