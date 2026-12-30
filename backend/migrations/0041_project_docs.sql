-- Operational documentation & runbooks per project (Markdown + encrypted file attachments + full revision history)
-- and WikiHub system & per-project integration settings.

CREATE TABLE IF NOT EXISTS project_docs (
    id          uuid PRIMARY KEY,
    project_id  uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    title       text NOT NULL CHECK (title <> ''),
    category    text NOT NULL DEFAULT 'runbook',
    tags        jsonb NOT NULL DEFAULT '[]'::jsonb,
    kind        text NOT NULL DEFAULT 'markdown' CHECK (kind IN ('markdown', 'file')),
    content     text NOT NULL DEFAULT '',
    status      text NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'deprecated')),
    pinned      boolean NOT NULL DEFAULT false,
    restricted  boolean NOT NULL DEFAULT false,
    version     integer NOT NULL DEFAULT 1,
    created_by  text NOT NULL DEFAULT '',
    updated_by  text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_docs_project_idx ON project_docs (project_id, pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS project_doc_revisions (
    id          uuid PRIMARY KEY,
    doc_id      uuid NOT NULL REFERENCES project_docs (id) ON DELETE CASCADE,
    version     integer NOT NULL,
    title       text NOT NULL,
    category    text NOT NULL DEFAULT 'runbook',
    tags        jsonb NOT NULL DEFAULT '[]'::jsonb,
    content     text NOT NULL DEFAULT '',
    status      text NOT NULL DEFAULT 'published',
    restricted  boolean NOT NULL DEFAULT false,
    summary     text NOT NULL DEFAULT '',
    edited_by   text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (doc_id, version)
);
CREATE INDEX IF NOT EXISTS project_doc_revisions_doc_idx ON project_doc_revisions (doc_id, version DESC);

CREATE TABLE IF NOT EXISTS project_doc_files (
    id          uuid PRIMARY KEY,
    doc_id      uuid NOT NULL REFERENCES project_docs (id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (name <> ''),
    mime        text NOT NULL,
    size        integer NOT NULL CHECK (size >= 0),
    data        bytea NOT NULL,
    uploaded_by text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_doc_files_doc_idx ON project_doc_files (doc_id, created_at DESC);

-- Global WikiHub integration settings (singleton row id = 1, configured by Super Admin).
CREATE TABLE IF NOT EXISTS wikihub_settings (
    id          integer PRIMARY KEY CHECK (id = 1),
    enabled     boolean NOT NULL DEFAULT false,
    public_url  text NOT NULL DEFAULT '',
    api_url     text NOT NULL DEFAULT '',
    api_token   text NOT NULL DEFAULT '',
    can_write   boolean NOT NULL DEFAULT false,
    site_name   text NOT NULL DEFAULT '',
    updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO wikihub_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Per-project binding to a WikiHub Space / root page subtree and optional pinned pages.
CREATE TABLE IF NOT EXISTS project_wikihub_links (
    project_id      uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
    space_key       text NOT NULL DEFAULT '',
    space_name      text NOT NULL DEFAULT '',
    root_page_id    text NOT NULL DEFAULT '',
    root_page_title text NOT NULL DEFAULT '',
    pinned_pages    jsonb NOT NULL DEFAULT '[]'::jsonb,
    updated_by      text NOT NULL DEFAULT '',
    updated_at      timestamptz NOT NULL DEFAULT now()
);
