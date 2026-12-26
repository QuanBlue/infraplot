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
| Permissions | Five roles, project membership, and permission groups per data type and action; hidden projects look like missing ones |
| Audit log | Before and after values, append-only in the database |
| Server credentials | AES-256-GCM; shown only to people with that permission, after a fresh two-factor code; every view is logged |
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
| Admin | Everything, including accounts, permissions, the audit log and backups |
| IT | Everything about projects, servers, maps, networks, assets and reports. **No server credentials** |
| HR | Assets and report templates |
| Project | View the servers and maps of their own projects |
| Employee | See and confirm the devices they hold |

Permission groups add rights to a role. For example, a "project lead" group with `maps.edit` and
`secrets.view` applies only to the projects its members already see.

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
