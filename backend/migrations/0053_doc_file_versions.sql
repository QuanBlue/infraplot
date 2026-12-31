-- Files of a document can be edited in the app. The contents an edit replaces are kept here.
ALTER TABLE project_doc_files ADD COLUMN version integer NOT NULL DEFAULT 1;

CREATE TABLE project_doc_file_versions (
    id          uuid PRIMARY KEY,
    file_id     uuid NOT NULL REFERENCES project_doc_files (id) ON DELETE CASCADE,
    version     integer NOT NULL,
    size        integer NOT NULL CHECK (size >= 0),
    data        bytea NOT NULL,
    uploaded_by text NOT NULL,
    created_at  timestamptz NOT NULL,
    UNIQUE (file_id, version)
);
