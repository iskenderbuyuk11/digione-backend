CREATE TABLE IF NOT EXISTS admin_security_events (
  id bigserial PRIMARY KEY,
  event_type text NOT NULL CHECK (event_type IN ('page_view','login_failed','login_success','login_blocked','mfa_failed','mfa_success','suspicious_activity','telegram_test')),
  status text NOT NULL CHECK (status IN ('viewed','failed','blocked','success','warning','sent')),
  ip inet NOT NULL,
  ip_key text NOT NULL,
  country text,
  city text,
  device text NOT NULL DEFAULT 'Naməlum',
  operating_system text NOT NULL DEFAULT 'Naməlum',
  browser text NOT NULL DEFAULT 'Naməlum',
  user_agent text NOT NULL DEFAULT '',
  failures integer NOT NULL DEFAULT 0,
  admin_id uuid REFERENCES administrators(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_security_events_created_idx ON admin_security_events(created_at DESC);
CREATE INDEX IF NOT EXISTS admin_security_events_ip_idx ON admin_security_events(ip,created_at DESC);
CREATE INDEX IF NOT EXISTS admin_security_events_status_idx ON admin_security_events(status,created_at DESC);

CREATE TABLE IF NOT EXISTS admin_security_ip_state (
  ip_key text PRIMARY KEY,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_failure_at timestamptz,
  last_failure_notice_at timestamptz,
  last_threshold_notice_at timestamptz,
  last_block_notice_at timestamptz,
  last_suspicious_notice_at timestamptz
);
CREATE INDEX IF NOT EXISTS admin_security_ip_state_seen_idx ON admin_security_ip_state(first_seen_at);

CREATE TABLE IF NOT EXISTS admin_security_geo_cache (
  ip_key text PRIMARY KEY,
  country text,
  city text,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_security_geo_exp_idx ON admin_security_geo_cache(expires_at);
