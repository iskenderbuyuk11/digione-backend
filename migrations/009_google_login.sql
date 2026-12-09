ALTER TABLE customers ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE customer_google_accounts (
  google_subject text PRIMARY KEY CHECK (length(google_subject) BETWEEN 1 AND 255),
  customer_id uuid NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE google_login_states (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  verifier_encrypted text NOT NULL,
  nonce_hash text NOT NULL,
  next_path text NOT NULL,
  terms_accepted boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX google_login_states_expiry ON google_login_states(expires_at);

CREATE TABLE google_pending_links (
  token_hash text PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  google_subject text NOT NULL,
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX google_pending_links_expiry ON google_pending_links(expires_at);
