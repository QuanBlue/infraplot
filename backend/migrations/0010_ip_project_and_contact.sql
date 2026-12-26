ALTER TABLE prefixes
    ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS prefixes_project_idx ON prefixes (project_id);

ALTER TABLE ip_addresses
    ADD COLUMN IF NOT EXISTS contact_id uuid REFERENCES contacts (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ip_addresses_contact_idx ON ip_addresses (contact_id);

ALTER TABLE ip_addresses DROP CONSTRAINT IF EXISTS ip_addresses_check;
ALTER TABLE ip_addresses
    ADD CONSTRAINT ip_addresses_owner_check CHECK (num_nonnulls(server_id, asset_id, contact_id) <= 1);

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
       i.contact_id, c.name AS contact, c.employee_code AS contact_code, c.department AS contact_department
FROM ip_addresses i
JOIN networks n ON n.id = i.network_id
LEFT JOIN servers s ON s.id = i.server_id
LEFT JOIN projects p ON p.id = s.project_id
LEFT JOIN assets a ON a.id = i.asset_id
LEFT JOIN contacts c ON c.id = i.contact_id;
