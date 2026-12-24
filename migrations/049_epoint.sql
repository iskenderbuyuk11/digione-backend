-- Keep the bank URL out of order details, reports and customer history.
CREATE TABLE epoint_checkouts (
  order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  transaction_id text NOT NULL UNIQUE,
  redirect_url text
);
