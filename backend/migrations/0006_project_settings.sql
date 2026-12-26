-- Project settings: summary, icon/logo customization, and quick documentation/tool links.

ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS summary text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS icon_name text,
    ADD COLUMN IF NOT EXISTS icon_color text,
    ADD COLUMN IF NOT EXISTS icon_data text,
    ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]'::jsonb;
