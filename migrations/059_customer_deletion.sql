-- Retain a non-login identity for historical orders, payments and legal records.
ALTER TABLE customers ADD COLUMN deleted_at timestamptz,
  ADD CONSTRAINT deleted_customer_disabled CHECK (deleted_at IS NULL OR (NOT active AND password_hash IS NULL));
CREATE VIEW current_customers AS SELECT * FROM customers WHERE deleted_at IS NULL;
