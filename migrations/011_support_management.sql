INSERT INTO entities(collection,id,data) VALUES('live-support','main','{"enabled":true,"aiEnabled":true,"operatorsEnabled":true,"welcome":"Salam! Digione dəstəyinə xoş gəldiniz. Sizə necə kömək edə bilərik?","offlineMessage":"Hazırda boş operator yoxdur. Müraciətiniz növbədə saxlanılır.","hoursEnabled":false,"opensAt":"09:00","closesAt":"21:00"}') ON CONFLICT DO NOTHING;

ALTER TABLE administrators ADD COLUMN support_only boolean NOT NULL DEFAULT false;
ALTER TABLE administrators ADD COLUMN google_subject text UNIQUE;
ALTER TABLE administrators ADD COLUMN deleted_at timestamptz;
INSERT INTO roles(id,name,permissions,protected) VALUES('support_operator','Dəstək operatoru','{"support":["read","create","update"]}',true) ON CONFLICT DO NOTHING;

ALTER TABLE support_sessions ADD COLUMN google_verified boolean NOT NULL DEFAULT false;
CREATE TABLE support_google_states (
 state_hash text PRIMARY KEY, browser_hash text NOT NULL, admin_id uuid NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
 verifier_encrypted text NOT NULL, nonce_hash text NOT NULL, password_digest text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX support_google_expiry ON support_google_states(expires_at);

ALTER TABLE customers ADD COLUMN last_seen_at timestamptz;

UPDATE administrators SET support_only=true WHERE role_id IN ('support_agent','support_operator');
CREATE FUNCTION enforce_support_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.role_id IN ('support_agent','support_operator') THEN NEW.support_only=true; END IF;
 RETURN NEW;
END$$;
CREATE TRIGGER administrators_support_scope BEFORE INSERT OR UPDATE ON administrators FOR EACH ROW EXECUTE FUNCTION enforce_support_only();
DELETE FROM sessions WHERE admin_id IN (SELECT id FROM administrators WHERE support_only);
