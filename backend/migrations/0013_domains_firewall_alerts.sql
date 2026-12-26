-- 1. Domains, SSL Certificates & Licenses + Encrypted Cert Vault
CREATE TABLE IF NOT EXISTS domains (
    id         uuid PRIMARY KEY,
    kind       text NOT NULL DEFAULT 'domain' CHECK (kind IN ('domain', 'ssl', 'license')),
    name       text NOT NULL CHECK (name <> ''),
    project_id uuid REFERENCES projects (id) ON DELETE SET NULL,
    server_id  uuid REFERENCES servers (id) ON DELETE SET NULL,
    target     text NOT NULL DEFAULT '',
    provider   text NOT NULL DEFAULT '',
    expires_on date,
    auto_renew boolean NOT NULL DEFAULT false,
    cost       bigint CHECK (cost >= 0),
    currency   text NOT NULL DEFAULT 'VND',
    note       text NOT NULL DEFAULT '',
    version    integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS domains_project_idx ON domains (project_id);
CREATE INDEX IF NOT EXISTS domains_expires_idx ON domains (expires_on);

CREATE TABLE IF NOT EXISTS domain_files (
    id          uuid PRIMARY KEY,
    domain_id   uuid NOT NULL REFERENCES domains (id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (name <> ''),
    kind        text NOT NULL DEFAULT 'cert' CHECK (kind IN ('cert', 'key', 'bundle', 'license', 'other')),
    size        integer NOT NULL,
    data        bytea NOT NULL,
    uploaded_by text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS domain_files_domain_idx ON domain_files (domain_id, created_at DESC);

CREATE OR REPLACE VIEW domain_rows AS
SELECT d.id, d.kind, d.name, d.project_id, p.code AS project, p.name AS project_name,
       d.server_id, s.name AS server, d.target, d.provider, d.expires_on, d.auto_renew,
       d.cost, d.currency, d.note, d.version, d.created_at, d.updated_at,
       (SELECT count(*)::int FROM domain_files f WHERE f.domain_id = d.id) AS file_count
FROM domains d
LEFT JOIN projects p ON p.id = d.project_id
LEFT JOIN servers s ON s.id = d.server_id;

-- 2. Firewall & NAT Matrix
CREATE TABLE IF NOT EXISTS firewall_rules (
    id          uuid PRIMARY KEY,
    project_id  uuid REFERENCES projects (id) ON DELETE SET NULL,
    direction   text NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound', 'outbound', 'internal')),
    action      text NOT NULL DEFAULT 'allow' CHECK (action IN ('allow', 'deny')),
    source      text NOT NULL DEFAULT '',
    destination text NOT NULL DEFAULT '',
    port        text NOT NULL DEFAULT '',
    protocol    text NOT NULL DEFAULT 'tcp' CHECK (protocol IN ('tcp', 'udp', 'tcp/udp', 'icmp', 'any')),
    nat_public  text NOT NULL DEFAULT '',
    nat_private text NOT NULL DEFAULT '',
    status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'active', 'closed')),
    ticket      text NOT NULL DEFAULT '',
    requester   text NOT NULL DEFAULT '',
    note        text NOT NULL DEFAULT '',
    version     integer NOT NULL DEFAULT 1,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS firewall_rules_project_idx ON firewall_rules (project_id);

CREATE OR REPLACE VIEW firewall_rows AS
SELECT f.id, f.project_id, p.code AS project, p.name AS project_name,
       f.direction, f.action, f.source, f.destination, f.port, f.protocol,
       f.nat_public, f.nat_private, f.status, f.ticket, f.requester, f.note,
       f.version, f.created_at, f.updated_at
FROM firewall_rules f
LEFT JOIN projects p ON p.id = f.project_id;

-- 3. Internal Alert Settings (SMTP / Internal Webhook, off by default for air-gapped LAN)
CREATE TABLE IF NOT EXISTS alert_settings (
    id              integer PRIMARY KEY CHECK (id = 1),
    enabled         boolean NOT NULL DEFAULT false,
    warn_days       integer NOT NULL DEFAULT 30 CHECK (warn_days BETWEEN 1 AND 180),
    smtp_enabled    boolean NOT NULL DEFAULT false,
    smtp_host       text NOT NULL DEFAULT '',
    smtp_port       integer NOT NULL DEFAULT 25 CHECK (smtp_port BETWEEN 1 AND 65535),
    smtp_from       text NOT NULL DEFAULT '',
    smtp_to         text NOT NULL DEFAULT '',
    webhook_enabled boolean NOT NULL DEFAULT false,
    webhook_url     text NOT NULL DEFAULT '',
    updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO alert_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 4. Extend issue_rows with expiring / expired Domains, SSLs & Licenses
CREATE OR REPLACE VIEW issue_rows AS
SELECT 'not_reviewed' AS issue, 'server' AS entity, id, name, project_id, project, owner,
       to_char(reviewed_at, 'YYYY-MM-DD') AS detail
FROM server_rows WHERE status <> 'retired' AND review_due < now()
UNION ALL
SELECT 'no_ports', 'server', id, name, project_id, project, owner, ''
FROM server_rows WHERE status = 'active' AND ports = ''
UNION ALL
SELECT 'retired_with_ip', 'server', id, name, project_id, project, owner, ips
FROM server_rows WHERE status = 'retired' AND ips <> ''
UNION ALL
SELECT 'inactive_contact', 'server', s.id, s.name, s.project_id, s.project, s.owner,
       concat_ws(', ', CASE WHEN NOT o.active THEN o.name END, CASE WHEN NOT b.active THEN b.name END)
FROM server_rows s JOIN contacts o ON o.id = s.owner_id JOIN contacts b ON b.id = s.bo_id
WHERE s.status <> 'retired' AND NOT (o.active AND b.active)
UNION ALL
SELECT 'inactive_contact', 'asset', a.id, a.tag, NULL, NULL, a.holder, ''
FROM asset_rows a JOIN contacts h ON h.id = a.holder_id WHERE NOT h.active
UNION ALL
SELECT 'warranty_ending', 'asset', id, tag, NULL, NULL, holder, to_char(warranty_until, 'YYYY-MM-DD')
FROM asset_rows
WHERE status <> 'retired' AND warranty_until BETWEEN current_date AND current_date + 30
UNION ALL
SELECT 'domain_expiring', 'domain', d.id, d.name, d.project_id, d.project, d.provider,
       to_char(d.expires_on, 'YYYY-MM-DD')
FROM domain_rows d
WHERE d.expires_on IS NOT NULL AND d.expires_on <= current_date + 30;
