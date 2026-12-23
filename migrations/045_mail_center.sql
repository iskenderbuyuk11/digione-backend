-- Keep the actual cashback component separate from the aggregate award.
-- Historical rows have no reliable breakdown.
ALTER TABLE bonus_ledger ADD COLUMN cashback_points int CHECK(cashback_points BETWEEN 0 AND amount);
CREATE TABLE mail_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  automatic boolean NOT NULL DEFAULT true, campaigns boolean NOT NULL DEFAULT true,
  sender_name text NOT NULL DEFAULT 'DIGIONE', sender_email text NOT NULL DEFAULT '',
  reply_to text NOT NULL DEFAULT '', per_minute int NOT NULL DEFAULT 30 CHECK(per_minute BETWEEN 1 AND 600),
  per_day int NOT NULL DEFAULT 1000 CHECK(per_day BETWEEN 1 AND 100000)
);
INSERT INTO mail_settings DEFAULT VALUES;
CREATE TABLE mail_templates (
  id text PRIMARY KEY, name text NOT NULL, enabled boolean NOT NULL DEFAULT true,
  builtin boolean NOT NULL DEFAULT false, content jsonb NOT NULL
);
INSERT INTO mail_templates(id,name,builtin,content)
SELECT id,title,true,jsonb_build_object('subject',subject,'html','<p>Salam, {{customer_name}}!</p><p>'||message||'</p>')
FROM (VALUES
 ('credit','Balans artırıldı','Balansınıza {{payment_amount}} əlavə edildi','Vəsait hesabınıza köçürüldü. Yeni balansınız {{balance}} təşkil edir.'),
 ('debit','Balansdan çıxarış','Balansınızdan {{payment_amount}} çıxıldı','Əməliyyatdan sonra balansınız {{balance}} təşkil edir.'),
 ('paid','Ödəniş uğurludur','Ödəniş təsdiqləndi · {{order_id}}','{{payment_method}} ilə {{payment_amount}} məbləğində ödənişiniz qeydə alındı. Qəbziniz məktuba əlavə edilib.'),
 ('accepted','Sifariş qəbul edildi','Sifarişinizi aldıq · {{order_id}}','{{product_name}} üçün sifarişiniz qeydə alındı. Gedişatı hesabınızdan izləyə bilərsiniz.'),
 ('preparing','Sifariş hazırlanır','Sifarişiniz hazırlanır · {{order_id}}','{{product_name}} sifarişiniz üzərində işləyirik. Hazır olan kimi sizə xəbər verəcəyik.'),
 ('completed','Məhsul təhvil verildi','Sifarişiniz tamamlandı · {{order_id}}','{{product_name}} uğurla təhvil verildi. Məhsulun məlumatlarına hesabınızdan baxa bilərsiniz.'),
 ('cancelled','Sifariş ləğv edildi','Sifariş ləğv edildi · {{order_id}}','{{order_id}} nömrəli sifarişiniz ləğv olundu. Suallarınız varsa, komandamız sizə kömək edə bilər.'),
 ('refunded','Ödəniş geri qaytarıldı','Geri ödəniş · {{order_id}}','{{payment_amount}} məbləğində geri ödəniş qeydə alındı.'),
 ('bonus','Mükafat qazandınız','Yeni mükafatınız var','Təbrik edirik! Qazandığınız mükafat — {{bonus}}. Ətraflı məlumat hesabınızdadır.')
) t(id,title,subject,message);

CREATE TABLE mail_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL,
  filename text NOT NULL, mime text NOT NULL, bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mail_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL,
  request_id uuid, draft boolean NOT NULL DEFAULT true, content jsonb NOT NULL,
  audience jsonb NOT NULL, category text NOT NULL CHECK(category IN ('campaign','service','test')),
  due_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_id,request_id)
);
ALTER TABLE email_outbox
  ADD COLUMN kind text NOT NULL DEFAULT 'legacy',
  ADD COLUMN event_key text UNIQUE,
  ADD COLUMN customer_id uuid, ADD COLUMN customer_name text,
  ADD COLUMN actor_id uuid, ADD COLUMN actor_name text, ADD COLUMN order_id uuid,
  ADD COLUMN campaign_id uuid REFERENCES mail_campaigns,
  ADD COLUMN payload jsonb, ADD COLUMN due_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN claimed_at timestamptz, ADD COLUMN lease uuid,
  ADD COLUMN sequence_no bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN is_test boolean NOT NULL DEFAULT false;
