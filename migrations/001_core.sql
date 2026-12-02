CREATE TABLE IF NOT EXISTS roles (
 id text PRIMARY KEY, name text NOT NULL, permissions jsonb NOT NULL DEFAULT '{}', protected boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS administrators (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, email text NOT NULL UNIQUE,
 password_hash text NOT NULL, role_id text NOT NULL REFERENCES roles(id), active boolean NOT NULL DEFAULT true,
 avatar text, mfa_secret text, mfa_pending text, mfa_last_step bigint NOT NULL DEFAULT 0,
 recovery_hashes jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, email text NOT NULL UNIQUE,
 phone text NOT NULL DEFAULT '', password_hash text NOT NULL, active boolean NOT NULL DEFAULT true,
 blocked_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash text PRIMARY KEY, admin_id uuid REFERENCES administrators(id) ON DELETE CASCADE,
 customer_id uuid REFERENCES customers(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), CHECK ((admin_id IS NOT NULL)::int+(customer_id IS NOT NULL)::int=1)
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS auth_challenges (
 token_hash text PRIMARY KEY, admin_id uuid NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
 attempts integer NOT NULL DEFAULT 0, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS entities (
 collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL, position integer NOT NULL DEFAULT 0,
 version integer NOT NULL DEFAULT 1, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(collection,id)
);
CREATE INDEX IF NOT EXISTS entities_collection_position ON entities(collection,position) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS entities_data_gin ON entities USING gin(data);
CREATE TABLE IF NOT EXISTS orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 customer_id uuid NOT NULL REFERENCES customers(id), status text NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','payment_confirmed','preparing','completed','cancelled','refunded')),
 payment_status text NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid','failed','refunded')),
 payment_method text NOT NULL DEFAULT 'manual', subtotal_cents integer NOT NULL CHECK(subtotal_cents>=0),
 discount_cents integer NOT NULL DEFAULT 0 CHECK(discount_cents>=0), bonus_spent integer NOT NULL DEFAULT 0 CHECK(bonus_spent>=0),
 total_cents integer NOT NULL CHECK(total_cents>=0), currency text NOT NULL DEFAULT 'AZN' CHECK(currency='AZN'),
 note text NOT NULL DEFAULT '', coupon_id text, idempotency_key text NOT NULL,
 paid_at timestamptz, completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(customer_id,idempotency_key),
 CHECK(total_cents=subtotal_cents-discount_cents-bonus_spent)
);
CREATE TABLE IF NOT EXISTS order_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
 product_id text NOT NULL, name text NOT NULL, category_id text NOT NULL, quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 99),
 unit_cents integer NOT NULL CHECK(unit_cents>0), bonus_per_unit integer NOT NULL DEFAULT 0 CHECK(bonus_per_unit>=0), delivery text NOT NULL DEFAULT 'manual'
);
CREATE INDEX IF NOT EXISTS orders_customer_date ON orders(customer_id,created_at DESC);
CREATE TABLE IF NOT EXISTS order_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
 actor_id uuid, status text NOT NULL, note text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inventory_codes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id text NOT NULL, ciphertext text NOT NULL,
 fingerprint text NOT NULL UNIQUE, state text NOT NULL DEFAULT 'available' CHECK(state IN ('available','reserved','delivered','revoked')),
 order_id uuid REFERENCES orders(id), reserved_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
 CHECK ((state='delivered' AND order_id IS NOT NULL AND delivered_at IS NOT NULL) OR (state='reserved' AND order_id IS NOT NULL AND reserved_until IS NOT NULL) OR (state IN ('available','revoked') AND order_id IS NULL))
);
CREATE INDEX IF NOT EXISTS inventory_available ON inventory_codes(product_id,created_at) WHERE state='available';
CREATE TABLE IF NOT EXISTS payments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders(id), provider text NOT NULL,
 reference text NOT NULL, amount_cents integer NOT NULL CHECK(amount_cents>=0), currency text NOT NULL DEFAULT 'AZN',
 status text NOT NULL CHECK(status IN ('paid','refunded')), verified_at timestamptz NOT NULL DEFAULT now(), UNIQUE(provider,reference)
);
CREATE TABLE IF NOT EXISTS webhook_events (
 provider text NOT NULL, event_id text NOT NULL, payload_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(provider,event_id)
);
CREATE TABLE IF NOT EXISTS bonus_ledger (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid NOT NULL REFERENCES customers(id), amount integer NOT NULL CHECK(amount<>0),
 reason text NOT NULL, source_key text NOT NULL UNIQUE, admin_id uuid REFERENCES administrators(id), order_id uuid REFERENCES orders(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bonus_customer ON bonus_ledger(customer_id,created_at DESC);
CREATE TABLE IF NOT EXISTS coupon_redemptions (
 coupon_id text NOT NULL, order_id uuid NOT NULL UNIQUE REFERENCES orders(id), customer_id uuid NOT NULL REFERENCES customers(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS customer_carts (customer_id uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE, items jsonb NOT NULL DEFAULT '[]', updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS notifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), admin_id uuid REFERENCES administrators(id), customer_id uuid REFERENCES customers(id),
 title text NOT NULL, message text NOT NULL, kind text NOT NULL DEFAULT 'info', read_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notification_reads (notification_id uuid NOT NULL REFERENCES notifications(id),admin_id uuid NOT NULL REFERENCES administrators(id),read_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(notification_id,admin_id));
CREATE TABLE IF NOT EXISTS audit_logs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid, actor_name text NOT NULL,
 action text NOT NULL, resource text NOT NULL, record_id text NOT NULL DEFAULT '', details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS subscriptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL, status text NOT NULL DEFAULT 'pending',
 token_hash text, expires_at timestamptz, confirmed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS email_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipient text NOT NULL, subject text NOT NULL, body text NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sent','failed','blocked')), attempts integer NOT NULL DEFAULT 0,
 last_error text, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz
);
CREATE TABLE IF NOT EXISTS uploads (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), path text UNIQUE NOT NULL, mime text NOT NULL, bytes integer NOT NULL,
 width integer NOT NULL, height integer NOT NULL, admin_id uuid NOT NULL REFERENCES administrators(id), created_at timestamptz NOT NULL DEFAULT now()
);
