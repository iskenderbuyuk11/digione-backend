ALTER TABLE customer_wallet_ledger
  ADD COLUMN operation_type text NOT NULL DEFAULT 'legacy' CHECK(operation_type IN ('legacy','admin_add','admin_subtract','admin_set','order_payment','order_refund')),
  ADD COLUMN balance_before_cents bigint,
  ADD COLUMN balance_after_cents bigint,
  ADD COLUMN order_id uuid REFERENCES orders(id),
  ADD COLUMN admin_id uuid REFERENCES administrators(id),
  ADD COLUMN admin_reason text;

WITH historical AS (
  SELECT id,sum(amount_cents) OVER (PARTITION BY customer_id ORDER BY created_at,id ROWS UNBOUNDED PRECEDING) AS balance
  FROM customer_wallet_ledger
)
UPDATE customer_wallet_ledger l SET balance_after_cents=h.balance,balance_before_cents=h.balance-l.amount_cents
FROM historical h WHERE h.id=l.id;

ALTER TABLE customer_wallet_ledger
  ALTER COLUMN balance_before_cents SET NOT NULL,
  ALTER COLUMN balance_after_cents SET NOT NULL,
  ADD CONSTRAINT wallet_arithmetic CHECK(balance_after_cents=balance_before_cents+amount_cents),
  ADD CONSTRAINT wallet_operation_direction CHECK(
    operation_type NOT IN ('admin_add','admin_subtract','order_payment','order_refund') OR
    (operation_type IN ('admin_add','order_refund') AND amount_cents>0) OR
    (operation_type IN ('admin_subtract','order_payment') AND amount_cents<0)
  ),
  ADD CONSTRAINT wallet_operation_details CHECK(
    operation_type='legacy' OR
    (operation_type IN ('admin_add','admin_subtract','admin_set') AND admin_id IS NOT NULL AND admin_reason IS NOT NULL AND length(trim(admin_reason))>0 AND order_id IS NULL) OR
    (operation_type IN ('order_payment','order_refund') AND order_id IS NOT NULL)
  );

CREATE UNIQUE INDEX wallet_order_payment_once ON customer_wallet_ledger(order_id,operation_type)
WHERE operation_type IN ('order_payment','order_refund');

-- Serialize every ledger write on its customer, including legacy insertions.
CREATE FUNCTION digione_wallet_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_balance bigint;
BEGIN
  PERFORM id FROM customers WHERE id=NEW.customer_id FOR UPDATE;
  IF NEW.operation_type IN ('order_payment','order_refund') THEN
    PERFORM id FROM orders WHERE id=NEW.order_id AND customer_id=NEW.customer_id
      AND payment_method='wallet' AND total_cents=abs(NEW.amount_cents::bigint);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Wallet operation does not match order' USING ERRCODE='23514';
    END IF;
  END IF;
  SELECT coalesce(sum(amount_cents),0) INTO current_balance FROM customer_wallet_ledger WHERE customer_id=NEW.customer_id;
  NEW.balance_before_cents := current_balance;
  NEW.balance_after_cents := current_balance+NEW.amount_cents;
  NEW.created_at := clock_timestamp();
  IF NEW.balance_after_cents<0 OR NEW.balance_after_cents>2147483647 THEN
    RAISE EXCEPTION 'Wallet balance outside permitted range' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_consistent_balance BEFORE INSERT ON customer_wallet_ledger
FOR EACH ROW EXECUTE FUNCTION digione_wallet_before_insert();

CREATE FUNCTION digione_wallet_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Wallet ledger entries are immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER wallet_immutable BEFORE UPDATE OR DELETE ON customer_wallet_ledger
FOR EACH ROW EXECUTE FUNCTION digione_wallet_immutable();
