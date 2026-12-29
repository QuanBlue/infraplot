-- Customizable 2-panel login showcase (tagline, headline, subheading, footer, photo) and right-panel notice banner.
ALTER TABLE app_settings
    ADD COLUMN IF NOT EXISTS login_tagline text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS login_headline text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS login_subheading text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS login_footer text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS login_notice text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS login_image_data bytea,
    ADD COLUMN IF NOT EXISTS login_image_mime text,
    ADD COLUMN IF NOT EXISTS login_image_version integer NOT NULL DEFAULT 0;
