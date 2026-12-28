-- People sign in with a username. Existing accounts get the part of their email before
-- the "@"; when two would be equal, the older account keeps it and the next gets a number.
ALTER TABLE users ADD COLUMN username text;

DO $$
DECLARE
    account   record;
    base      text;
    candidate text;
    number    integer;
BEGIN
    FOR account IN SELECT id, email FROM users ORDER BY created_at, id LOOP
        base := regexp_replace(split_part(account.email, '@', 1), '[^a-z0-9._-]+', '-', 'g');
        base := left(regexp_replace(base, '^[._-]+', ''), 56);
        IF base = '' THEN
            base := 'user';
        END IF;
        candidate := base;
        number := 1;
        WHILE EXISTS (SELECT 1 FROM users WHERE username = candidate) LOOP
            number := number + 1;
            candidate := base || number;
        END LOOP;
        UPDATE users SET username = candidate WHERE id = account.id;
    END LOOP;
END $$;

ALTER TABLE users
    ALTER COLUMN username SET NOT NULL,
    ADD CONSTRAINT users_username_key UNIQUE (username),
    ADD CONSTRAINT users_username_check CHECK (username ~ '^[a-z0-9][a-z0-9._-]{0,63}$');
