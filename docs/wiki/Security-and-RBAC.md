# Security & RBAC

InfraPlot is built from the ground up for sensitive internal infrastructure data.

---

## Authentication & Sessions
- **Password Hashing**: Argon2id with per-user salts.
- **Two-Factor Authentication (2FA)**: Standard RFC 6238 TOTP with replay protection, rate limiting, and single-use recovery codes.
- **Hardened Cookies**: `HttpOnly`, `SameSite=Lax`, conditional `Secure` flag, automatic idle & absolute expiry, and immediate session revocation on password change or account disablement.
- **CSRF & Origin Protection**: Strict `same_origin_only` middleware on all mutating `/api/v1/*` routes.

## Role-Based Access Control (RBAC)

Global roles grant a baseline. Permission groups add permissions, and project memberships grant access within individual projects. Editing projects, assets, networks or vulnerabilities includes viewing them.

| Global role | Default access |
| --- | --- |
| Super Admin (`superadmin`) | All permissions, including system settings, backups, audit logs, administrator accounts and permission group changes. |
| Project Admin (`project_admin`) | All projects, membership and Owner assignments, servers and credentials, domain files, maps, vulnerabilities, report templates and ordinary user accounts. Office assets and network administration require additional permissions. |
| Office IT Admin (`office_admin`) | Assets, office networks, report templates and ordinary user accounts. Project access depends on membership or additional permissions. |
| User (`user`) | Access through project membership and permission groups. |

Both administrator roles below Super Admin can inspect permission groups. Only Super Admins can change groups or their membership. Only Super Admins can reset administrator accounts. Super Admins and Project Admins can reset passwords and 2FA for ordinary users who are Owners or BOs. Office IT Admins can reset other ordinary user accounts.

### Project membership

| Project role | Access within the project |
| --- | --- |
| Owner (`owner`) | All BO capabilities plus editing project details, archiving and restoring the project, and managing BOs and Members. |
| Infra BO (`infra_bo`) and App BO (`app_bo`) | Edit servers, server groups, imports, attachments, maps, cloud networks and services, firewall rules, domains and certificates, vulnerabilities and secrets. Neither role grants project settings or membership changes. |
| Member (`member`) | Read project resources without editing them or accessing secrets. |

Only Super Admins and Project Admins can assign, demote or remove Owners. They and the current project Owner can assign, demote or remove BOs. These restrictions also apply when editing an account's project list. Project contact fields do not grant membership. Owners and BOs can use network lookups for servers.

### Server credentials and domain files

Super Admins and Project Admins have access across all projects. An Owner, Infra BO or App BO has access only in the project where they hold that role. This rule also applies to Office IT Admins. Members have no credential access through membership.

- The vault protects credential metadata, values and the access log. Changing secrets requires 2FA. Revealing a value requires a fresh authenticator code and creates a log entry.
- Server lists, details, change history and reports hide the access instructions (`access`) for each unauthorized project. Editing a server preserves hidden instructions. Creation and import discard unauthorized instructions. The Excel import template omits `access` for users without credential rights in any project.
- Moving a server with access instructions, vault secrets or reveal logs requires credential access in both the original and destination projects.
- Only users with credential access can see domain file counts or list, upload, download and delete files. Only Super Admins and Project Admins can access files on unassigned domains. Moving a domain with files requires file access at both ends.
- Permission groups cannot grant these rights. The API rejects `secrets.view` and `secrets.edit` on group creation and update. Existing entries are ignored. Remove them before saving a legacy group. Neither `servers.edit` nor `projects.edit` grants credential access.

### Shared lists

Contacts and locations accept any of `projects.edit`, `servers.edit` or `assets.edit`. Sources and server roles require `projects.edit` or `servers.edit`. Asset types require `assets.edit`. Changing a catalog item's kind requires permission for both kinds. Project membership alone does not grant shared list editing.

### Upgrade and API access

Migration 0027 converts global `admin` accounts to `project_admin` and project `admin` memberships to `owner`. Review former administrators who need office permissions. Login and `/auth/me` return `owner_projects` and `bo_projects` in place of `admin_projects`.

