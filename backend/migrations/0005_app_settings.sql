-- Application-wide appearance settings managed by Super Admin (theme color + custom app icon).

CREATE TABLE app_settings (
    id           integer PRIMARY KEY CHECK (id = 1),
    theme_color  text NOT NULL DEFAULT 'monochrome',
    icon_data    bytea,
    icon_mime    text,
    icon_version integer NOT NULL DEFAULT 0,
    updated_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app_settings (id) VALUES (1);
