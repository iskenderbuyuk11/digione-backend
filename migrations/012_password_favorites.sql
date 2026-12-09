CREATE TABLE customer_password_resets (
 token_hash text PRIMARY KEY, customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_password_reset_owner ON customer_password_resets(customer_id,created_at DESC);

CREATE TABLE customer_favorites (
 customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE, product_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(customer_id,product_id)
);
