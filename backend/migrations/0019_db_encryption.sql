-- The application fills the nullable indexes under its encryption lock. Empty
-- VMIDs and serial numbers use NULL to preserve partial uniqueness.
CREATE TABLE crypto_meta (
    id smallint PRIMARY KEY CHECK (id = 1),
    sentinel text NOT NULL,
    version int NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE attachments ADD COLUMN size int;
DROP INDEX projects_category_idx;
DROP INDEX project_server_groups_project_idx;
CREATE INDEX project_server_groups_project_idx ON project_server_groups (project_id, sort_order);
DROP INDEX login_attempts_account_idx;
DROP INDEX login_attempts_ip_idx;
ALTER TABLE servers ADD COLUMN vmid_bidx bytea;
DROP INDEX servers_vmid_key;
CREATE UNIQUE INDEX servers_vmid_key ON servers (source_id, vmid_bidx) WHERE vmid_bidx IS NOT NULL;
ALTER TABLE project_server_groups ADD COLUMN name_bidx bytea;
ALTER TABLE project_server_groups DROP CONSTRAINT project_server_groups_project_id_name_key;
CREATE UNIQUE INDEX project_server_groups_name_key ON project_server_groups (project_id, name_bidx);
ALTER TABLE projects ADD COLUMN code_bidx bytea;
DROP INDEX projects_code_key;
CREATE UNIQUE INDEX projects_code_key ON projects (code_bidx);
ALTER TABLE project_services ADD COLUMN name_bidx bytea;
DROP INDEX project_services_name_idx;
CREATE UNIQUE INDEX project_services_name_idx ON project_services (project_id, kind, name_bidx);
ALTER TABLE maps ADD COLUMN name_bidx bytea;
DROP INDEX maps_name_key;
CREATE UNIQUE INDEX maps_name_key ON maps (project_id, name_bidx) WHERE NOT archived;
ALTER TABLE contacts ADD COLUMN name_email_bidx bytea;
DROP INDEX contacts_name_email_key;
CREATE UNIQUE INDEX contacts_name_email_key ON contacts (name_email_bidx);
ALTER TABLE contacts ADD COLUMN name_bidx bytea;
ALTER TABLE contacts ADD COLUMN email_bidx bytea;
ALTER TABLE assets ADD COLUMN tag_bidx bytea;
DROP INDEX assets_tag_key;
CREATE UNIQUE INDEX assets_tag_key ON assets (tag_bidx);
ALTER TABLE assets ADD COLUMN serial_bidx bytea;
DROP INDEX assets_serial_key;
CREATE UNIQUE INDEX assets_serial_key ON assets (serial_bidx) WHERE serial_bidx IS NOT NULL;
ALTER TABLE networks ADD COLUMN name_bidx bytea;
DROP INDEX networks_name_key;
CREATE UNIQUE INDEX networks_name_key ON networks (name_bidx);
ALTER TABLE internet_links ADD COLUMN name_bidx bytea;
DROP INDEX internet_links_name_key;
CREATE UNIQUE INDEX internet_links_name_key ON internet_links (name_bidx);
ALTER TABLE report_templates ADD COLUMN name_bidx bytea;
DROP INDEX report_templates_name_key;
CREATE UNIQUE INDEX report_templates_name_key ON report_templates (name_bidx);
ALTER TABLE catalog ADD COLUMN name_bidx bytea;
DROP INDEX catalog_name_key;
CREATE UNIQUE INDEX catalog_name_key ON catalog (kind, name_bidx);
ALTER TABLE permission_groups ADD COLUMN name_bidx bytea;
DROP INDEX permission_groups_name_key;
CREATE UNIQUE INDEX permission_groups_name_key ON permission_groups (name_bidx);
ALTER TABLE login_attempts ADD COLUMN account_bidx bytea;
ALTER TABLE login_attempts ADD COLUMN ip_bidx bytea;
CREATE INDEX contacts_name_idx ON contacts (name_bidx);
CREATE INDEX contacts_email_idx ON contacts (email_bidx);
CREATE INDEX login_attempts_account_idx ON login_attempts (account_bidx, ip_bidx, at);
CREATE INDEX login_attempts_ip_idx ON login_attempts (ip_bidx, at);
