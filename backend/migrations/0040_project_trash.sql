-- Soft-delete projects with a 30-day Trash retention window before permanent purge.

ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
    ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES users (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS projects_deleted_at_idx
    ON projects (deleted_at)
    WHERE deleted_at IS NOT NULL;

-- Allow reusing a trashed project's code; restoring checks uniqueness against live projects.
DROP INDEX IF EXISTS projects_code_key;
CREATE UNIQUE INDEX projects_code_key
    ON projects (code_bidx)
    WHERE deleted_at IS NULL;

-- Hide resources belonging to trashed projects from standard inventory, domain, firewall,
-- vulnerability and issue views while keeping their rows intact for 30-day restoration.
CREATE OR REPLACE VIEW server_rows AS
SELECT s.id, s.name, s.vmid, s.source_id, src.name AS source, src.cloud, s.project_id,
       p.code AS project, p.name AS project_name,
       COALESCE(p.owner_id, s.owner_id) AS owner_id,
       COALESCE(o.name, '') AS owner,
       COALESCE(p.bo_id, s.bo_id) AS bo_id,
       COALESCE(b.name, '') AS bo,
       s.role_id, r.name AS role, s.location_id, l.name AS location,
       s.environment, s.status, ip.primary_ip, coalesce(ip.ips, '') AS ips,
       coalesce(pt.ports, '') AS ports, s.os, s.cpu, s.ram_gb, s.disk_gb, s.access, s.note,
       s.reviewed_at, s.review_months,
       s.reviewed_at + make_interval(months => s.review_months) AS review_due, s.version, s.created_at, s.updated_at,
       s.bandwidth, s.vip_ip,
       s.vpc_id, v.name AS vpc_name, s.security_group_ids,
       s.zone, s.gpu, s.gpu_ram_gb,
       s.server_group_id, sg.name AS server_group_name, sg.icon AS server_group_icon,
       s.elastic_ip, s.elastic_ip_id, s.bandwidth_mbps, s.services
FROM servers s
JOIN catalog src ON src.id = s.source_id
JOIN catalog r ON r.id = s.role_id
JOIN projects p ON p.id = s.project_id
LEFT JOIN contacts o ON o.id = COALESCE(p.owner_id, s.owner_id)
LEFT JOIN contacts b ON b.id = COALESCE(p.bo_id, s.bo_id)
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
) pt ON pt.server_id = s.id
WHERE p.deleted_at IS NULL;

CREATE OR REPLACE VIEW domain_rows AS
SELECT d.id, d.kind, d.name, d.project_id, p.code AS project, p.name AS project_name,
       d.server_id, s.name AS server, d.target, d.provider, d.expires_on, d.auto_renew,
       d.cost, d.currency, d.note, d.version, d.created_at, d.updated_at,
       (SELECT count(*)::int FROM domain_files f WHERE f.domain_id = d.id) AS file_count,
       d.record_type, d.proxied, d.zero_trust, d.port, d.path
FROM domains d
LEFT JOIN projects p ON p.id = d.project_id
LEFT JOIN servers s ON s.id = d.server_id
WHERE p.id IS NULL OR p.deleted_at IS NULL;

CREATE OR REPLACE VIEW firewall_rows AS
SELECT f.id, f.project_id, p.code AS project, p.name AS project_name,
       f.direction, f.action, f.source, f.destination, f.port, f.protocol,
       f.nat_public, f.nat_private, f.status, f.ticket, f.requester, f.note,
       f.version, f.created_at, f.updated_at
FROM firewall_rules f
LEFT JOIN projects p ON p.id = f.project_id
WHERE p.id IS NULL OR p.deleted_at IS NULL;

CREATE OR REPLACE VIEW vulnerability_rows AS
SELECT v.*, p.code AS project, p.name AS project_name,
       u.name AS assignee_user_name, c.name AS assignee_contact_name,
       r.name AS reporter_name, verifier.name AS verified_by_name,
       (SELECT count(*)::int FROM vulnerability_assets a WHERE a.vulnerability_id = v.id) AS asset_count,
       (SELECT count(*)::int FROM vulnerability_activities a
          WHERE a.vulnerability_id = v.id AND a.kind = 'comment') AS comment_count,
       (SELECT count(*)::int FROM attachments a WHERE a.vulnerability_id = v.id) AS attachment_count
FROM vulnerabilities v
JOIN projects p ON p.id = v.project_id
LEFT JOIN users u ON u.id = v.assignee_user_id
LEFT JOIN contacts c ON c.id = v.assignee_contact_id
LEFT JOIN users r ON r.id = v.reporter_user_id
LEFT JOIN users verifier ON verifier.id = v.verified_by
WHERE p.deleted_at IS NULL;
