-- User profile avatar: stores original (up to 5MB) for repositioning, cropped 256x256 output, and crop state.

ALTER TABLE users
    ADD COLUMN avatar_original bytea,
    ADD COLUMN avatar_mime text,
    ADD COLUMN avatar_cropped bytea,
    ADD COLUMN avatar_crop jsonb,
    ADD COLUMN avatar_version integer NOT NULL DEFAULT 0;
