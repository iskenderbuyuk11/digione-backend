CREATE TABLE streamers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL UNIQUE REFERENCES customers(id),
 first_name text NOT NULL, last_name text NOT NULL, email text NOT NULL UNIQUE,
 phone text NOT NULL, platform text NOT NULL CHECK(platform IN ('kick','tiktok','youtube')),
 username text NOT NULL UNIQUE CHECK(username ~ '^[a-z0-9_]{3,30}$'),
 password_hash text NOT NULL, active boolean NOT NULL DEFAULT true,
 email_verified_at timestamptz, partnership_approved boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE streamer_sessions (
 token_hash text PRIMARY KEY, streamer_id uuid NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX streamer_sessions_expiry ON streamer_sessions(expires_at);
CREATE TABLE streamer_handoffs (
 token_hash text PRIMARY KEY, customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);
CREATE TABLE streamer_tokens (
 token_hash text PRIMARY KEY, streamer_id uuid NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
 purpose text NOT NULL CHECK(purpose IN ('verify','reset')),
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX streamer_tokens_owner ON streamer_tokens(streamer_id,purpose);
CREATE TABLE streamer_widget_types (
 id text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true,
 content jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO streamer_widget_types(id) VALUES ('logo'),('banner'),('products'),('qr'),('lower-third'),('offers'),('badge');
CREATE TABLE streamer_widgets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), streamer_id uuid NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
 type_id text NOT NULL REFERENCES streamer_widget_types(id), name text NOT NULL,
 token text NOT NULL UNIQUE CHECK(length(token)=64), active boolean NOT NULL DEFAULT true,
 config jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX streamer_widgets_owner ON streamer_widgets(streamer_id,created_at DESC);
CREATE TABLE streamer_activity (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, streamer_id uuid NOT NULL REFERENCES streamers(id) ON DELETE CASCADE,
 message text NOT NULL, read_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX streamer_activity_owner ON streamer_activity(streamer_id,created_at DESC);
