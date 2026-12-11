CREATE TABLE reward_program_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  version integer NOT NULL DEFAULT 1,
  data jsonb NOT NULL
);
INSERT INTO reward_program_settings(data) VALUES (
  '{"referrals":true,"daily":true,"achievements":true,"dailyLimit":50,"referralLimit":70,"referralsPerDay":5,"sectionOrder":["referrals","daily","achievements"]}'
);

CREATE TABLE reward_definitions (
  id text PRIMARY KEY,
  group_key text NOT NULL CHECK (group_key IN ('referrals','daily','achievements')),
  signal text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  icon text NOT NULL,
  target integer NOT NULL CHECK (target > 0),
  points integer NOT NULL CHECK (points > 0),
  position integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  deleted_at timestamptz
);
INSERT INTO reward_definitions(id,group_key,signal,title,description,icon,target,points,position) VALUES
 ('register','referrals','registration','Uğurlu qeydiyyat','Dostun dəvət linki ilə qeydiyyatdan keçib hesabını təsdiqləsin.','user-round-plus',1,20,1),
 ('friend-order','referrals','spending','Dostun ilk alış-verişi','Dostun tələb olunan məbləğdə ödənilmiş sifarişi tamamlasın.','shopping-bag',1000,40,2),
 ('friend-review','referrals','reviews','Dostun rəy yazsın','Dostun alış etdiyi məhsula rəy yazsın və rəy təsdiqlənsin.','star',1,10,3),
 ('sign-in','daily','login','Gündəlik giriş','Bu gün müştəri hesabına daxil ol.','log-in',1,5,1),
 ('like-items','daily','likes','3 fərqli məhsulu bəyən','Bəyəndiyin məhsulları favoritlərinə əlavə et.','heart',3,5,2),
 ('daily-order','daily','orders','Sifariş tamamla','Ödənilmiş sifarişin bu gün tamamlansın.','package-check',1,20,3),
 ('view-items','daily','views','5 fərqli məhsula bax','Fərqli məhsulların səhifələrini aç.','eye',5,5,4),
 ('all-daily','daily','all','Günün bütün tapşırıqlarını tamamla','Günün bütün əsas tapşırıqlarını tamamla.','sparkles',1,15,5),
 ('first-order','achievements','orders','İlk addım','İlk sifarişini tamamla.','package-check',1,20,1),
 ('regular','achievements','orders','Daimi müştəri','Ödənilmiş sifarişləri tamamla.','shopping-bag',5,50,2),
 ('veteran','achievements','orders','DIGIONE veteranı','Tamamlanmış sifariş sayını artır.','trophy',25,200,3),
 ('big-spender','achievements','spending','Böyük alış-veriş','Tamamlanmış sifarişlər üçün ümumi alış hədəfinə çat.','wallet-cards',10000,100,4),
 ('explorer','achievements','views','Kəşfiyyatçı','Fərqli məhsullarla tanış ol.','eye',50,20,5),
 ('collector','achievements','likes','Kolleksiyaçı','Fərqli məhsulları bəyən.','heart',20,25,6),
 ('reviewer','achievements','reviews','Fikrini bölüş','Tamamlanmış alışlarına təsdiqlənən məhsul rəyləri yaz.','star',5,40,7),
 ('ambassador','achievements','referrals','Dostluq elçisi','Dəvət etdiyin dostlar hesablarını təsdiqləsin.','users',5,100,8),
 ('loyal','achievements','streak','Sadiq istifadəçi','Ardıcıl günlərdə hesabına daxil ol.','calendar-check',7,50,9),
 ('task-master','achievements','tasks','Tapşırıq ustası','Gündəlik əsas tapşırıqları tamamla.','list-checks',100,150,10);

CREATE TABLE reward_activity (
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('login','likes','views')),
  day date NOT NULL,
  subject text NOT NULL,
  PRIMARY KEY (customer_id, kind, day, subject)
);
CREATE INDEX reward_activity_distinct ON reward_activity(customer_id, kind, subject);

