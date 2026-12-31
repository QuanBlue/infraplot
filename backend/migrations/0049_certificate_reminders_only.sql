-- Email and webhook reminders cover certificates only. Outages come from tls_notices.
-- Domain registration, device warranty and vulnerability SLA dates stay stored, without reminders.
-- For kind=ssl, expires_on is the certificate date.
CREATE OR REPLACE VIEW alert_deadlines AS
WITH dates AS (SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today),
deadlines AS (
    SELECT 'domain' AS category, d.id AS resource, d.expires_on AS deadline,
           (SELECT warn_days FROM alert_settings WHERE id=1) AS days,
           d.kind AS record_type, d.name, d.project_id, NULL::integer AS seq
    FROM domains d LEFT JOIN projects p ON p.id=d.project_id
    WHERE d.kind='ssl' AND p.deleted_at IS NULL
    UNION ALL
    SELECT 'cert', id, cert_until, (SELECT warn_days FROM alert_settings WHERE id=1),
           'domain', name, project_id, NULL
    FROM domain_rows WHERE kind='domain'
)
SELECT category || CASE WHEN deadline<=today THEN '_due' ELSE '_soon' END AS kind,
       resource, deadline, record_type, name, project_id, seq
FROM deadlines CROSS JOIN dates WHERE deadline BETWEEN today-1 AND today+days;

-- Emails already queued for the dropped reminders. Queued webhooks check the view before sending.
UPDATE mail_events e SET finished=true
WHERE NOT finished AND deadline IS NOT NULL
  AND (kind IN ('warranty_soon','warranty_due','sla_soon','sla_due')
       OR (kind IN ('domain_soon','domain_due')
           AND EXISTS (SELECT FROM domains d WHERE d.id=e.resource AND d.kind='domain')));
