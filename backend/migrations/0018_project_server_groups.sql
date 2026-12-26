-- Custom per-project server groups so each project can organize servers
-- (e.g. K8s Prod Cluster, Core DB, HAProxy Edge, Analytics) instead of only grouping by role.
CREATE TABLE IF NOT EXISTS project_server_groups (
    id          uuid PRIMARY KEY,
    project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name        text NOT NULL,
    icon        text NOT NULL DEFAULT 'server',
    note        text NOT NULL DEFAULT '',
    sort_order  integer NOT NULL DEFAULT 0,
    version     integer NOT NULL DEFAULT 1,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, name)
);

CREATE INDEX IF NOT EXISTS project_server_groups_project_idx
    ON project_server_groups (project_id, sort_order, name);

ALTER TABLE servers
    ADD COLUMN IF NOT EXISTS server_group_id uuid REFERENCES project_server_groups (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS servers_server_group_idx ON servers (server_group_id);

CREATE OR REPLACE VIEW server_rows AS
SELECT s.id, s.name, s.vmid, s.source_id, src.name AS source, src.cloud, s.project_id,
       p.code AS project, p.name AS project_name, s.owner_id, o.name AS owner, s.bo_id,
       b.name AS bo, s.role_id, r.name AS role, s.location_id, l.name AS location,
       s.environment, s.status, ip.primary_ip, coalesce(ip.ips, '') AS ips,
       coalesce(pt.ports, '') AS ports, s.os, s.cpu, s.ram_gb, s.disk_gb, s.access, s.note,
       s.reviewed_at, s.review_months,
       s.reviewed_at + make_interval(months => s.review_months) AS review_due, s.version, s.created_at, s.updated_at,
       s.bandwidth, s.vip_ip,
       s.vpc_id, v.name AS vpc_name, s.security_group_ids,
       s.zone, s.gpu, s.gpu_ram_gb,
       s.server_group_id, sg.name AS server_group_name, sg.icon AS server_group_icon
FROM servers s
JOIN catalog src ON src.id = s.source_id
JOIN catalog r ON r.id = s.role_id
JOIN projects p ON p.id = s.project_id
JOIN contacts o ON o.id = s.owner_id
JOIN contacts b ON b.id = s.bo_id
LEFT JOIN catalog l ON l.id = s.location_id
LEFT JOIN project_vpcs v ON v.id = s.vpc_id
LEFT JOIN project_server_groups sg ON sg.id = s.server_group_id
LEFT JOIN (
    SELECT server_id, max(host(address)) FILTER (WHERE is_primary) AS primary_ip,
           string_agg(host(address), ', ' ORDER BY is_primary DESC, address) AS ips
    FROM ip_addresses WHERE server_id IS NOT NULL GROUP BY server_id
) ip ON ip.server_id = s.id
LEFT JOIN (
    SELECT server_id, string_agg(port || '/' || protocol, ', ' ORDER BY port, protocol) AS ports
    FROM server_ports GROUP BY server_id
) pt ON pt.server_id = s.id;

-- Custom project category / group (e.g. customer name, SaaS, Internal, Core Infra).
ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS projects_category_idx ON projects (category);
