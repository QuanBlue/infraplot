# PostgreSQL field encryption

InfraPlot encrypts the fields below with AES-256-GCM in the backend. Keep the master key
outside PostgreSQL. The server, `create-admin`, `recover`, `demo-data` and `restore` read it
from `INFRAPLOT_KEY_FILE` or `--key-file`. Docker Compose already mounts this file.

## Upgrade and recovery

1. Back up the database and retain its current master key. Stop all old application instances
   before deploying migration 0019. Allow disk space for rewritten rows and PostgreSQL WAL.
2. Start the updated server with the same master key. After SQLx migrations, a dedicated
   connection takes a PostgreSQL advisory lock. The first pass authenticates existing ciphertext,
   encrypts legacy rows, fills blind indexes and attachment sizes, and writes the encrypted
   `crypto_meta.sentinel` in one transaction. The append-only log triggers are temporarily
   disabled under table locks in this transaction. A failure rolls back the data and trigger
   changes. The SQLx schema migration remains installed.
3. Subsequent startups verify the sentinel before backfilling remaining plaintext. They skip
   already encrypted values. If key verification fails, check the mounted key and database
   pairing. Keep the sentinel intact. If a legacy database contains no ciphertext or sentinel,
   the first successful run establishes its key.

[Key rotation](security.md#replace-the-encryption-key) requires stopping all writers. It
re-encrypts protected fields, recomputes blind indexes and replaces the sentinel atomically.
[Restore](backup.md#restore) verifies and upgrades a staging database before replacing the
destination. Keep the master key for each retained backup separate from the backup files.

## Coverage for Pass 1

Text uses the `enc:v1:` prefix. JSON uses a single `_enc` member holding encrypted text.
Binary values use format byte 1. Each field authenticates its row identifier and context.
Existing credential, certificate and TOTP ciphertext retains its original context.

| Table | Text | JSONB | Binary | Blind indexes |
|---|---|---|---|---|
| `servers` | `name`, `vmid`, `os`, `services`, `access`, `note`, `bandwidth`, `vip_ip`, `elastic_ip`, `elastic_ip_id`, `zone` | — | — | `vmid_bidx` |
| `server_disks` | `disk_id`, `partition`, `note` | — | — | — |
| `server_ports` | `service`, `allowed_from` | — | — | — |
| `server_dependencies` | `note` | — | — | — |
| `project_server_groups` | `name`, `note` | — | — | `name_bidx` |
| `projects` | `code`, `name`, `description`, `summary`, `category`, `icon_data` | `links` | — | `code_bidx` |
| `project_vpcs` | `name`, `provider`, `region`, `vpc_id`, `cidr`, `subnets`, `note` | — | — | — |
| `project_peerings` | `name`, `local_vpc`, `remote_vpc`, `remote_cidr`, `note` | — | — | — |
| `project_security_groups` | `name`, `sg_id`, `vpc_name`, `description` | `rules` | — | — |
| `project_services` | `name`, `external_id`, `region`, `endpoint`, `public_ip`, `note` | `details` | — | `name_bidx` |
| `firewall_rules` | `source`, `destination`, `port`, `nat_public`, `nat_private`, `ticket`, `requester`, `note` | — | — | — |
| `domains` | `name`, `target`, `provider`, `note` | — | — | — |
| `tls_monitors` | `username`, `password` | `live`, `config` | — | — |
| `domain_files` | `name`, `uploaded_by` | — | `data` | — |
| `vulnerabilities` | `title`, `cvss_vector`, `cve`, `cwe`, `owasp`, `rule_id`, `assessment`, `affected_target`, `description`, `poc`, `impact`, `remediation` | — | — | `fingerprint_bidx` |
| `vulnerability_activities` | `actor_name`, `body` | `meta` | — | — |
| `attachments` | `name`, `mime`, `uploaded_by` | — | `data` | — |
| `maps` | `name` | — | — | `name_bidx` |
| `map_versions` | `saved_by` | `data` | — | — |
| `contacts` | `name`, `email`, `phone`, `department`, `employee_code` | — | — | `name_email_bidx`, `name_bidx`, `email_bidx` |
| `assets` | `tag`, `model`, `serial`, `supplier`, `note` | — | — | `tag_bidx`, `serial_bidx` |
| `asset_assignments` | `note`, `assigned_by`, `returned_by`, `return_note` | — | — | — |
| `networks` | `name`, `note` | — | — | `name_bidx` |
| `prefixes` | `name`, `external_id`, `note` | — | — | — |
| `ip_addresses` | `mac`, `external_id`, `note` | — | — | — |
| `internet_links` | `name`, `provider`, `public_ips`, `bandwidth`, `note` | — | — | `name_bidx` |
| `alert_settings` | `smtp_host`, `smtp_from`, `smtp_to`, `webhook_url` | — | — | — |
| `secrets` | `label`, `username`, `db_engine`, `database_name`, `host`, `port`, `file_name`, `note`, `passphrase` | — | `value` | — |
| `users` | `name`, `avatar_mime` | `avatar_crop` | `totp_secret`, `totp_pending`, `avatar_original`, `avatar_cropped` | — |
| `sessions` | `ip`, `user_agent` | — | — | — |
| `api_tokens` | `name` | — | — | — |
| `report_templates` | `name` | `definition` | — | `name_bidx` |
| `audit_log` | `actor_email` | `detail` | — | — |
| `secret_access_log` | `label`, `user_email`, `ip` | — | — | — |
| `inventories` | `name`, `created_by` | — | — | — |
| `inventory_items` | `note`, `checked_by` | — | — | — |
| `catalog` | `name` | — | — | `name_bidx` |
| `permission_groups` | `name` | — | — | `name_bidx` |
| `login_attempts` | `account`, `ip` | — | — | `account_bidx`, `ip_bidx` |

## What remains visible

Pass 1 leaves `users.username`, `users.email`, `ip_addresses.address`, `prefixes.cidr` and `prefixes.gateway`
readable. Other visible metadata includes IDs, relationships, timestamps, status codes,
attachment sizes, public application branding, roles and permissions. Passwords and
authentication tokens retain their existing hashes.

Blind indexes use HMAC-SHA256 with a distinct key derived through HKDF-SHA256. They reveal
equality within an indexed field. Empty VMIDs and serial numbers use a null index. Search
loads authorized candidates and filters decrypted fields in the backend.

The upgrade changes live rows. Earlier backups, WAL, old row versions and snapshots may
still contain plaintext. Apply the installation’s storage protection and retention policies
to those copies.
