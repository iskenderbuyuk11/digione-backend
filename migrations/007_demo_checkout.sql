CREATE TABLE demo_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  owner_hash text NOT NULL,
  idempotency_key uuid NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 99),
  unit_cents integer NOT NULL CHECK(unit_cents > 0),
  total_cents integer NOT NULL CHECK(total_cents = unit_cents * quantity),
  game_account jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'accepted' CHECK(status = 'accepted'),
  terms_version text NOT NULL,
  terms_accepted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_hash, idempotency_key)
);
CREATE INDEX demo_orders_created ON demo_orders(created_at DESC);
UPDATE roles SET permissions=jsonb_set(permissions,'{demo-orders}','["read"]')
WHERE permissions->'orders' ? 'read' AND NOT permissions ? 'demo-orders';
