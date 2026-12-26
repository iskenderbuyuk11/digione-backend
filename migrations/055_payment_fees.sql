ALTER TABLE orders
  ADD COLUMN fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents>=0),
  ADD COLUMN fee_bps integer NOT NULL DEFAULT 0 CHECK (fee_bps BETWEEN 0 AND 10000);
DO $$
DECLARE arithmetic text;
BEGIN
  SELECT conname INTO STRICT arithmetic FROM pg_constraint
    WHERE conrelid='orders'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%total_cents%subtotal_cents%discount_cents%bonus_spent%';
  EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I',arithmetic);
END $$;
ALTER TABLE orders ADD CONSTRAINT orders_amount_with_fee
  CHECK(total_cents=subtotal_cents-discount_cents-bonus_spent+fee_cents);
ALTER TABLE order_items ADD COLUMN image text;

CREATE TABLE wallet_topups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  request_key uuid NOT NULL,
  amount_cents integer NOT NULL CHECK(amount_cents BETWEEN 100 AND 1000000),
  fee_cents integer NOT NULL CHECK(fee_cents>=0),
  fee_bps integer NOT NULL CHECK(fee_bps BETWEEN 0 AND 10000),
  transaction_id text UNIQUE,
  redirect_url text,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  UNIQUE(customer_id,request_key)
);
ALTER TABLE customer_wallet_ledger
  DROP CONSTRAINT customer_wallet_ledger_operation_type_check,
  DROP CONSTRAINT wallet_operation_details,
  ADD COLUMN topup_id uuid UNIQUE REFERENCES wallet_topups(id),
  ADD CONSTRAINT wallet_operation_details CHECK (
    (operation_type='epoint_topup' AND topup_id IS NOT NULL AND amount_cents>0 AND order_id IS NULL AND admin_id IS NULL)
    OR (topup_id IS NULL AND (
      operation_type='legacy' OR
      (operation_type IN ('admin_add','admin_subtract','admin_set') AND admin_id IS NOT NULL AND admin_reason IS NOT NULL AND length(trim(admin_reason))>0 AND order_id IS NULL) OR
      (operation_type IN ('order_payment','order_refund') AND order_id IS NOT NULL)
    ))
  );
