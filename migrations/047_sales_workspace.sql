-- Only newly placed orders have attributable offer data.
ALTER TABLE order_items ADD COLUMN upsell_offer_id uuid;
CREATE INDEX order_items_upsell_sales ON order_items(upsell_offer_id,order_id)
  WHERE upsell_offer_id IS NOT NULL;
CREATE INDEX subscription_admin_history ON audit_logs(record_id,created_at DESC)
  WHERE resource='product-subscriptions';
