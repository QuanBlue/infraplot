-- Existing monitors keep the TLS handshake. `config` holds the encrypted settings of a web check.
ALTER TABLE tls_monitors
 ADD check_type text NOT NULL DEFAULT 'tls' CHECK(check_type IN ('tls','http','login')),
 ADD config jsonb,
 ADD username text, ADD password text, -- encrypted, only for sign-in checks
 ADD rejections smallint NOT NULL DEFAULT 0, -- rejected sign-ins in a row; three stop the check
 ADD last_login timestamptz, -- when the password was last sent
 ADD CHECK(check_type='login' OR (username IS NULL AND password IS NULL)),
 ADD CHECK(check_type<>'login' OR interval_seconds>=300);
ALTER TABLE tls_heartbeats ADD status smallint; -- HTTP status, when it is the reason
ALTER TABLE tls_events ADD status smallint;

-- 30 days at one check a minute is 43200 heartbeats per monitor. Uptime and averages read this instead.
CREATE TABLE tls_hours (
 domain_id uuid REFERENCES domains ON DELETE CASCADE,
 hour timestamptz NOT NULL,
 checks integer NOT NULL, up integer NOT NULL,
 latency bigint NOT NULL, -- total of the checks that were up
 PRIMARY KEY(domain_id,hour)
);
CREATE INDEX tls_hours_recent ON tls_hours(hour);
INSERT INTO tls_hours
SELECT domain_id,date_trunc('hour',checked_at,'UTC'),count(*),count(*) FILTER(WHERE ok),
       coalesce(sum(latency) FILTER(WHERE ok),0)
FROM tls_heartbeats GROUP BY 1,2;
