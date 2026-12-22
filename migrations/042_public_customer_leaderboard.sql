-- UUIDs remain the primary keys; public identifiers are allocated atomically.
CREATE SEQUENCE customer_public_id_seq AS bigint START WITH 100001;
ALTER TABLE customers
  ADD COLUMN public_id bigint NOT NULL DEFAULT nextval('customer_public_id_seq'),
  ADD COLUMN leaderboard_visible boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT customers_public_id_unique UNIQUE(public_id),
  ADD CONSTRAINT customers_public_id_positive CHECK(public_id >= 100001);
ALTER SEQUENCE customer_public_id_seq OWNED BY customers.public_id;
CREATE INDEX orders_leaderboard_completed ON orders(completed_at, customer_id)
  WHERE status='completed' AND payment_status='paid';
CREATE INDEX payments_leaderboard_order ON payments(order_id, status);
