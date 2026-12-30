CREATE TABLE rule_exceptions (
    id uuid PRIMARY KEY,
    project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
    sg_id uuid REFERENCES project_security_groups(id) ON DELETE CASCADE,
    firewall_id uuid REFERENCES firewall_rules(id) ON DELETE CASCADE,
    CHECK (num_nonnulls(sg_id, firewall_id) = 1),
    identity_key text NOT NULL,
    identity_key_bidx bytea NOT NULL UNIQUE,
    reason text NOT NULL,
    accepted_by text NOT NULL,
    accepted_at timestamptz NOT NULL DEFAULT now(),
    expires date
);
