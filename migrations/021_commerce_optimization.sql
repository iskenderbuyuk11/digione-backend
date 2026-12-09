-- Additive migration. Existing IDs, carts, payment records and history are retained.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS variant_sku text NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS variant_name text NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost_cents integer NOT NULL DEFAULT 0 CHECK (cost_cents >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS bonus_cap_cents integer CHECK (bonus_cap_cents >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS request_hash text;
ALTER TABLE inventory_codes ADD COLUMN IF NOT EXISTS variant_sku text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS inventory_product_variant_state ON inventory_codes(product_id,variant_sku,state);
CREATE UNIQUE INDEX IF NOT EXISTS products_unique_slug ON entities ((data->>'slug'))
  WHERE collection='products' AND deleted_at IS NULL AND coalesce(data->>'slug','')<>'';
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN
  ('pending','payment_confirmed','preparing','delivering','completed','failed','cancelled','refund_pending','refunded'));
CREATE INDEX IF NOT EXISTS paid_order_items_product ON order_items(product_id,order_id);
CREATE INDEX IF NOT EXISTS cart_customer_updated ON customer_carts(customer_id,updated_at);
