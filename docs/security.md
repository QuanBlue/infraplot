# Security

The goal is to offer the security features teams expect from
[NetBox](https://netboxlabs.com/docs/netbox/configuration/security/) and
[Snipe-IT](https://snipe-it.readme.io/docs/configuration), with safer defaults.

| Feature | InfraPlot |
|---|---|
| Password storage | Argon2id |
| Password rules | 12+ characters with upper case, lower case and a digit; must not contain the account name |
| New accounts | Created by an administrator with a one-time password that must be changed |
| Guessing | 5 failures per account and address, 50 per address, in 15 minutes |
| Two-factor | TOTP with 10 single-use recovery codes; required for admins and IT by default; codes cannot be replayed |
| Sessions | Stored as hashes; end after 8 idle hours or 7 days, on lock, password reset or password change |
| Cookies | `__Host-`, `Secure`, `HttpOnly`, `SameSite=Lax` |
| CSRF | Requests from other sites are rejected by origin |
| Headers | CSP without inline scripts, HSTS, no framing, `nosniff`, `same-origin` referrer |
| Permissions | Four global roles, project membership and permission groups. Hidden projects look like missing ones. |
| Audit log | Before and after values, append-only in the database |
| Server credentials | AES-256-GCM. Revealing a vault value requires a fresh authenticator code and creates a log entry. |
| [Database fields](encryption.md) | AES-256-GCM with row-specific authentication and keyed lookup indexes |
| Encryption key | A file outside the database, replaceable with `infraplot rotate-key` |
| API tokens | Read-only, stored as hashes, expiring, optional allowed addresses, 300 requests a minute |
| Uploads | Type checked by name and content, 10 MB, always downloaded and never displayed |
| Exports | Formula-safe CSV and Excel; every export is logged |
| Backups | AES-256-GCM with a separate key; checked after writing |
| Container | Read-only file system, no capabilities, not root |

## Roles

| Role | Can do |
|---|---|
| Super Admin (`superadmin`) | All projects and credentials, system settings, administrator accounts, permission groups, audit logs and backups |
| Project Admin (`project_admin`) | All projects and credentials, Owner assignments, project resources, reports and ordinary accounts |
| Office IT Admin (`office_admin`) | Assets, office networks, reports and ordinary accounts |
| User (`user`) | Project membership and permission group access |

### Credential access

Super Admins and Project Admins can view and edit credentials in every project. Other users, including Office IT Admins, must be the project's Owner (`owner`), Infra BO (`infra_bo`) or App BO (`app_bo`). Member (`member`) access alone never qualifies. Only Super Admins and Project Admins can assign, demote or remove Owners. They and the current project Owner can assign, demote or remove BOs. These restrictions also apply when editing an account's project list.

The same rule covers secret metadata, values, the reveal log, server access instructions and domain files. Changing vault secrets requires 2FA. Server responses, change history and reports redact access instructions per project. Editing other server fields preserves hidden instructions. New servers and imports ignore unauthorized instructions.

Moving a server with access instructions, vault secrets or reveal logs requires credential rights in both the original and destination projects. This includes servers whose secrets have been deleted but whose reveal logs remain.

Users without file access see a zero file count and cannot list, upload, download or delete domain files. Only Super Admins and Project Admins have file access on shared domains without a project.

Permission groups can grant editing rights such as `servers.edit` and `projects.edit` without granting credential access. The API rejects `secrets.view` and `secrets.edit` when creating or updating a group. Existing grants have no effect.

Only Super Admins can reset administrator accounts. For ordinary accounts with any Owner or BO role, password and 2FA resets require a Super Admin or Project Admin.

## Not available yet

LDAP, SAML and OpenID Connect sign-in.

## Replace the encryption key

```sh
cd deploy
docker compose exec -T app infraplot generate-key > secrets/new.key && chmod 644 secrets/new.key
docker compose stop app
docker compose run --rm -v "$PWD/secrets/new.key:/new.key:ro" app \
    rotate-key --old-key-file /run/secrets/infraplot_key --new-key-file /new.key
mv secrets/infraplot.key secrets/infraplot.old.key && mv secrets/new.key secrets/infraplot.key
docker compose up -d --force-recreate app
```

Backups made before the change still need the old key, so retain it separately from the backup files.
