CREATE INDEX IF NOT EXISTS orders_admin_time ON orders(created_at DESC,id);
CREATE INDEX IF NOT EXISTS orders_admin_status ON orders(status,created_at DESC,id);
CREATE INDEX IF NOT EXISTS mail_order_history ON email_outbox(order_id,created_at DESC) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inventory_order_delivery ON inventory_codes(order_id,product_id,variant_sku) WHERE state='delivered';
