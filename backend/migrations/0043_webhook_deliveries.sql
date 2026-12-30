-- Live deadline candidates shared by mail and webhooks. Names stay encrypted.
CREATE VIEW alert_deadlines AS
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
)
SELECT category || CASE WHEN deadline<=today THEN '_due' ELSE '_soon' END AS kind,
       resource, deadline, record_type, name, project_id, seq
FROM deadlines CROSS JOIN dates WHERE deadline BETWEEN today-1 AND today+days;

CREATE TABLE webhook_deliveries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind text NOT NULL,
    resource uuid NOT NULL,
    deadline date NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    next_try timestamptz NOT NULL DEFAULT now(),
    lease_until timestamptz,
    delivered_at timestamptz,
    finished boolean NOT NULL DEFAULT false,
    UNIQUE(kind, resource, deadline)
);
CREATE INDEX webhook_pending ON webhook_deliveries(next_try,id) WHERE NOT finished;
