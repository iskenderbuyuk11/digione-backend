-- Checkout reservations remain addressable by payment callbacks and expiry jobs.
-- A refund does not remove a previously confirmed sale from order history.
CREATE VIEW confirmed_orders AS
SELECT * FROM orders WHERE paid_at IS NOT NULL AND payment_status IN ('paid','refunded');

DROP TRIGGER mail_orders ON orders;
CREATE TRIGGER mail_orders AFTER INSERT OR UPDATE OF status,payment_status ON orders
FOR EACH ROW WHEN (NEW.paid_at IS NOT NULL AND NEW.payment_status IN ('paid','refunded'))
EXECUTE FUNCTION mail_event();

CREATE OR REPLACE FUNCTION digione_extension_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE policy jsonb; event_name text; queue_key text;
BEGIN
  -- Unpaid cancellations still need to release pending gifts.
  IF TG_OP='UPDATE' THEN
    IF NEW.status='completed' AND NEW.payment_status='paid' THEN
      UPDATE order_gifts SET status='ready',ready_at=now() WHERE order_id=NEW.id AND status='pending';
    ELSIF NEW.status IN ('cancelled','failed','refunded') THEN
      UPDATE order_gifts SET status=NEW.status WHERE order_id=NEW.id AND status<>NEW.status;
    END IF;
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.payment_status IS NOT DISTINCT FROM OLD.payment_status THEN RETURN NEW; END IF;
  END IF;

  IF NEW.paid_at IS NULL OR NEW.payment_status NOT IN ('paid','refunded') THEN RETURN NEW; END IF;
  SELECT data INTO policy FROM extension_settings WHERE section='telegram-orders';
  IF NEW.payment_status='paid' AND (TG_OP='INSERT' OR OLD.payment_status IS DISTINCT FROM 'paid')
     AND policy->>'newOrder'='true' THEN
    event_name := 'newOrder';
    queue_key := 'order:'||NEW.id||':newOrder';
  ELSIF TG_OP='UPDATE' THEN
    event_name := 'statusChange';
    queue_key := 'order:'||NEW.id||':statusChange:'||NEW.status||':'||NEW.payment_status||':'||txid_current();
  ELSE RETURN NEW;
  END IF;
  IF policy->>'enabled'='true' AND policy->>event_name='true' THEN
    INSERT INTO telegram_outbox(event_key,bot,event_type,payload)
    VALUES(queue_key,'orders',event_name,
      jsonb_build_object('orderId',NEW.id,'status',NEW.status,'paymentStatus',NEW.payment_status))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

UPDATE telegram_outbox SET status='skipped',last_error='unconfirmed_checkout'
WHERE bot='orders' AND status='queued' AND event_type IN ('newOrder','statusChange')
  AND payload ? 'orderId' AND payload->>'paymentStatus' IN ('unpaid','failed');
