-- Additive only. Historic missing costs and fees remain unknown, never zero-filled.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost_recorded boolean NOT NULL DEFAULT false;
UPDATE order_items SET cost_recorded=true WHERE cost_cents>0 AND NOT cost_recorded;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS fee_cents integer CHECK (fee_cents >= 0);
CREATE INDEX IF NOT EXISTS reviews_customer_time_idx ON entities ((data->>'customerId'),created_at DESC) WHERE collection='reviews' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS reviews_product_status_idx ON entities ((data->>'productId'),(data->>'status')) WHERE collection='reviews' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS payments_verified_idx ON payments (verified_at DESC);
CREATE INDEX IF NOT EXISTS orders_completed_customer_idx ON orders (customer_id,created_at DESC) WHERE status='completed' AND payment_status='paid';
CREATE INDEX IF NOT EXISTS entities_category_idx ON entities ((data->>'categoryId')) WHERE collection='products' AND deleted_at IS NULL;
