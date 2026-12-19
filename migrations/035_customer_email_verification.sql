-- Email ownership is independent of historical referral verification.
-- Do not infer verified email from purchases or legacy referral timestamps.
ALTER TABLE customers ADD COLUMN email_verified_at timestamptz;
-- Keep legacy mixed-case duplicates for manual review rather than failing the
-- migration or merging accounts. All app email writers share an advisory lock.
CREATE INDEX customers_email_normalized_idx ON customers(lower(email));

CREATE TABLE customer_email_verifications (
  customer_id uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours'
);
CREATE INDEX customer_email_verifications_expiry ON customer_email_verifications(expires_at);

CREATE TABLE customer_email_verification_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX customer_email_verification_requests_customer
  ON customer_email_verification_requests(customer_id,requested_at DESC);

CREATE FUNCTION digione_reset_customer_email_verification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    NEW.email_verified_at := NULL;
    DELETE FROM customer_email_verifications WHERE customer_id=OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reset_customer_email_verification BEFORE UPDATE OF email ON customers
FOR EACH ROW EXECUTE FUNCTION digione_reset_customer_email_verification();

-- The original tokens were not tied to the address at issuance. Leave historical
-- records intact; the old endpoint will require a fresh email-bound link.
-- No ledger rows, claims, invite associations or balances are changed here.

-- Freeze only pre-existing referral claims whose original business facts are
-- already inconsistent at rollout. Legitimate future refunds still follow
-- the existing reversal policy for claims that were valid at rollout.
ALTER TABLE reward_claims ADD COLUMN legacy_review_reason text;
WITH review AS (
  SELECT rc.id,
    CASE
      WHEN r.invitee_id IS NULL OR r.inviter_id<>rc.customer_id THEN 'referral_relation_mismatch'
      WHEN l.customer_id<>rc.customer_id OR l.amount<>rc.points
        OR l.source_key<>'reward:'||rc.customer_id::text||':'||rc.definition_id||':'||rc.scope
        THEN 'ledger_mismatch'
      WHEN r.verified_at IS NULL OR r.blocked_reason IS NOT NULL OR NOT c.active
        THEN 'legacy_eligibility_mismatch'
      WHEN CASE rc.signal
        WHEN 'registration' THEN 1
        WHEN 'spending' THEN coalesce(o.biggest_order,0)
        WHEN 'reviews' THEN coalesce(v.reviews,0)
        ELSE 0 END < rc.target THEN 'historical_requirement_mismatch'
      ELSE NULL
    END AS reason
  FROM reward_claims rc
  LEFT JOIN reward_referrals r ON r.invitee_id::text=rc.scope
  LEFT JOIN customers c ON c.id=r.invitee_id
  JOIN bonus_ledger l ON l.id=rc.ledger_id
  LEFT JOIN LATERAL (
    SELECT max(total_cents) AS biggest_order FROM orders
    WHERE customer_id=r.invitee_id AND status='completed' AND payment_status='paid'
  ) o ON true
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS reviews FROM entities e
    JOIN orders q ON q.id::text=e.data#>>'{purchaseVerification,orderId}' AND q.customer_id=r.invitee_id
      AND q.status='completed' AND q.payment_status='paid'
    WHERE e.collection='reviews' AND e.data->>'customerId'=r.invitee_id::text
      AND e.deleted_at IS NULL AND e.data->>'status'='published' AND e.data->>'active' IS DISTINCT FROM 'false'
      AND e.data#>>'{purchaseVerification,source}'='server' AND e.data#>>'{purchaseVerification,verified}'='true'
  ) v ON true
  WHERE rc.group_key='referrals' AND rc.revoked_at IS NULL
)
UPDATE reward_claims rc SET legacy_review_reason=review.reason
FROM review WHERE rc.id=review.id AND review.reason IS NOT NULL;

-- Include originally completed/paid orders and published reviews inserted
-- in a single statement, not only later status transitions.
CREATE OR REPLACE FUNCTION digione_queue_order_reward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'completed' OR NEW.payment_status<>'paid' THEN RETURN NEW; END IF;
  ELSIF (NEW.status,NEW.payment_status,NEW.total_cents,NEW.completed_at)
      IS NOT DISTINCT FROM (OLD.status,OLD.payment_status,OLD.total_cents,OLD.completed_at)
      OR (NEW.status NOT IN ('completed','refunded','cancelled') AND OLD.status<>'completed') THEN
    RETURN NEW;
  END IF;
  INSERT INTO reward_reconcile_queue(customer_id) VALUES(NEW.customer_id)
  ON CONFLICT(customer_id) DO UPDATE SET queued_at=clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER reward_order ON orders;
CREATE TRIGGER reward_order AFTER INSERT OR UPDATE OF status,payment_status,total_cents,completed_at ON orders
FOR EACH ROW EXECUTE FUNCTION digione_queue_order_reward();

CREATE OR REPLACE FUNCTION digione_queue_review_reward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND (NEW.data,NEW.deleted_at) IS NOT DISTINCT FROM (OLD.data,OLD.deleted_at) THEN
    RETURN NEW;
  END IF;
  IF NEW.collection='reviews' AND NEW.data->>'customerId' ~ '^[0-9a-fA-F-]{36}$'
    AND (NEW.data#>>'{purchaseVerification,source}'='server'
       OR (TG_OP='UPDATE' AND OLD.data#>>'{purchaseVerification,source}'='server')) THEN
    INSERT INTO reward_reconcile_queue(customer_id)
    SELECT id FROM customers WHERE id::text=NEW.data->>'customerId'
      OR (TG_OP='UPDATE' AND id::text=OLD.data->>'customerId')
    ON CONFLICT(customer_id) DO UPDATE SET queued_at=clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER reward_review ON entities;
CREATE TRIGGER reward_review AFTER INSERT OR UPDATE OF data,deleted_at ON entities
FOR EACH ROW WHEN (NEW.collection='reviews') EXECUTE FUNCTION digione_queue_review_reward();
