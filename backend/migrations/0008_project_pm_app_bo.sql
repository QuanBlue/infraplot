-- Add PM and Application BO contacts to projects (existing bo_id represents Infra BO).

ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS pm_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS app_bo_id uuid REFERENCES contacts(id) ON DELETE SET NULL;
