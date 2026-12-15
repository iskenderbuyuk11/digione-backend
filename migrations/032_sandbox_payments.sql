CREATE TABLE IF NOT EXISTS sandbox_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  items jsonb NOT NULL,
  subtotal_cents integer NOT NULL CHECK (subtotal_cents > 0),
  discount_cents integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  bonus_spent integer NOT NULL DEFAULT 0 CHECK (bonus_spent >= 0),
  total_cents integer NOT NULL CHECK (total_cents > 0),
  currency text NOT NULL DEFAULT 'AZN' CHECK (currency = 'AZN'),
  status text NOT NULL DEFAULT 'test_succeeded' CHECK (status = 'test_succeeded'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS sandbox_payments_created ON sandbox_payments(created_at DESC);
