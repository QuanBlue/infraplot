ALTER TABLE projects
    ADD COLUMN project_dev_id uuid REFERENCES contacts(id) ON DELETE SET NULL;
