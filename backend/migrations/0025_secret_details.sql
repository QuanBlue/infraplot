DO $$
DECLARE
    check_name text;
BEGIN
    FOR check_name IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'secrets'::regclass AND c.contype = 'c' AND a.attname = 'kind'
    LOOP
        EXECUTE format('ALTER TABLE secrets DROP CONSTRAINT %I', check_name);
    END LOOP;
END $$;

ALTER TABLE secrets
    ADD CHECK (kind IN ('password', 'ssh_key', 'db_account', 'api_key', 'certificate', 'other')),
    ADD COLUMN db_engine text NOT NULL DEFAULT '',
    ADD COLUMN database_name text NOT NULL DEFAULT '',
    ADD COLUMN host text NOT NULL DEFAULT '',
    ADD COLUMN port text NOT NULL DEFAULT '',
    ADD COLUMN file_name text NOT NULL DEFAULT '',
    ADD COLUMN note text NOT NULL DEFAULT '',
    ADD COLUMN passphrase text NOT NULL DEFAULT '';
