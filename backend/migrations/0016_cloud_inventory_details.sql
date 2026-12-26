-- Fields found missing while entering a real cloud project: zone and GPU on servers,
-- HDD/SSD disks, structured subnets, provider IDs.
ALTER TABLE servers
    ADD COLUMN IF NOT EXISTS zone       text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS gpu        integer CHECK (gpu > 0),
    ADD COLUMN IF NOT EXISTS gpu_ram_gb integer CHECK (gpu_ram_gb > 0);

ALTER TABLE server_disks DROP CONSTRAINT IF EXISTS server_disks_kind_check;
ALTER TABLE server_disks ADD CONSTRAINT server_disks_kind_check
    CHECK (kind IN ('local', 'hdd', 'ssd', 'san', 'ceph', 'nas', 'nvme', 'other'));

-- A subnet is an address range that belongs to a VPC, so IP management and the
-- cloud view share one record.
ALTER TABLE prefixes
    ADD COLUMN IF NOT EXISTS vpc_id      uuid REFERENCES project_vpcs (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS name        text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS external_id text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS prefixes_vpc_idx ON prefixes (vpc_id);

ALTER TABLE ip_addresses ADD COLUMN IF NOT EXISTS external_id text NOT NULL DEFAULT '';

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
) pt ON pt.server_id = s.id;