CREATE INDEX mail_due ON email_outbox((kind='campaign'),due_at,sequence_no) WHERE status='queued' AND kind<>'legacy';
CREATE INDEX mail_history ON email_outbox(created_at DESC,sequence_no DESC);
CREATE INDEX mail_results ON email_outbox(campaign_id);
CREATE TABLE mail_attempts (started_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX mail_attempt_time ON mail_attempts(started_at);

-- The latest explicit preference takes precedence over an older newsletter signup.
CREATE FUNCTION mail_consent(cid uuid, address text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT coalesce((SELECT allowed FROM (
    SELECT allowed,created_at FROM legal_marketing_preferences WHERE customer_id=cid
    UNION ALL SELECT true,confirmed_at FROM subscriptions WHERE email=lower(address) AND status='confirmed' AND confirmed_at IS NOT NULL
 ) p ORDER BY created_at DESC,allowed LIMIT 1),false)
$$;

-- Enqueue in the source transaction, without network I/O. Only committed events become visible.
CREATE FUNCTION mail_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event text; oid uuid; details jsonb := '{}'::jsonb; testing boolean := false;
BEGIN
  IF NEW.customer_id IS NULL THEN RETURN NEW; END IF;
  CASE TG_TABLE_NAME
    WHEN 'orders' THEN
      oid := NEW.id;
      testing := NEW.payment_method IN ('test','sandbox','demo');
      IF TG_OP='INSERT' THEN event := 'accepted';
      ELSIF NEW.payment_status IS DISTINCT FROM OLD.payment_status AND NEW.payment_status='paid' THEN event := 'paid';
      ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('preparing','completed','cancelled','refunded') THEN event := NEW.status;
      END IF;
      details := jsonb_build_object('status',NEW.status);
    WHEN 'customer_wallet_ledger' THEN
      event := CASE WHEN NEW.amount_cents>0 THEN 'credit' ELSE 'debit' END;
      oid := NEW.order_id;
      details := jsonb_build_object('amount',abs(NEW.amount_cents::bigint),'balance',NEW.balance_after_cents);
    WHEN 'bonus_ledger' THEN
      IF NEW.amount<=0 OR NEW.source_key LIKE 'release:%' OR NEW.source_key LIKE 'refund:%' THEN RETURN NEW; END IF;
      event := 'bonus'; oid := NEW.order_id;
      details := jsonb_build_object('reward',NEW.amount||' xal');
    WHEN 'family_bonus_ledger' THEN
      IF NEW.kind<>'earned' THEN RETURN NEW; END IF;
      event := 'bonus'; oid := NEW.order_id;
      details := jsonb_build_object('reward',NEW.amount||' ailə bonusu');
    WHEN 'lucky_spins' THEN
      IF NEW.bonus_points>0 OR NEW.prize->>'kind'='empty' THEN RETURN NEW; END IF;
      event := 'bonus'; details := jsonb_build_object('reward',NEW.prize->>'name');
    WHEN 'sandbox_payments' THEN
      event := 'paid'; testing := true; oid := NEW.id; details := '{"source":"sandbox"}';
    WHEN 'demo_orders' THEN
      event := 'accepted'; testing := true; oid := NEW.id; details := '{"source":"demo"}';
  END CASE;
  IF event IS NULL THEN RETURN NEW; END IF;
  IF oid IS NOT NULL AND NOT testing THEN
    testing := EXISTS(SELECT 1 FROM orders WHERE id=oid AND payment_method IN ('sandbox','test','demo'));
  END IF;
  INSERT INTO email_outbox(recipient,subject,body,kind,event_key,customer_id,customer_name,order_id,payload,is_test)
  SELECT c.email,t.content->>'subject',t.name,event,TG_TABLE_NAME||':'||NEW.id||':'||event,
    c.id,c.name,oid,details||jsonb_build_object('content',t.content),testing
  FROM customers c,mail_templates t,mail_settings s
  WHERE c.id=NEW.customer_id AND t.id=event AND t.enabled AND s.automatic
  ON CONFLICT(event_key) DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Mail event enqueue failed: % %',TG_TABLE_NAME,SQLSTATE;
  RETURN NEW;
END $$;

CREATE TRIGGER mail_orders AFTER INSERT OR UPDATE OF status,payment_status ON orders FOR EACH ROW EXECUTE FUNCTION mail_event();
CREATE TRIGGER mail_wallet AFTER INSERT ON customer_wallet_ledger FOR EACH ROW EXECUTE FUNCTION mail_event();
CREATE TRIGGER mail_bonus AFTER INSERT ON bonus_ledger FOR EACH ROW EXECUTE FUNCTION mail_event();
CREATE TRIGGER mail_family AFTER INSERT ON family_bonus_ledger FOR EACH ROW EXECUTE FUNCTION mail_event();
CREATE TRIGGER mail_wheel AFTER INSERT ON lucky_spins FOR EACH ROW EXECUTE FUNCTION mail_event();
CREATE TRIGGER mail_sandbox AFTER INSERT ON sandbox_payments FOR EACH ROW EXECUTE FUNCTION mail_event();
CREATE TRIGGER mail_demo AFTER INSERT ON demo_orders FOR EACH ROW EXECUTE FUNCTION mail_event();
