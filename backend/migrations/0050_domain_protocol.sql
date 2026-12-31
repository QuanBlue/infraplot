ALTER TABLE domains ADD COLUMN protocol text NOT NULL DEFAULT 'https'
    CHECK (protocol IN ('http', 'https'));

UPDATE domains d SET protocol = 'http'
WHERE d.kind = 'domain' AND (d.port = 80 OR EXISTS (
    SELECT FROM tls_monitors m
    WHERE m.id = d.id AND m.check_type IN ('http', 'login') AND m.config->>'scheme' = 'http'
));

-- The startup data upgrade has the key for saved web checks. Queue only rows
-- that still need checking so subsequent startups preserve explicit choices.
CREATE TABLE domain_protocol_backfill (
    id uuid PRIMARY KEY REFERENCES tls_monitors(id) ON DELETE CASCADE
);
INSERT INTO domain_protocol_backfill (id)
SELECT m.id FROM tls_monitors m JOIN domains d ON d.id = m.id
WHERE d.kind = 'domain' AND d.protocol = 'https'
  AND m.check_type IN ('http', 'login') AND m.config ? '_enc';

-- Append the column to preserve the existing view and its dependents.
CREATE OR REPLACE VIEW domain_rows AS
SELECT d.id, d.kind, d.name, d.project_id, p.code AS project, p.name AS project_name,
       d.server_id, s.name AS server, d.target, d.provider, d.expires_on, d.auto_renew,
       d.cost, d.currency, d.note, d.version, d.created_at, d.updated_at,
       (SELECT count(*)::int FROM domain_files f WHERE f.domain_id = d.id) AS file_count,
       d.record_type, d.proxied, d.zero_trust, d.port, d.path, m.enabled AS monitoring, m.paused, m.healthy, m.live_until,
       f.file_until, c.cert_source,
       CASE WHEN c.cert_source='file' THEN f.file_until WHEN c.cert_source IS NOT NULL THEN m.live_until END AS cert_until,
       d.protocol
FROM domains d
LEFT JOIN tls_monitors m ON m.id=d.id
LEFT JOIN projects p ON p.id = d.project_id
LEFT JOIN servers s ON s.id = d.server_id
CROSS JOIN LATERAL (SELECT max(cert_until) AS file_until FROM domain_files WHERE domain_id=d.id) f
CROSS JOIN LATERAL (SELECT CASE
    WHEN m.live_until IS NOT NULL AND m.enabled AND NOT m.paused
     AND m.read_at > now()-greatest(interval '2 days', m.interval_seconds*interval '3 seconds') THEN 'live'
    WHEN f.file_until IS NOT NULL THEN 'file'
    WHEN m.live_until IS NOT NULL AND ((m.enabled AND NOT m.paused)
     OR (d.kind='ssl' AND d.manual_expiry IS NULL)) THEN 'stale'
  END AS cert_source) c
WHERE p.id IS NULL OR p.deleted_at IS NULL;
