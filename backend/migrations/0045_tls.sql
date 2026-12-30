ALTER TABLE domain_files ADD certificate jsonb, ADD parsed boolean NOT NULL DEFAULT false,
 ADD cert_until date;
CREATE INDEX domain_files_pending ON domain_files(id) WHERE NOT parsed;
ALTER TABLE domains ADD manual_expiry date;
UPDATE domains SET manual_expiry=expires_on;

CREATE TABLE tls_monitors (
 id uuid PRIMARY KEY REFERENCES domains ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 paused boolean NOT NULL DEFAULT false,
 interval_seconds integer NOT NULL DEFAULT 300 CHECK(interval_seconds BETWEEN 60 AND 86400),
 threshold integer NOT NULL DEFAULT 3 CHECK(threshold BETWEEN 1 AND 10),
 port integer CHECK(port BETWEEN 1 AND 65535),
 allow_untrusted boolean NOT NULL DEFAULT false,
 next_check timestamptz, requested timestamptz, lease uuid, lease_until timestamptz,
 failures integer NOT NULL DEFAULT 0, healthy boolean,
 live jsonb, live_until date,
 read_at timestamptz, -- when the live certificate was last read
 failing_since timestamptz -- first failed check of the current outage
);
CREATE INDEX tls_due ON tls_monitors(next_check) WHERE enabled AND NOT paused;
CREATE TABLE tls_heartbeats (
 domain_id uuid REFERENCES domains ON DELETE CASCADE,
 checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 ok boolean NOT NULL, latency integer NOT NULL, reason smallint NOT NULL,
 PRIMARY KEY(domain_id,checked_at)
);
CREATE INDEX tls_retention ON tls_heartbeats(checked_at);
-- One message about one or more events. Mail and webhook deliveries deduplicate on its id.
CREATE TABLE tls_notices (
 id uuid PRIMARY KEY,
 kind smallint NOT NULL CHECK(kind BETWEEN 1 AND 3), -- same values as tls_events.event
 down_id uuid REFERENCES tls_notices ON DELETE SET NULL, -- the outage a recovery answers
 occurred_at timestamptz NOT NULL
);
CREATE TABLE tls_events (
 id uuid PRIMARY KEY, domain_id uuid NOT NULL REFERENCES domains ON DELETE CASCADE,
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 event smallint NOT NULL CHECK(event BETWEEN 1 AND 3), -- 1 down, 2 recovered, 3 leaf changed
 reason smallint, since timestamptz, -- why and when the outage started
 down_id uuid REFERENCES tls_events ON DELETE SET NULL,
 notice_id uuid REFERENCES tls_notices ON DELETE SET NULL
);
CREATE INDEX tls_events_domain ON tls_events(domain_id,occurred_at DESC);
CREATE INDEX tls_events_pending ON tls_events(occurred_at) WHERE notice_id IS NULL;
CREATE INDEX tls_events_notice ON tls_events(notice_id);
CREATE INDEX tls_events_down ON tls_events(down_id);

ALTER TABLE mail_events ADD notice_id uuid UNIQUE REFERENCES tls_notices ON DELETE CASCADE;
ALTER TABLE webhook_deliveries ALTER deadline DROP NOT NULL,
 ADD notice_id uuid UNIQUE REFERENCES tls_notices ON DELETE CASCADE,
 ADD CHECK (num_nonnulls(deadline,notice_id)=1);

-- The certificate date that counts. A live certificate outranks a file only while it is still being
-- read. An old reading is the last resort, so an unreachable host does not lose its date.
CREATE OR REPLACE VIEW domain_rows AS
SELECT d.id, d.kind, d.name, d.project_id, p.code AS project, p.name AS project_name,
       d.server_id, s.name AS server, d.target, d.provider, d.expires_on, d.auto_renew,
       d.cost, d.currency, d.note, d.version, d.created_at, d.updated_at,
       (SELECT count(*)::int FROM domain_files f WHERE f.domain_id = d.id) AS file_count,
       d.record_type, d.proxied, d.zero_trust, d.port, d.path, m.enabled AS monitoring, m.paused, m.healthy, m.live_until,
       f.file_until, c.cert_source,
       CASE WHEN c.cert_source='file' THEN f.file_until WHEN c.cert_source IS NOT NULL THEN m.live_until END AS cert_until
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

