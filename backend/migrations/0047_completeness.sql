CREATE TABLE completeness_marks (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
    server_id uuid REFERENCES servers ON DELETE CASCADE,
    domain_id uuid REFERENCES domains ON DELETE CASCADE,
    field text NOT NULL,
    reason text NOT NULL,
    CHECK (num_nonnulls(server_id, domain_id) <= 1),
    UNIQUE NULLS NOT DISTINCT (project_id, field, server_id, domain_id)
);

-- A record moved to another project must not carry an exception back later.
CREATE FUNCTION clear_completeness_marks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM completeness_marks WHERE project_id = OLD.project_id
      AND (server_id = OLD.id OR domain_id = OLD.id);
    RETURN NEW;
END $$;
CREATE TRIGGER server_marks AFTER UPDATE OF project_id ON servers
    FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id)
    EXECUTE FUNCTION clear_completeness_marks();
CREATE TRIGGER domain_marks AFTER UPDATE OF project_id ON domains
    FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id)
    EXECUTE FUNCTION clear_completeness_marks();
