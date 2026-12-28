CREATE TABLE vulnerability_sla_settings (
    id            integer PRIMARY KEY CHECK (id = 1),
    critical_days integer NOT NULL DEFAULT 7 CHECK (critical_days BETWEEN 1 AND 365),
    high_days     integer NOT NULL DEFAULT 14 CHECK (high_days BETWEEN 1 AND 365),
    medium_days   integer NOT NULL DEFAULT 30 CHECK (medium_days BETWEEN 1 AND 365),
    low_days      integer NOT NULL DEFAULT 90 CHECK (low_days BETWEEN 1 AND 365),
    info_days     integer NOT NULL DEFAULT 180 CHECK (info_days BETWEEN 1 AND 365),
    warn_days     integer NOT NULL DEFAULT 3 CHECK (warn_days BETWEEN 1 AND 60),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO vulnerability_sla_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE vulnerabilities (
    id                  uuid PRIMARY KEY,
    project_id          uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    seq                 integer NOT NULL CHECK (seq > 0),
    title               text NOT NULL CHECK (title <> ''),
    severity            text NOT NULL DEFAULT 'medium'
                         CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
    status              text NOT NULL DEFAULT 'open'
                         CHECK (status IN ('open', 'in_progress', 'fixed', 'verified',
                                           'accepted_risk', 'false_positive', 'reopened')),
    cvss_score          real CHECK (cvss_score BETWEEN 0 AND 10),
    cvss_vector         text NOT NULL DEFAULT '',
    cve                 text NOT NULL DEFAULT '',
    cwe                 text NOT NULL DEFAULT '',
    owasp               text NOT NULL DEFAULT '',
    rule_id             text NOT NULL DEFAULT '',
    source              text NOT NULL DEFAULT 'manual'
                         CHECK (source IN ('manual', 'excel', 'csv', 'sarif', 'nuclei',
                                           'nessus', 'burp', 'openvas')),
    assessment          text NOT NULL DEFAULT '',
    affected_target     text NOT NULL DEFAULT '',
    description         text NOT NULL DEFAULT '',
    poc                 text NOT NULL DEFAULT '',
    impact              text NOT NULL DEFAULT '',
    remediation         text NOT NULL DEFAULT '',
    assignee_user_id    uuid REFERENCES users (id) ON DELETE SET NULL,
    assignee_contact_id uuid REFERENCES contacts (id) ON DELETE SET NULL,
    reporter_user_id    uuid REFERENCES users (id) ON DELETE SET NULL,
    due_date            date,
    accepted_until      date,
    fingerprint_bidx    bytea,
    fixed_at            timestamptz,
    verified_at         timestamptz,
    verified_by         uuid REFERENCES users (id) ON DELETE SET NULL,
    version             integer NOT NULL DEFAULT 1,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, seq),
    CHECK (num_nonnulls(assignee_user_id, assignee_contact_id) <= 1)
);
CREATE INDEX vulnerabilities_status_idx ON vulnerabilities (project_id, status);
CREATE INDEX vulnerabilities_severity_idx ON vulnerabilities (project_id, severity);
CREATE INDEX vulnerabilities_user_idx ON vulnerabilities (assignee_user_id);
CREATE INDEX vulnerabilities_contact_idx ON vulnerabilities (assignee_contact_id);
CREATE INDEX vulnerabilities_due_idx ON vulnerabilities (due_date);
CREATE INDEX vulnerabilities_fingerprint_idx ON vulnerabilities (project_id, fingerprint_bidx);

CREATE TABLE vulnerability_assets (
    id               uuid PRIMARY KEY,
    vulnerability_id uuid NOT NULL REFERENCES vulnerabilities (id) ON DELETE CASCADE,
    server_id        uuid REFERENCES servers (id) ON DELETE CASCADE,
    domain_id        uuid REFERENCES domains (id) ON DELETE CASCADE,
    cloud_service_id uuid REFERENCES project_services (id) ON DELETE CASCADE,
    ip_address_id    uuid REFERENCES ip_addresses (id) ON DELETE CASCADE,
    CHECK (num_nonnulls(server_id, domain_id, cloud_service_id, ip_address_id) = 1)
);
CREATE UNIQUE INDEX vulnerability_assets_server_idx ON vulnerability_assets
    (vulnerability_id, server_id) WHERE server_id IS NOT NULL;
CREATE UNIQUE INDEX vulnerability_assets_domain_idx ON vulnerability_assets
    (vulnerability_id, domain_id) WHERE domain_id IS NOT NULL;
CREATE UNIQUE INDEX vulnerability_assets_cloud_idx ON vulnerability_assets
    (vulnerability_id, cloud_service_id) WHERE cloud_service_id IS NOT NULL;
CREATE UNIQUE INDEX vulnerability_assets_ip_idx ON vulnerability_assets
    (vulnerability_id, ip_address_id) WHERE ip_address_id IS NOT NULL;
CREATE INDEX vulnerability_assets_parent_idx ON vulnerability_assets (vulnerability_id);

CREATE TABLE vulnerability_watchers (
    id               uuid PRIMARY KEY,
    vulnerability_id uuid NOT NULL REFERENCES vulnerabilities (id) ON DELETE CASCADE,
    user_id          uuid REFERENCES users (id) ON DELETE CASCADE,
    contact_id       uuid REFERENCES contacts (id) ON DELETE CASCADE,
    CHECK (num_nonnulls(user_id, contact_id) = 1)
);
CREATE UNIQUE INDEX vulnerability_watchers_user_idx ON vulnerability_watchers
    (vulnerability_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX vulnerability_watchers_contact_idx ON vulnerability_watchers
    (vulnerability_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX vulnerability_watchers_parent_idx ON vulnerability_watchers (vulnerability_id);

CREATE TABLE vulnerability_activities (
    id               uuid PRIMARY KEY,
    vulnerability_id uuid NOT NULL REFERENCES vulnerabilities (id) ON DELETE CASCADE,
    kind             text NOT NULL CHECK (kind IN ('comment', 'status_change', 'assign_change',
                                      'due_date_change', 'update', 'reopen', 'import')),
    actor_id         uuid REFERENCES users (id) ON DELETE SET NULL,
    actor_name       text NOT NULL DEFAULT '',
    body             text NOT NULL DEFAULT '',
    meta             jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vulnerability_activities_parent_idx ON vulnerability_activities
    (vulnerability_id, created_at, id);

ALTER TABLE attachments
    ADD COLUMN IF NOT EXISTS vulnerability_id uuid REFERENCES vulnerabilities (id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'general'
        CHECK (category IN ('general', 'poc', 'fix_evidence', 'retest')),
    DROP CONSTRAINT attachments_check,
    ADD CONSTRAINT attachments_parent_check CHECK (num_nonnulls(server_id, asset_id, vulnerability_id) = 1);
CREATE INDEX attachments_vulnerability_idx ON attachments (vulnerability_id, created_at DESC)
    WHERE vulnerability_id IS NOT NULL;

CREATE VIEW vulnerability_rows AS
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
LEFT JOIN users verifier ON verifier.id = v.verified_by;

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
