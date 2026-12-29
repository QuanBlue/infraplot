CREATE TABLE server_services (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    server_id uuid NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL DEFAULT 'systemd',
    version text NOT NULL DEFAULT '',
    port text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'running',
    config_path text NOT NULL DEFAULT '',
    note text NOT NULL DEFAULT '',
    sort_order integer NOT NULL DEFAULT 0
);

CREATE INDEX server_services_server_id ON server_services (server_id);
