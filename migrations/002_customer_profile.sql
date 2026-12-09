ALTER TABLE customers ADD COLUMN IF NOT EXISTS avatar text;
CREATE TABLE IF NOT EXISTS customer_wallet_ledger (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id uuid NOT NULL REFERENCES customers(id),
 amount_cents integer NOT NULL CHECK(amount_cents<>0),
 reason text NOT NULL,
 source_key text NOT NULL UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_wallet_date ON customer_wallet_ledger(customer_id,created_at DESC);
