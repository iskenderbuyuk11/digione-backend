-- Independent feature settings; Telegram remains disabled until configured on the server.
CREATE TABLE extension_settings (
  section text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO extension_settings(section,data) VALUES
 ('families','{"enabled":true,"maxMembers":10}'),
 ('family-bonuses','{"enabled":true,"earnPercent":0,"maxSpendPercent":30,"spendRole":"owner"}'),
 ('gifts','{"enabled":true}'),
 ('upsell','{"enabled":true,"minPrice":2,"maxPrice":3,"productIds":[]}'),
 ('telegram-catalog','{"enabled":false,"stockOut":true,"restock":true,"newProduct":true,"priceChange":true,"campaign":true}'),
 ('telegram-orders','{"enabled":false,"newOrder":true,"statusChange":true,"commands":false}');

CREATE TABLE families (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 3 AND 60),
  owner_id uuid NOT NULL REFERENCES customers(id), active boolean NOT NULL DEFAULT true,
  balance_points integer NOT NULL DEFAULT 0 CHECK(balance_points>=0),
  debt_points integer NOT NULL DEFAULT 0 CHECK(debt_points>=0),
  created_at timestamptz NOT NULL DEFAULT now(), CHECK(balance_points=0 OR debt_points=0)
);
CREATE UNIQUE INDEX families_unique_name ON families(lower(name));
CREATE TABLE family_members (
  customer_id uuid PRIMARY KEY REFERENCES customers(id), family_id uuid NOT NULL REFERENCES families(id),
  joined_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX family_members_family ON family_members(family_id);
CREATE TABLE family_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), family_id uuid NOT NULL REFERENCES families(id),
  token_hash text NOT NULL UNIQUE, created_by uuid NOT NULL REFERENCES customers(id),
  expires_at timestamptz NOT NULL, used_by uuid REFERENCES customers(id), used_at timestamptz,
  revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE orders ADD COLUMN family_id uuid REFERENCES families(id);
ALTER TABLE orders ADD COLUMN family_bonus_spent integer NOT NULL DEFAULT 0 CHECK(family_bonus_spent>=0 AND family_bonus_spent<=bonus_spent);
ALTER TABLE orders ADD COLUMN family_bonus_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK(family_bonus_percent BETWEEN 0 AND 100);
CREATE TABLE family_bonus_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, family_id uuid NOT NULL REFERENCES families(id),
  customer_id uuid REFERENCES customers(id), order_id uuid REFERENCES orders(id), source_key text NOT NULL UNIQUE,
  amount integer NOT NULL CHECK(amount<>0), kind text NOT NULL CHECK(kind IN ('earned','spent','released','refunded')),
  balance_after integer NOT NULL CHECK(balance_after>=0), debt_after integer NOT NULL CHECK(debt_after>=0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX family_ledger_date ON family_bonus_ledger(family_id,id DESC);

CREATE TABLE order_gifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
  sender_id uuid NOT NULL REFERENCES customers(id), recipient_id uuid REFERENCES customers(id),
  mode text NOT NULL CHECK(mode IN ('account','link')), anonymous boolean NOT NULL DEFAULT false,
  message text NOT NULL DEFAULT '' CHECK(length(message)<=500), token_hash text UNIQUE, token_ciphertext text,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','claimed','cancelled','failed','refunded')),
  claimed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), ready_at timestamptz,
  CHECK(mode='account' OR token_hash IS NOT NULL), CHECK(recipient_id IS NULL OR sender_id<>recipient_id)
);
CREATE INDEX order_gifts_sender ON order_gifts(sender_id,created_at DESC);
CREATE INDEX order_gifts_recipient ON order_gifts(recipient_id,created_at DESC);

CREATE TABLE telegram_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, event_key text NOT NULL UNIQUE,
  bot text NOT NULL CHECK(bot IN ('catalog','orders')), event_type text NOT NULL, payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','uncertain','skipped')),
  attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(), attempted_at timestamptz, sent_at timestamptz, last_error text
);
CREATE INDEX telegram_outbox_pending ON telegram_outbox(next_attempt_at,id) WHERE status='queued';
CREATE TABLE telegram_catalog_snapshot (entity_key text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1);
CREATE TABLE telegram_bot_state (bot text PRIMARY KEY, last_update_id bigint NOT NULL DEFAULT -1);
INSERT INTO telegram_bot_state(bot) VALUES('orders');
CREATE TABLE telegram_processed_updates (update_id bigint PRIMARY KEY, processed_at timestamptz NOT NULL DEFAULT now());

-- The outbox is inserted in the same transaction as the real order change.
-- It also observes renewals and expiry jobs, without intercepting payment verification.
CREATE OR REPLACE FUNCTION digione_extension_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE policy jsonb; event_name text;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.status='completed' AND NEW.payment_status='paid' THEN
      UPDATE order_gifts SET status='ready',ready_at=now() WHERE order_id=NEW.id AND status='pending';
    ELSIF NEW.status IN ('cancelled','failed','refunded') THEN
      UPDATE order_gifts SET status=NEW.status WHERE order_id=NEW.id AND status<>NEW.status;
    END IF;
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.payment_status IS NOT DISTINCT FROM OLD.payment_status THEN RETURN NEW; END IF;
    event_name:='statusChange';
  ELSE event_name:='newOrder'; END IF;
  SELECT data INTO policy FROM extension_settings WHERE section='telegram-orders';
  IF policy->>'enabled'='true' AND policy->>event_name='true' THEN
    INSERT INTO telegram_outbox(event_key,bot,event_type,payload)
      VALUES('order:'||NEW.id||':'||event_name||':'||NEW.status||':'||NEW.payment_status||':'||txid_current(),'orders',event_name,
      jsonb_build_object('orderId',NEW.id,'status',NEW.status,'paymentStatus',NEW.payment_status)) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER digione_extension_order_event AFTER INSERT OR UPDATE OF status,payment_status ON orders FOR EACH ROW EXECUTE FUNCTION digione_extension_order_event();