-- For kind=domain expires_on is the registration date, so its TLS certificate needs its own deadline.
CREATE OR REPLACE VIEW alert_deadlines AS
WITH dates AS (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today),
deadlines AS (
    SELECT 'domain' AS category, d.id AS resource, d.expires_on AS deadline,
           (SELECT warn_days FROM alert_settings WHERE id=1) AS days,
           d.kind AS record_type, d.name, d.project_id, NULL::integer AS seq
    FROM domains d LEFT JOIN projects p ON p.id=d.project_id
    WHERE d.kind IN ('ssl','domain') AND p.deleted_at IS NULL
    UNION ALL
    SELECT 'warranty', id, warranty_until, (SELECT warn_days FROM alert_settings WHERE id=1),
           'asset', tag, NULL, NULL
    FROM assets WHERE status<>'retired'
    UNION ALL
    SELECT 'sla', v.id, CASE WHEN v.status='accepted_risk' THEN v.accepted_until ELSE v.due_date END,
           (SELECT warn_days FROM vulnerability_sla_settings WHERE id=1),
           'vulnerability', p.code, v.project_id, v.seq
    FROM vulnerabilities v JOIN projects p ON p.id=v.project_id
    WHERE v.status IN ('open','in_progress','reopened','accepted_risk') AND p.deleted_at IS NULL
    UNION ALL
    SELECT 'cert', id, cert_until, (SELECT warn_days FROM alert_settings WHERE id=1),
           'domain', name, project_id, NULL
    FROM domain_rows WHERE kind='domain'
)
SELECT category || CASE WHEN deadline<=today THEN '_due' ELSE '_soon' END AS kind,
       resource, deadline, record_type, name, project_id, seq
FROM deadlines CROSS JOIN dates WHERE deadline BETWEEN today-1 AND today+days;

CREATE OR REPLACE VIEW issue_rows AS
SELECT 'not_reviewed' AS issue, 'server' AS entity, id, name, project_id, project, owner,
       to_char(reviewed_at, 'YYYY-MM-DD') AS detail
FROM server_rows WHERE status <> 'retired' AND review_due < now()
UNION ALL
SELECT 'no_ports', 'server', id, name, project_id, project, owner, ''
FROM server_rows WHERE status = 'active' AND ports = ''
UNION ALL
SELECT 'retired_with_ip', 'server', id, name, project_id, project, owner, ips
FROM server_rows WHERE status = 'retired' AND ips <> ''
UNION ALL
SELECT 'inactive_contact', 'server', s.id, s.name, s.project_id, s.project, s.owner,
       concat_ws(', ', CASE WHEN NOT o.active THEN o.name END, CASE WHEN NOT b.active THEN b.name END)
FROM server_rows s JOIN contacts o ON o.id = s.owner_id JOIN contacts b ON b.id = s.bo_id
WHERE s.status <> 'retired' AND NOT (o.active AND b.active)
UNION ALL
SELECT 'inactive_contact', 'asset', a.id, a.tag, NULL, NULL, a.holder, ''
FROM asset_rows a JOIN contacts h ON h.id = a.holder_id WHERE NOT h.active
UNION ALL
SELECT 'warranty_ending', 'asset', id, tag, NULL, NULL, holder, to_char(warranty_until, 'YYYY-MM-DD')
FROM asset_rows
WHERE status <> 'retired' AND warranty_until BETWEEN current_date AND current_date + 30
UNION ALL
SELECT 'domain_expiring', 'domain', d.id, d.name, d.project_id, d.project, d.provider,
       to_char(d.expires_on, 'YYYY-MM-DD')
FROM domain_rows d
WHERE d.expires_on IS NOT NULL AND d.expires_on <= current_date + 30
UNION ALL
SELECT 'cert_expiring', 'domain', d.id, d.name, d.project_id, d.project, d.provider,
       to_char(d.cert_until, 'YYYY-MM-DD')
FROM domain_rows d
WHERE d.kind = 'domain' AND d.cert_until <= current_date + 30
UNION ALL
SELECT 'vuln_overdue', 'vulnerability', id, title, project_id, project,
       coalesce(assignee_user_name, assignee_contact_name), to_char(due_date, 'YYYY-MM-DD')
FROM vulnerability_rows
WHERE status IN ('open', 'in_progress', 'reopened') AND due_date IS NOT NULL AND due_date < current_date
UNION ALL
SELECT 'vuln_due_soon', 'vulnerability', id, title, project_id, project,
       coalesce(assignee_user_name, assignee_contact_name), to_char(due_date, 'YYYY-MM-DD')
FROM vulnerability_rows
WHERE status IN ('open', 'in_progress', 'reopened') AND due_date IS NOT NULL
  AND due_date BETWEEN current_date AND current_date + (SELECT warn_days FROM vulnerability_sla_settings WHERE id = 1)
UNION ALL
SELECT 'vuln_pending_retest', 'vulnerability', id, title, project_id, project,
       coalesce(assignee_user_name, assignee_contact_name), to_char(coalesce(fixed_at, updated_at), 'YYYY-MM-DD')
FROM vulnerability_rows WHERE status = 'fixed'
UNION ALL
SELECT 'vuln_risk_expiring', 'vulnerability', id, title, project_id, project,
       coalesce(assignee_user_name, assignee_contact_name), to_char(accepted_until, 'YYYY-MM-DD')
FROM vulnerability_rows
WHERE status = 'accepted_risk' AND accepted_until IS NOT NULL
  AND accepted_until <= current_date + (SELECT warn_days FROM vulnerability_sla_settings WHERE id = 1);
