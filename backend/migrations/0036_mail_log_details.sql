ALTER TABLE mail_logs
    ADD COLUMN subject text NOT NULL DEFAULT '',
    ADD COLUMN sender_email text NOT NULL DEFAULT '',
    ADD COLUMN actor_name text NOT NULL DEFAULT '',
    ADD COLUMN batch_id uuid;

CREATE INDEX mail_logs_batch_id ON mail_logs (batch_id) WHERE batch_id IS NOT NULL;
