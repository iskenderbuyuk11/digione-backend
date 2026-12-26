CREATE TABLE admin_devices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 admin_id uuid NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
 fingerprint text NOT NULL UNIQUE,
 label text NOT NULL, ip inet NOT NULL, ip_key text NOT NULL,
 first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
 trusted_until timestamptz, revoked_at timestamptz
);
CREATE INDEX admin_devices_owner ON admin_devices(admin_id,last_seen DESC);
ALTER TABLE sessions ADD COLUMN device_id uuid REFERENCES admin_devices(id) ON DELETE CASCADE,
 ADD COLUMN panel_id uuid, ADD COLUMN last_activity timestamptz;
UPDATE sessions SET panel_id=gen_random_uuid(),last_activity=now() WHERE admin_id IS NOT NULL;
CREATE UNIQUE INDEX admin_session_lookup ON sessions(panel_id) WHERE admin_id IS NOT NULL;
CREATE TABLE panel_notices(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, admin_id uuid, title text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), delivered boolean NOT NULL DEFAULT false
);
CREATE TABLE panel_preferences (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), notify_changes boolean NOT NULL DEFAULT true,
 idle_minutes integer NOT NULL DEFAULT 15 CHECK(idle_minutes BETWEEN 5 AND 15)
);
INSERT INTO panel_preferences DEFAULT VALUES;
