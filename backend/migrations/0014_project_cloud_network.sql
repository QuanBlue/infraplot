-- Cloud Network & Security per Project: VPCs, Peering, Security Groups (Inbound/Outbound Rules)

CREATE TABLE IF NOT EXISTS project_vpcs (
    id         uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name       text NOT NULL CHECK (name <> ''),
    provider   text NOT NULL DEFAULT '',
    region     text NOT NULL DEFAULT '',
    vpc_id     text NOT NULL DEFAULT '',
    cidr       text NOT NULL DEFAULT '',
    subnets    text NOT NULL DEFAULT '',
    note       text NOT NULL DEFAULT '',
    version    integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_vpcs_project_idx ON project_vpcs (project_id);

CREATE TABLE IF NOT EXISTS project_peerings (
    id          uuid PRIMARY KEY,
    project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (name <> ''),
    kind        text NOT NULL DEFAULT 'peering'
        CHECK (kind IN ('peering', 'transit_gw', 'vpn', 'direct_connect')),
    local_vpc   text NOT NULL DEFAULT '',
    remote_vpc  text NOT NULL DEFAULT '',
    remote_cidr text NOT NULL DEFAULT '',
    status      text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'pending', 'inactive')),
    note        text NOT NULL DEFAULT '',
    version     integer NOT NULL DEFAULT 1,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_peerings_project_idx ON project_peerings (project_id);

CREATE TABLE IF NOT EXISTS project_security_groups (
    id          uuid PRIMARY KEY,
    project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (name <> ''),
    sg_id       text NOT NULL DEFAULT '',
    vpc_name    text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    rules       jsonb NOT NULL DEFAULT '[]'::jsonb,
    version     integer NOT NULL DEFAULT 1,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_sg_project_idx ON project_security_groups (project_id);
