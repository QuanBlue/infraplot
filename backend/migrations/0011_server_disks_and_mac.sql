CREATE TABLE IF NOT EXISTS server_disks (
    id         uuid PRIMARY KEY,
    server_id  uuid NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    disk_id    text NOT NULL DEFAULT '',
    partition  text NOT NULL DEFAULT '',
    size_gb    integer CHECK (size_gb > 0),
    kind       text NOT NULL DEFAULT 'local'
        CHECK (kind IN ('local', 'san', 'ceph', 'nas', 'nvme', 'other')),
    note       text NOT NULL DEFAULT '',
    sort_order integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS server_disks_server_idx ON server_disks (server_id, sort_order);

ALTER TABLE ip_addresses ADD COLUMN IF NOT EXISTS mac text NOT NULL DEFAULT '';

CREATE OR REPLACE VIEW ip_rows AS
SELECT i.id, i.network_id, n.name AS network, host(i.address) AS address, i.address AS sort_key,
       CASE WHEN i.server_id IS NOT NULL THEN 'server'
            WHEN i.asset_id IS NOT NULL THEN 'asset'
            WHEN i.contact_id IS NOT NULL THEN 'contact'
            ELSE 'reserved' END AS used_by,
       i.server_id, s.name AS server, s.project_id, p.code AS project, i.asset_id,
       a.tag AS asset, i.is_primary, i.note,
       (SELECT x.cidr::text FROM prefixes x WHERE x.network_id = i.network_id
           AND i.address <<= x.cidr ORDER BY masklen(x.cidr) DESC LIMIT 1) AS prefix,
       i.contact_id, c.name AS contact, c.employee_code AS contact_code, c.department AS contact_department,
       i.mac
FROM ip_addresses i
JOIN networks n ON n.id = i.network_id
LEFT JOIN servers s ON s.id = i.server_id
LEFT JOIN projects p ON p.id = s.project_id
LEFT JOIN assets a ON a.id = i.asset_id
LEFT JOIN contacts c ON c.id = i.contact_id;
