CREATE TABLE fpay_checkouts (
  order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  payment_key uuid NOT NULL UNIQUE,
  redirect_url text NOT NULL
);
