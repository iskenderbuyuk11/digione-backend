CREATE TABLE legal_topup_operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid NOT NULL REFERENCES customers(id),
 amount_cents bigint NOT NULL CHECK(amount_cents BETWEEN 100 AND 1000000),
 mode text NOT NULL CHECK(mode='demo'), status text NOT NULL DEFAULT 'simulated',
 request_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(customer_id,request_id)
);
