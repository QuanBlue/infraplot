-- Load balancers, object storage, file storage and NAS that belong to a project.
CREATE TABLE IF NOT EXISTS project_services (
    id          uuid PRIMARY KEY,
    project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    kind        text NOT NULL
        CHECK (kind IN ('load_balancer', 'object_storage', 'file_storage', 'nas')),
    name        text NOT NULL CHECK (name <> ''),
    external_id text NOT NULL DEFAULT '',
    region      text NOT NULL DEFAULT '',
    status      text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'pending', 'inactive')),
    vpc_id      uuid REFERENCES project_vpcs (id) ON DELETE SET NULL,
    subnet_id   uuid REFERENCES prefixes (id) ON DELETE SET NULL,
    endpoint    text NOT NULL DEFAULT '',
    public_ip   text NOT NULL DEFAULT '',
    size_gb     integer CHECK (size_gb > 0),
    details     jsonb NOT NULL DEFAULT '{}',
    note        text NOT NULL DEFAULT '',
    version     integer NOT NULL DEFAULT 1,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS project_services_name_idx
    ON project_services (project_id, kind, lower(name));

-- Open ports come from the inbound rules of a server's Security Groups. Ports typed
-- by hand before this change still show for servers that have no such rule.
CREATE OR REPLACE VIEW server_rows AS
SELECT s.id, s.name, s.vmid, s.source_id, src.name AS source, src.cloud, s.project_id,
       p.code AS project, p.name AS project_name, s.owner_id, o.name AS owner, s.bo_id,
       b.name AS bo, s.role_id, r.name AS role, s.location_id, l.name AS location,
       s.environment, s.status, ip.primary_ip, coalesce(ip.ips, '') AS ips,
       coalesce(sgp.ports, pt.ports, '') AS ports, s.os, s.cpu, s.ram_gb, s.disk_gb, s.access, s.note,
       s.reviewed_at, s.review_months,
       s.reviewed_at + make_interval(months => s.review_months) AS review_due, s.version, s.created_at, s.updated_at,
       s.bandwidth, s.vip_ip,
       s.vpc_id, v.name AS vpc_name, s.security_group_ids,
       s.zone, s.gpu, s.gpu_ram_gb
FROM servers s
JOIN catalog src ON src.id = s.source_id
JOIN catalog r ON r.id = s.role_id
JOIN projects p ON p.id = s.project_id
JOIN contacts o ON o.id = s.owner_id
JOIN contacts b ON b.id = s.bo_id
LEFT JOIN catalog l ON l.id = s.location_id
LEFT JOIN project_vpcs v ON v.id = s.vpc_id
LEFT JOIN (
    SELECT server_id, max(host(address)) FILTER (WHERE is_primary) AS primary_ip,
           string_agg(host(address), ', ' ORDER BY is_primary DESC, address) AS ips
    FROM ip_addresses WHERE server_id IS NOT NULL GROUP BY server_id
) ip ON ip.server_id = s.id
LEFT JOIN (
    SELECT server_id, string_agg(port || '/' || protocol, ', ' ORDER BY port, protocol) AS ports
    FROM server_ports GROUP BY server_id
) pt ON pt.server_id = s.id
LEFT JOIN LATERAL (
    SELECT string_agg(DISTINCT coalesce(nullif(rule->>'port', ''), 'All') || '/' || (rule->>'protocol'), ', ') AS ports
    FROM project_security_groups g, jsonb_array_elements(g.rules) AS rule
    WHERE g.id = ANY (s.security_group_ids) AND rule->>'direction' = 'inbound'
) sgp ON true;
