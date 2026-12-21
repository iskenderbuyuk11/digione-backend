-- Dedicated sandbox gateway data. The database marker prevents a runtime-mode mismatch.
CREATE TABLE deployment_environment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  mode text NOT NULL CHECK(mode IN ('live','sandbox'))
);
INSERT INTO deployment_environment(mode) VALUES(CASE WHEN current_database() ~* '_sandbox$' THEN 'sandbox' ELSE 'live' END);
CREATE TABLE sandbox_gateway_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false,
  delay_seconds integer NOT NULL DEFAULT 10 CHECK(delay_seconds BETWEEN 0 AND 120),
  scenario text NOT NULL DEFAULT 'success',
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO sandbox_gateway_config DEFAULT VALUES;
CREATE TABLE sandbox_gateway_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
  transaction_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  trace_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  amount_cents integer NOT NULL CHECK(amount_cents >= 0),
  currency text NOT NULL CHECK(currency = 'AZN'),
  status text NOT NULL DEFAULT 'created' CHECK(status IN ('created','pending','paid','declined','cancelled','expired','refunded')),
  scenario text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes'
);
CREATE TABLE sandbox_gateway_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sandbox_gateway_sessions(id),
  payload text NOT NULL,
  signed_at bigint NOT NULL,
  signature text NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processed','rejected')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX sandbox_gateway_due ON sandbox_gateway_events(due_at) WHERE status='queued';
CREATE TABLE sandbox_gateway_trace (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sandbox_gateway_sessions(id),
  step text NOT NULL,
  status text NOT NULL CHECK(status IN ('ok','pending','failed','skipped')),
  service text NOT NULL,
  duration_ms integer NOT NULL DEFAULT 0,
  detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sandbox_gateway_trace_session ON sandbox_gateway_trace(session_id,id);
