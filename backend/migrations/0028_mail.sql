-- The SMTP connection details and the password are encrypted independently.
CREATE TABLE mailboxes (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL UNIQUE REFERENCES users ON DELETE CASCADE,
    config jsonb NOT NULL,
    password text,
    enabled boolean NOT NULL,
    is_default boolean NOT NULL CHECK (NOT is_default OR enabled)
);
CREATE UNIQUE INDEX mail_default ON mailboxes(is_default) WHERE is_default;

CREATE TABLE mail_logs (
    id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    mailbox_id uuid REFERENCES mailboxes ON DELETE SET NULL,
    recipient text NOT NULL,
    kind text NOT NULL,
    error text
);
CREATE INDEX mail_log_date ON mail_logs(created_at DESC);

CREATE TABLE account_requests (
    id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(),
    details jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    handled_by uuid REFERENCES users ON DELETE SET NULL,
    handled_at timestamptz
);
CREATE INDEX request_status_date ON account_requests(status,created_at DESC);

CREATE TABLE email_challenges (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    token_hash bytea NOT NULL REFERENCES sessions ON DELETE CASCADE,
    sent_at timestamptz NOT NULL DEFAULT now(),
    code_hash bytea NOT NULL,
    attempts smallint NOT NULL DEFAULT 0
);

-- Only references go into the outbox. Resolve names and authorization at delivery.
CREATE TABLE mail_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind text NOT NULL,
    resource uuid NOT NULL,
    person uuid,
    deadline date,
    next_try timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0,
    finished boolean NOT NULL DEFAULT false
);
CREATE INDEX mail_pending ON mail_events(next_try,id) WHERE NOT finished;
CREATE UNIQUE INDEX mail_deadline ON mail_events(kind,resource,deadline) WHERE deadline IS NOT NULL;
CREATE TABLE mail_delivered (
    event_id bigint REFERENCES mail_events ON DELETE CASCADE,
    user_id uuid REFERENCES users ON DELETE CASCADE,
    PRIMARY KEY(event_id,user_id)
);

CREATE FUNCTION enqueue_mail_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM mailboxes b JOIN users u ON u.id=b.user_id
                   WHERE b.is_default AND u.active AND u.role <> 'user') THEN
        RETURN NULL;
    END IF;
    IF TG_TABLE_NAME='project_members' THEN
        IF TG_OP='DELETE' THEN
            INSERT INTO mail_events(kind,resource,person) VALUES ('project_removed',OLD.project_id,OLD.user_id);
        ELSIF TG_OP='INSERT' OR NEW.role IS DISTINCT FROM OLD.role THEN
            INSERT INTO mail_events(kind,resource,person) VALUES ('project_role',NEW.project_id,NEW.user_id);
        END IF;
    ELSIF TG_TABLE_NAME='asset_assignments' THEN
        IF TG_OP='INSERT' OR NEW.returned_at IS DISTINCT FROM OLD.returned_at THEN
            INSERT INTO mail_events(kind,resource,person)
            VALUES (CASE WHEN NEW.returned_at IS NULL THEN 'handover' ELSE 'returned' END,NEW.asset_id,NEW.contact_id);
        END IF;
    ELSIF TG_TABLE_NAME='vulnerabilities' THEN
        IF TG_OP='INSERT' OR NEW.version <> OLD.version THEN
            INSERT INTO mail_events(kind,resource) VALUES ('vulnerability',NEW.id);
        END IF;
    ELSIF TG_TABLE_NAME='vulnerability_activities' THEN
        INSERT INTO mail_events(kind,resource) VALUES ('comment',NEW.vulnerability_id);
    ELSE
        INSERT INTO mail_events(kind,resource) VALUES ('request',NEW.id);
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER mail_members AFTER INSERT OR UPDATE OF role OR DELETE ON project_members
    FOR EACH ROW EXECUTE FUNCTION enqueue_mail_event();
CREATE TRIGGER mail_devices AFTER INSERT OR UPDATE OF returned_at ON asset_assignments
    FOR EACH ROW EXECUTE FUNCTION enqueue_mail_event();
CREATE TRIGGER mail_vuln AFTER INSERT OR UPDATE OF version ON vulnerabilities
    FOR EACH ROW EXECUTE FUNCTION enqueue_mail_event();
CREATE TRIGGER mail_comment AFTER INSERT ON vulnerability_activities
    FOR EACH ROW WHEN (NEW.kind='comment') EXECUTE FUNCTION enqueue_mail_event();
CREATE TRIGGER mail_inbox AFTER INSERT ON account_requests
    FOR EACH ROW EXECUTE FUNCTION enqueue_mail_event();
