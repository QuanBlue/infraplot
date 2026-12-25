-- Extra permissions on top of what a role already allows.
CREATE TABLE permission_groups (
    id          uuid PRIMARY KEY,
    name        text NOT NULL CHECK (name <> ''),
    permissions text[] NOT NULL DEFAULT '{}',
    version     integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX permission_groups_name_key ON permission_groups (lower(name));
CREATE TABLE permission_group_members (
    group_id uuid NOT NULL REFERENCES permission_groups (id) ON DELETE CASCADE,
    user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, user_id)
);
CREATE INDEX permission_group_members_user_idx ON permission_group_members (user_id);

CREATE TABLE api_tokens (
    id           uuid PRIMARY KEY,
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name         text NOT NULL CHECK (name <> ''),
    token_hash   bytea NOT NULL UNIQUE,
    allowed_ips  cidr[] NOT NULL DEFAULT '{}',
    expires_at   timestamptz NOT NULL,
    last_used_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_tokens_user_idx ON api_tokens (user_id);

-- A person or team: server owner, back office contact, or holder of a device.
CREATE TABLE contacts (
    id         uuid PRIMARY KEY,
    kind       text NOT NULL CHECK (kind IN ('person', 'team')),
    name       text NOT NULL CHECK (name <> ''),
    email      text NOT NULL DEFAULT '',
    phone      text NOT NULL DEFAULT '',
    department text NOT NULL DEFAULT '',
    active     boolean NOT NULL DEFAULT true,
    version    integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX contacts_name_email_key ON contacts (lower(name), lower(email));

-- Short lists that administrators maintain.
CREATE TABLE catalog (
    id     uuid PRIMARY KEY,
    kind   text NOT NULL CHECK (kind IN ('source', 'server_role', 'location', 'asset_type')),
    name   text NOT NULL CHECK (name <> ''),
    -- For sources only: servers from a cloud must have a VMID.
    cloud   boolean NOT NULL DEFAULT false,
    active  boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX catalog_name_key ON catalog (kind, lower(name));

ALTER TABLE projects
    ADD COLUMN owner_id uuid REFERENCES contacts (id),
    ADD COLUMN bo_id    uuid REFERENCES contacts (id);

CREATE TABLE servers (
    id          uuid PRIMARY KEY,
    name        text NOT NULL CHECK (name <> ''),
    vmid        text NOT NULL DEFAULT '',
    source_id   uuid NOT NULL REFERENCES catalog (id),
    project_id  uuid NOT NULL REFERENCES projects (id),
    owner_id    uuid NOT NULL REFERENCES contacts (id),
    bo_id       uuid NOT NULL REFERENCES contacts (id),
    role_id     uuid NOT NULL REFERENCES catalog (id),
    location_id uuid REFERENCES catalog (id),
    environment text NOT NULL
        CHECK (environment IN ('production', 'staging', 'development', 'test', 'dr')),
    status      text NOT NULL CHECK (status IN ('planned', 'active', 'maintenance', 'retired')),
    os          text NOT NULL DEFAULT '',
    cpu         integer CHECK (cpu > 0),
    ram_gb      integer CHECK (ram_gb > 0),
    disk_gb     integer CHECK (disk_gb > 0),
    access      text NOT NULL DEFAULT '',
    note        text NOT NULL DEFAULT '',
    reviewed_at timestamptz NOT NULL DEFAULT now(),
    -- How often someone has to confirm the record is still right.
    review_months integer NOT NULL DEFAULT 3 CHECK (review_months BETWEEN 1 AND 24),
    version     integer NOT NULL DEFAULT 1,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX servers_vmid_key ON servers (source_id, vmid) WHERE vmid <> '';
CREATE INDEX servers_project_idx ON servers (project_id);

CREATE TABLE server_ports (
    server_id uuid NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    port      integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
    protocol  text NOT NULL CHECK (protocol IN ('tcp', 'udp')),
    service   text NOT NULL DEFAULT '',
    allowed_from text NOT NULL DEFAULT '',
    PRIMARY KEY (server_id, port, protocol)
);
CREATE TABLE server_dependencies (
    server_id     uuid NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    depends_on_id uuid NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    note          text NOT NULL DEFAULT '',
    PRIMARY KEY (server_id, depends_on_id),
    CHECK (server_id <> depends_on_id)
);
CREATE INDEX server_dependencies_target_idx ON server_dependencies (depends_on_id);

CREATE TABLE assets (
    id             uuid PRIMARY KEY,
    tag            text NOT NULL CHECK (tag <> ''),
    type_id        uuid NOT NULL REFERENCES catalog (id),
    model          text NOT NULL DEFAULT '',
    serial         text NOT NULL DEFAULT '',
    status         text NOT NULL
        CHECK (status IN ('in_stock', 'in_use', 'repair', 'lost', 'retired')),
    -- Set by handing over and returning, never edited directly.
    holder_id      uuid REFERENCES contacts (id),
    location_id    uuid REFERENCES catalog (id),
    purchased_on   date,
    price          bigint CHECK (price >= 0),
    supplier       text NOT NULL DEFAULT '',
    warranty_until date,
    note           text NOT NULL DEFAULT '',
    version        integer NOT NULL DEFAULT 1,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'in_use') = (holder_id IS NOT NULL))
);
CREATE UNIQUE INDEX assets_tag_key ON assets (lower(tag));
CREATE UNIQUE INDEX assets_serial_key ON assets (lower(serial)) WHERE serial <> '';
CREATE INDEX assets_holder_idx ON assets (holder_id);

CREATE TABLE asset_assignments (
    id           uuid PRIMARY KEY,
    asset_id     uuid NOT NULL REFERENCES assets (id) ON DELETE CASCADE,
    contact_id   uuid NOT NULL REFERENCES contacts (id),
    note         text NOT NULL DEFAULT '',
    assigned_by  text NOT NULL,
    assigned_at  timestamptz NOT NULL DEFAULT now(),
    confirmed_at timestamptz,
    returned_by  text,
    returned_at  timestamptz,
    return_note  text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX asset_assignments_open_key ON asset_assignments (asset_id)
    WHERE returned_at IS NULL;
CREATE INDEX asset_assignments_asset_idx ON asset_assignments (asset_id, assigned_at DESC);

CREATE TABLE inventories (
    id         uuid PRIMARY KEY,
    name       text NOT NULL CHECK (name <> ''),
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    closed_at  timestamptz
);
CREATE TABLE inventory_items (
    inventory_id uuid NOT NULL REFERENCES inventories (id) ON DELETE CASCADE,
    asset_id     uuid NOT NULL REFERENCES assets (id),
    result       text NOT NULL DEFAULT 'pending'
        CHECK (result IN ('pending', 'found', 'missing', 'mismatch')),
    note         text NOT NULL DEFAULT '',
    checked_by   text,
    checked_at   timestamptz,
    PRIMARY KEY (inventory_id, asset_id)
);

-- Addresses are unique within a network. Two isolated cloud networks may both use 10.0.0.5.
CREATE TABLE networks (
    id      uuid PRIMARY KEY,
    name    text NOT NULL CHECK (name <> ''),
    note    text NOT NULL DEFAULT '',
    version integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX networks_name_key ON networks (lower(name));
CREATE TABLE prefixes (
    id         uuid PRIMARY KEY,
    network_id uuid NOT NULL REFERENCES networks (id),
    cidr       cidr NOT NULL,
    vlan       integer CHECK (vlan BETWEEN 1 AND 4094),
    gateway    inet,
    note       text NOT NULL DEFAULT '',
    version    integer NOT NULL DEFAULT 1,
    UNIQUE (network_id, cidr),
    CHECK (gateway << cidr)
);
CREATE TABLE ip_addresses (
    id         uuid PRIMARY KEY,
    network_id uuid NOT NULL REFERENCES networks (id),
    address    inet NOT NULL CHECK (address = host(address)::inet),
    -- An address with neither a server nor an asset is reserved.
    server_id  uuid REFERENCES servers (id),
    asset_id   uuid REFERENCES assets (id),
    is_primary boolean NOT NULL DEFAULT false,
    note       text NOT NULL DEFAULT '',
    UNIQUE (network_id, address),
    CHECK (server_id IS NULL OR asset_id IS NULL)
);
CREATE UNIQUE INDEX ip_addresses_primary_key ON ip_addresses (server_id) WHERE is_primary;
CREATE INDEX ip_addresses_server_idx ON ip_addresses (server_id);
CREATE INDEX ip_addresses_asset_idx ON ip_addresses (asset_id);
CREATE TABLE internet_links (
    id         uuid PRIMARY KEY,
    name       text NOT NULL CHECK (name <> ''),
    provider   text NOT NULL DEFAULT '',
    public_ips text NOT NULL DEFAULT '',
    bandwidth  text NOT NULL DEFAULT '',
    note       text NOT NULL DEFAULT '',
    version    integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX internet_links_name_key ON internet_links (lower(name));

CREATE TABLE maps (
    id         uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects (id),
    name       text NOT NULL CHECK (name <> ''),
    archived   boolean NOT NULL DEFAULT false,
    version    integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX maps_name_key ON maps (project_id, lower(name)) WHERE NOT archived;
CREATE TABLE map_versions (
    map_id   uuid NOT NULL REFERENCES maps (id) ON DELETE CASCADE,
    version  integer NOT NULL,
    data     jsonb NOT NULL,
    saved_by text NOT NULL,
    saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (map_id, version)
);

CREATE TABLE report_templates (
    id         uuid PRIMARY KEY,
    name       text NOT NULL CHECK (name <> ''),
    definition jsonb NOT NULL,
    version    integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX report_templates_name_key ON report_templates (lower(name));

CREATE TABLE attachments (
    id          uuid PRIMARY KEY,
    server_id   uuid REFERENCES servers (id),
    asset_id    uuid REFERENCES assets (id),
    name        text NOT NULL CHECK (name <> ''),
    mime        text NOT NULL,
    data        bytea NOT NULL,
    uploaded_by text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(server_id, asset_id) = 1)
);
CREATE INDEX attachments_server_idx ON attachments (server_id);
CREATE INDEX attachments_asset_idx ON attachments (asset_id);

CREATE TABLE secrets (
    id         uuid PRIMARY KEY,
    server_id  uuid NOT NULL REFERENCES servers (id),
    kind       text NOT NULL CHECK (kind IN ('password', 'ssh_key', 'other')),
    label      text NOT NULL CHECK (label <> ''),
    username   text NOT NULL DEFAULT '',
    -- Encrypted by the application.
    value      bytea NOT NULL,
    version    integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX secrets_server_idx ON secrets (server_id);
-- No foreign keys: entries outlive the secret and the account.
CREATE TABLE secret_access_log (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at         timestamptz NOT NULL DEFAULT now(),
    secret_id  uuid NOT NULL,
    server_id  uuid NOT NULL,
    label      text NOT NULL,
    user_id    uuid NOT NULL,
    user_email text NOT NULL,
    ip         text NOT NULL
);
CREATE INDEX secret_access_log_server_idx ON secret_access_log (server_id, id DESC);

CREATE FUNCTION is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER secret_access_log_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON secret_access_log
    FOR EACH STATEMENT EXECUTE FUNCTION is_append_only();

-- One row per record with every name resolved. Lists and reports both read these.
CREATE VIEW server_rows AS
SELECT s.id, s.name, s.vmid, s.source_id, src.name AS source, src.cloud, s.project_id,
       p.code AS project, p.name AS project_name, s.owner_id, o.name AS owner, s.bo_id,
       b.name AS bo, s.role_id, r.name AS role, s.location_id, l.name AS location,
       s.environment, s.status, ip.primary_ip, coalesce(ip.ips, '') AS ips,
       coalesce(pt.ports, '') AS ports, s.os, s.cpu, s.ram_gb, s.disk_gb, s.access, s.note,
       s.reviewed_at, s.review_months,
       s.reviewed_at + make_interval(months => s.review_months) AS review_due, s.version, s.created_at, s.updated_at
FROM servers s
JOIN catalog src ON src.id = s.source_id
JOIN catalog r ON r.id = s.role_id
JOIN projects p ON p.id = s.project_id
JOIN contacts o ON o.id = s.owner_id
JOIN contacts b ON b.id = s.bo_id
LEFT JOIN catalog l ON l.id = s.location_id
LEFT JOIN (
    SELECT server_id, max(host(address)) FILTER (WHERE is_primary) AS primary_ip,
           string_agg(host(address), ', ' ORDER BY is_primary DESC, address) AS ips
    FROM ip_addresses WHERE server_id IS NOT NULL GROUP BY server_id
) ip ON ip.server_id = s.id
LEFT JOIN (
    SELECT server_id, string_agg(port || '/' || protocol, ', ' ORDER BY port, protocol) AS ports
    FROM server_ports GROUP BY server_id
) pt ON pt.server_id = s.id;

CREATE VIEW asset_rows AS
SELECT a.id, a.tag, a.type_id, t.name AS type, a.model, a.serial, a.status, a.holder_id,
       h.name AS holder, h.department, a.location_id, l.name AS location, a.purchased_on,
       a.price, a.supplier, a.warranty_until, a.note, a.version, a.created_at, a.updated_at
FROM assets a
JOIN catalog t ON t.id = a.type_id
LEFT JOIN contacts h ON h.id = a.holder_id
LEFT JOIN catalog l ON l.id = a.location_id;

CREATE VIEW ip_rows AS
SELECT i.id, i.network_id, n.name AS network, host(i.address) AS address, i.address AS sort_key,
       CASE WHEN i.server_id IS NOT NULL THEN 'server' WHEN i.asset_id IS NOT NULL THEN 'asset'
            ELSE 'reserved' END AS used_by,
       i.server_id, s.name AS server, s.project_id, p.code AS project, i.asset_id,
       a.tag AS asset, i.is_primary, i.note,
       (SELECT x.cidr::text FROM prefixes x WHERE x.network_id = i.network_id
           AND i.address <<= x.cidr ORDER BY masklen(x.cidr) DESC LIMIT 1) AS prefix
FROM ip_addresses i
JOIN networks n ON n.id = i.network_id
LEFT JOIN servers s ON s.id = i.server_id
LEFT JOIN projects p ON p.id = s.project_id
LEFT JOIN assets a ON a.id = i.asset_id;

-- Records that probably need attention.
CREATE VIEW issue_rows AS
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
WHERE status <> 'retired' AND warranty_until BETWEEN current_date AND current_date + 30;

-- ---------------------------------------------------------------- sign-ins

ALTER TABLE users ADD last_login_at timestamptz;
-- Lets people recognise and end their own sessions.
ALTER TABLE sessions
    ADD id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    ADD ip text NOT NULL DEFAULT '',
    ADD user_agent text NOT NULL DEFAULT '';
