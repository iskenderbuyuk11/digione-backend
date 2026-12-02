CREATE INDEX IF NOT EXISTS customer_notifications_date ON notifications(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
