# Security & RBAC

InfraPlot is built from the ground up for sensitive internal infrastructure data.

---

## Authentication & Sessions
- **Password Hashing**: Argon2id with per-user salts.
- **Two-Factor Authentication (2FA)**: Standard RFC 6238 TOTP with replay protection, rate limiting, and single-use recovery codes.
- **Hardened Cookies**: `HttpOnly`, `SameSite=Lax`, conditional `Secure` flag, automatic idle & absolute expiry, and immediate session revocation on password change or account disablement.
- **CSRF & Origin Protection**: Strict `same_origin_only` middleware on all mutating `/api/v1/*` routes.

## Role-Based Access Control (RBAC)
- **Super Admin**: Full system administration, user management, backups, audit log inspection, and appearance customization.
- **Admin**: Manages every project, device and ordinary user account. Cannot open system settings, backups or the audit log, change permission groups or other administrators, or read server credentials unless a permission group grants it.
- **Project Admin**: Full management of servers, cloud networks, maps, domains, and members within assigned projects.
- **Member**: Read-only access scoped strictly to assigned projects, with cross-project IDOR checks enforced on every resource handler.
- **API Tokens**: Scoped read-only tokens with optional CIDR IP allowlists, per-token rate limiting, and instant revocation.

## Hardening Controls
- **HTTP Security Headers**: Strict Content Security Policy (`frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, and conditional HSTS.
- **SSRF Protection**: Outbound alert webhooks validate resolved IPs to block loopback, link-local, and metadata endpoints.
- **Safe Exports & Downloads**: Filename sanitization, `Cache-Control: no-store` on sensitive downloads, and spreadsheet formula-injection escaping across all CSV/XLSX exports.
- **Append-Only Audit Log**: Every mutation and credential reveal is recorded with before/after diffs and cannot be edited or deleted from the application.