CREATE TABLE bonus_terms_acceptances (
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  version text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, version)
);
CREATE TABLE reward_invite_codes (
  customer_id uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE DEFAULT left(replace(gen_random_uuid()::text,'-',''),24)
);
ALTER TABLE google_login_states ADD COLUMN reward_invite text;
CREATE TABLE reward_referrals (
  invitee_id uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  inviter_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  blocked_reason text,
  CHECK (invitee_id <> inviter_id)
);
CREATE INDEX reward_referrals_inviter ON reward_referrals(inviter_id,created_at DESC);
CREATE TABLE reward_referral_tokens (
  digest text PRIMARY KEY,
  invitee_id uuid NOT NULL UNIQUE REFERENCES reward_referrals(invitee_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE reward_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  definition_id text NOT NULL REFERENCES reward_definitions(id),
  group_key text NOT NULL,
  signal text NOT NULL,
  target integer NOT NULL,
  requirements jsonb NOT NULL DEFAULT '[]',
  scope text NOT NULL,
  points integer NOT NULL CHECK (points > 0),
  ledger_id uuid NOT NULL REFERENCES bonus_ledger(id) UNIQUE,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE(customer_id,definition_id,scope)
);
CREATE INDEX reward_claims_customer_date ON reward_claims(customer_id,claimed_at DESC);
CREATE INDEX reward_claims_referral ON reward_claims(scope) WHERE group_key='referrals';
CREATE TABLE reward_reconcile_queue (
  customer_id uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  queued_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION digione_reward_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.customer_id IS NOT NULL THEN
    INSERT INTO reward_activity(customer_id,kind,day,subject)
    VALUES(NEW.customer_id,'login',(NEW.created_at AT TIME ZONE 'Asia/Baku')::date,'')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reward_session AFTER INSERT ON sessions FOR EACH ROW EXECUTE FUNCTION digione_reward_session();

CREATE FUNCTION digione_reward_visit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.last_seen_at IS NOT NULL AND
    (NEW.last_seen_at AT TIME ZONE 'Asia/Baku')::date IS DISTINCT FROM
    (OLD.last_seen_at AT TIME ZONE 'Asia/Baku')::date THEN
    INSERT INTO reward_activity(customer_id,kind,day,subject)
    VALUES(NEW.id,'login',(NEW.last_seen_at AT TIME ZONE 'Asia/Baku')::date,'')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reward_visit AFTER UPDATE OF last_seen_at ON customers
FOR EACH ROW EXECUTE FUNCTION digione_reward_visit();

CREATE FUNCTION digione_reward_favorite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM entities WHERE collection='products' AND id=NEW.product_id
    AND deleted_at IS NULL AND data->>'isSample' IS DISTINCT FROM 'true') THEN
    INSERT INTO reward_activity(customer_id,kind,day,subject)
    VALUES(NEW.customer_id,'likes',(NEW.created_at AT TIME ZONE 'Asia/Baku')::date,NEW.product_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reward_favorite AFTER INSERT ON customer_favorites FOR EACH ROW EXECUTE FUNCTION digione_reward_favorite();

INSERT INTO reward_activity(customer_id,kind,day,subject)
SELECT customer_id,'login',(created_at AT TIME ZONE 'Asia/Baku')::date,''
FROM sessions WHERE customer_id IS NOT NULL ON CONFLICT DO NOTHING;
INSERT INTO reward_activity(customer_id,kind,day,subject)
SELECT f.customer_id,'likes',(f.created_at AT TIME ZONE 'Asia/Baku')::date,f.product_id
FROM customer_favorites f JOIN entities e ON e.collection='products' AND e.id=f.product_id
WHERE e.deleted_at IS NULL AND e.data->>'isSample' IS DISTINCT FROM 'true'
ON CONFLICT DO NOTHING;

CREATE FUNCTION digione_queue_order_reward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.status, NEW.payment_status) IS DISTINCT FROM (OLD.status, OLD.payment_status)
    AND (NEW.status IN ('completed','refunded','cancelled') OR OLD.status='completed') THEN
    INSERT INTO reward_reconcile_queue(customer_id) VALUES(NEW.customer_id)
    ON CONFLICT(customer_id) DO UPDATE SET queued_at=now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reward_order AFTER UPDATE OF status,payment_status ON orders
FOR EACH ROW EXECUTE FUNCTION digione_queue_order_reward();

CREATE FUNCTION digione_queue_review_reward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.collection='reviews' AND NEW.data->>'customerId' ~ '^[0-9a-fA-F-]{36}$'
    AND NEW.data#>>'{purchaseVerification,source}'='server'
    AND (NEW.data->>'status' IS DISTINCT FROM OLD.data->>'status'
      OR NEW.data->>'active' IS DISTINCT FROM OLD.data->>'active'
      OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at) THEN
    INSERT INTO reward_reconcile_queue(customer_id)
    SELECT id FROM customers WHERE id::text=NEW.data->>'customerId'
    ON CONFLICT(customer_id) DO UPDATE SET queued_at=now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reward_review AFTER UPDATE OF data,deleted_at ON entities
FOR EACH ROW WHEN (NEW.collection='reviews') EXECUTE FUNCTION digione_queue_review_reward();
