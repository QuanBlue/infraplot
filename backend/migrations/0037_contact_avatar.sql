ALTER TABLE contacts
    ADD COLUMN avatar_original bytea,
    ADD COLUMN avatar_mime text,
    ADD COLUMN avatar_cropped bytea,
    ADD COLUMN avatar_crop jsonb,
    ADD COLUMN avatar_version integer NOT NULL DEFAULT 0;
