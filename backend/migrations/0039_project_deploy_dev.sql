ALTER TABLE projects
    ADD COLUMN deploy_dev_id uuid REFERENCES contacts(id) ON DELETE SET NULL;
