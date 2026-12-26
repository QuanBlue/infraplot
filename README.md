# InfraPlot

Self-hosted server inventory, IP address management, IT asset tracking and live project maps
for small ops teams. One Rust binary with an embedded React interface, and PostgreSQL.

- **Servers**: IP, ports, VMID, function, project, owner, business owner, dependencies, history,
  CSV import, and a list of what needs attention (no owner, overdue review, undeclared ports).
- **IP addresses**: networks, ranges and free addresses. The database refuses duplicates.
- **Server maps**: draw each project from its real servers; names and IPs follow the inventory.
  Versions, PNG and PDF export.
- **Assets**: PCs and devices, handover and return, QR labels, stocktaking.
- **Reports**: choose columns and filters, save templates, export CSV or Excel.
- **Security**: roles and permission groups, two-factor authentication, append-only audit log,
  encrypted server credentials, read-only API tokens.
- **Backup**: encrypted every night, checked after writing, restored with one command.

The interface is in Vietnamese. See the [user guide](docs/guide.md).

## Install

You need Docker with Compose, and a host name that points to the server.

```sh
cd deploy
./setup.sh infraplot.example.internal
docker compose up -d --build
docker compose exec app infraplot create-admin --email you@example.com --name "Your name"
```

Open `https://infraplot.example.internal` and sign in with the printed one-time password.
The certificate comes from Caddy's internal authority, so browsers warn until you trust it.

To look around first, add made-up data to the empty installation:
`docker compose exec app infraplot demo-data`.

**Keep a copy of both files in `deploy/secrets/` away from this server.** One key opens backup
files and the other opens [encrypted database fields](docs/encryption.md). See
[backup and restore](docs/backup.md).

Update with `git pull && docker compose up -d --build`. When the database layout changes, a backup
is taken first.

Locked out? `docker compose exec app infraplot recover --email you@example.com` resets the
password and two-factor authentication of an account.

## Settings

Set these in `deploy/.env`, then run `docker compose up -d`.

| Variable | Default | Meaning |
|---|---|---|
| `INFRAPLOT_REQUIRE_2FA` | `staff` | Who must use two-factor authentication: `optional`, `staff` (admins and IT) or `everyone` |
| `INFRAPLOT_BACKUP_HOUR` | `19` | Hour of the nightly backup, in UTC |
| `HTTP_PORT`, `HTTPS_PORT` | `80`, `443` | Published ports |

## Develop

Rust stable, Node.js 22 and Docker.

```sh
docker compose -f deploy/docker-compose.dev.yml up -d
export DATABASE_URL=postgres://infraplot:dev@127.0.0.1:55432/infraplot

cd backend
cargo test                                     # also regenerates frontend/src/api/types.ts
cargo run -- generate-key > /tmp/infraplot.key
cargo run -- serve --insecure-cookies --key-file /tmp/infraplot.key

cd frontend && npm install && npm run dev      # http://localhost:5180
```

Build the frontend once (`npm run build`) if you want port 8200 to serve the interface too.
See [CONTRIBUTING.md](CONTRIBUTING.md) before you send a change.

See [docs/security.md](docs/security.md) for the security design and
[SECURITY.md](SECURITY.md) to report a vulnerability. Licensed under [Apache-2.0](LICENSE).
The bundled IBM Plex fonts use the [SIL Open Font License](frontend/src/fonts/OFL-LICENSE.txt).
