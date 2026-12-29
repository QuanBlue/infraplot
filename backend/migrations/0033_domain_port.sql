ALTER TABLE domains
    ADD COLUMN port integer CHECK (port BETWEEN 1 AND 65535);

-- Keep the existing column positions for views that depend on domain_rows.
CREATE OR REPLACE VIEW domain_rows AS
SELECT d.id, d.kind, d.name, d.project_id, p.code AS project, p.name AS project_name,
       d.server_id, s.name AS server, d.target, d.provider, d.expires_on, d.auto_renew,
       d.cost, d.currency, d.note, d.version, d.created_at, d.updated_at,
       (SELECT count(*)::int FROM domain_files f WHERE f.domain_id = d.id) AS file_count,
       d.record_type, d.proxied, d.zero_trust, d.port
FROM domains d
LEFT JOIN projects p ON p.id = d.project_id
LEFT JOIN servers s ON s.id = d.server_id;