- **API Tokens**: Scoped read-only tokens with optional CIDR IP allowlists, per-token rate limiting, and instant revocation.

## Hardening Controls
- **HTTP Security Headers**: Strict Content Security Policy (`frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, and conditional HSTS.
- **SSRF Protection**: Outbound alert webhooks validate resolved IPs to block loopback, link-local, and metadata endpoints.
- **Safe Exports & Downloads**: Filename sanitization, `Cache-Control: no-store` on sensitive downloads, and spreadsheet formula-injection escaping across all CSV/XLSX exports.
- **Append-Only Audit Log**: Every mutation and credential reveal is recorded with before/after diffs and cannot be edited or deleted from the application.

## Email delivery and sign-in

Migration 0028 adds outbound SMTP, a shared request inbox and an event queue. Mail sending starts only after a Super Admin saves an enabled sender in **System → Email**. The first sender form can reuse the old LAN relay host, port and From address. The original connectivity test and Webhook settings remain in **Alerts**. Its fixed To list is never used for individual messages.

1. Choose an active administrator. Each administrator can have one mailbox. Set From, display name, SMTP host, port and the application origin used in messages.
2. Use required STARTTLS or implicit TLS for authenticated SMTP. A blank username selects unauthenticated delivery. LAN relay mode sends messages in cleartext, including temporary passwords and login codes. Reserve it for an isolated trusted network. Changing the SMTP host, port, transport, username or owner requires entering the password again for authenticated delivery.
3. **Send me a test** delivers to the signed-in Super Admin. The last 100 deliveries show recipient, mailbox, type and outcome. A successful send means the SMTP server accepted the message.
4. Choose one enabled default for OTP and automated notifications. Locking or demoting its owner to User stops use of that mailbox. Select another default to resume delivery.

SMTP configuration and passwords, request details and log recipients use the application's encryption key and participate in key rotation. Message bodies, login codes and temporary passwords are excluded from mail logs. Treat the receiving mailbox as a sign-in credential.

### Requests and password delivery

The sign-in form accepts account and password reset requests. Administrators review them under **Users → Inbox**. Verify the requester independently before approving. New accounts always start as ordinary users. A reset requires an exact normalized username and email match on an active account, along with the same reset permissions as the Users page. It signs out existing sessions and keeps the second factor. Approval and rejection are final.

Creation from Users, quick creation by a project owner, administrator resets and inbox approvals send the username and temporary password through the acting administrator's enabled mailbox or the default. A successful send clears the password from the API response. With no sender or a delivery failure, hand off the password displayed once through a private channel. First sign-in requires a password change.

### Email codes

After a correct password, accounts with authenticator 2FA can request a six-digit code at sign-in. Each code is scoped to one pending session, expires after five minutes and allows five attempts. A new code supersedes the previous one. Resends require 60 seconds. Request and verification rate limits also apply across sessions. Authenticator and recovery codes remain available. Vault access still requires a fresh authenticator code.

### Notification recipients

The worker checks active accounts and current access at delivery time. It matches active directory contacts to user accounts by email and sends a separate message per event and recipient. A contact alone grants no access.

| Event | Recipients |
| --- | --- |
| Account request | Active administrators with inbox access |
| Project membership added or changed | The affected member |
| Project membership removed | Current project owners, Project Admins and Super Admins |
| Vulnerability created, updated or commented on | Assignee, watchers, authorized reporter and project team |
| SSL/TLS certificate deadlines, monitored domain down or recovered | Project team, falling back to Project Admins and Super Admins |
| Device handover | Current holder, Office Admins and Super Admins |
| Device returned | Office Admins and Super Admins |

The project team includes Owner and both BO roles, plus the project's listed owner, PM and BO contacts with project access. The worker checks for committed events every two seconds and scans deadlines every minute using Vietnam local dates. It schedules one reminder inside the configured warning window and one at expiry, catching up through the following day. Only SSL/TLS certificates have reminders; domain registration, device warranty and vulnerability SLA dates do not. Set the threshold under **Alerts**. Failed event deliveries get up to three attempts. Passwords and OTPs are sent immediately and never queued.
