-- Behind a proxy such as Cloudflare the live certificate is the one of the proxy, and the provider
-- renews it. The certificate that someone has to renew is on the server behind it.
ALTER TABLE tls_monitors
 ADD origin text, -- encrypted "host" or "host:port"; NULL: the IP address the record points to
 ADD origin_cert jsonb, ADD origin_until date,
 ADD origin_read_at timestamptz, -- when the origin certificate was last read
 ADD origin_checked_at timestamptz, -- last attempt, whatever came of it
 ADD origin_reason smallint; -- result of that attempt, same values as tls_heartbeats.reason

-- For a domain behind a proxy only the origin or an uploaded file counts, never the proxy.
CREATE OR REPLACE VIEW domain_rows AS
SELECT d.id, d.kind, d.name, d.project_id, p.code AS project, p.name AS project_name,
       d.server_id, s.name AS server, d.target, d.provider, d.expires_on, d.auto_renew,
       d.cost, d.currency, d.note, d.version, d.created_at, d.updated_at,
       (SELECT count(*)::int FROM domain_files f WHERE f.domain_id = d.id) AS file_count,
       d.record_type, d.proxied, d.zero_trust, d.port, d.path, m.enabled AS monitoring, m.paused, m.healthy, m.live_until,
       f.file_until, c.cert_source,
       CASE WHEN c.cert_source='file' THEN f.file_until
            WHEN c.cert_source IN ('origin','origin_stale') THEN m.origin_until
            WHEN c.cert_source IS NOT NULL THEN m.live_until END AS cert_until,
       d.protocol
FROM domains d
LEFT JOIN tls_monitors m ON m.id=d.id
LEFT JOIN projects p ON p.id = d.project_id
LEFT JOIN servers s ON s.id = d.server_id
CROSS JOIN LATERAL (SELECT max(cert_until) AS file_until FROM domain_files WHERE domain_id=d.id) f
CROSS JOIN LATERAL (SELECT CASE
    WHEN d.kind='domain' AND (d.proxied OR d.zero_trust) THEN CASE
      WHEN m.origin_until IS NOT NULL AND m.enabled AND NOT m.paused
       AND m.origin_read_at > now()-greatest(interval '2 days', m.interval_seconds*interval '3 seconds') THEN 'origin'
      WHEN f.file_until IS NOT NULL THEN 'file'
      WHEN m.origin_until IS NOT NULL AND m.enabled AND NOT m.paused THEN 'origin_stale'
    END
    WHEN m.live_until IS NOT NULL AND m.enabled AND NOT m.paused
     AND m.read_at > now()-greatest(interval '2 days', m.interval_seconds*interval '3 seconds') THEN 'live'
    WHEN f.file_until IS NOT NULL THEN 'file'
    WHEN m.live_until IS NOT NULL AND ((m.enabled AND NOT m.paused)
     OR (d.kind='ssl' AND d.manual_expiry IS NULL)) THEN 'stale'
  END AS cert_source) c
WHERE p.id IS NULL OR p.deleted_at IS NULL;
