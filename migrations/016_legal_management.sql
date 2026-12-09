CREATE TABLE company_legal_settings (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), data jsonb NOT NULL DEFAULT '{}',
 enforcement_enabled boolean NOT NULL DEFAULT false, cookie_version integer NOT NULL DEFAULT 1,
 wheel_review jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO company_legal_settings(id) VALUES(true);
CREATE TABLE legal_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text UNIQUE NOT NULL CHECK(slug ~ '^[a-z0-9][a-z0-9-]{1,79}$'),
 title text NOT NULL, summary text NOT NULL, category text NOT NULL, is_contract boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE legal_document_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), document_id uuid NOT NULL REFERENCES legal_documents(id),
 version text NOT NULL CHECK(version ~ '^[0-9]+\.[0-9]+(\.[0-9]+)?$'), title text NOT NULL, summary text NOT NULL,
 body_html text NOT NULL, content_hash text NOT NULL CHECK(length(content_hash)=64),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','review','reviewed','published')),
 change_summary text NOT NULL DEFAULT '', requires_reaccept boolean NOT NULL DEFAULT true,
 effective_at timestamptz, published_at timestamptz, reviewed_at timestamptz, reviewer_name text,
 review_reference text, created_by uuid, published_by uuid, company_snapshot jsonb, campaign_snapshot jsonb,
 sources jsonb NOT NULL DEFAULT '[]', attachment bytea, attachment_name text, attachment_hash text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(document_id,version), CHECK(status<>'published' OR (effective_at IS NOT NULL AND published_at IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX legal_current ON legal_document_versions(document_id,effective_at DESC) WHERE status='published';
CREATE TABLE legal_acceptance_requirements (
 context text NOT NULL, document_slug text NOT NULL REFERENCES legal_documents(slug),
 kind text NOT NULL CHECK(kind IN ('contract','acknowledgement','consent')), group_key text NOT NULL,
 per_operation boolean NOT NULL DEFAULT false, PRIMARY KEY(context,document_slug)
);
CREATE TABLE legal_acceptances (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_type text NOT NULL CHECK(actor_type IN ('customer','streamer','visitor')),
 actor_id text NOT NULL, document_id uuid NOT NULL REFERENCES legal_documents(id), version_id uuid NOT NULL REFERENCES legal_document_versions(id),
 version text NOT NULL, content_hash text NOT NULL, accepted_at timestamptz NOT NULL DEFAULT now(),
 context text NOT NULL, kind text NOT NULL, page text NOT NULL, operation_id text,
 evidence jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX legal_acceptance_lookup ON legal_acceptances(actor_type,actor_id,document_id,version_id);
CREATE INDEX legal_acceptance_order ON legal_acceptances(operation_id) WHERE operation_id IS NOT NULL;
CREATE TABLE cookie_consents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), visitor_id text NOT NULL, customer_id uuid,
 version integer NOT NULL, necessary boolean NOT NULL DEFAULT true CHECK(necessary), functional boolean NOT NULL,
 analytics boolean NOT NULL, marketing boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cookie_consent_visitor ON cookie_consents(visitor_id,created_at DESC);
CREATE TABLE legal_audit_logs (
 id bigserial PRIMARY KEY, actor_id text, action text NOT NULL, target text, detail jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE legal_marketing_preferences (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, allowed boolean NOT NULL,
 notice_version_id uuid REFERENCES legal_document_versions(id), notice_hash text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX legal_marketing_customer ON legal_marketing_preferences(customer_id,created_at DESC);
CREATE TABLE legal_rights_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('access','rectification','erasure','objection')),
 message text NOT NULL, status text NOT NULL DEFAULT 'received' CHECK(status IN ('received','verifying','processing','completed','declined')),
 response text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE legal_notification_jobs (
 id bigserial PRIMARY KEY, event_key text UNIQUE NOT NULL, customer_id uuid, streamer_id uuid, version_id uuid REFERENCES legal_document_versions(id),
 kind text NOT NULL, payload jsonb NOT NULL DEFAULT '{}', status text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
 not_before timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz
);
ALTER TABLE google_login_states ADD COLUMN legal_proof jsonb NOT NULL DEFAULT '{}';
CREATE FUNCTION legal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Legal evidence is append-only' USING ERRCODE='23514'; END $$;
CREATE TRIGGER legal_acceptance_immutable BEFORE UPDATE OR DELETE ON legal_acceptances FOR EACH ROW EXECUTE FUNCTION legal_immutable();
CREATE TRIGGER legal_audit_immutable BEFORE UPDATE OR DELETE ON legal_audit_logs FOR EACH ROW EXECUTE FUNCTION legal_immutable();
CREATE TRIGGER legal_cookie_immutable BEFORE UPDATE OR DELETE ON cookie_consents FOR EACH ROW EXECUTE FUNCTION legal_immutable();
CREATE TRIGGER legal_marketing_immutable BEFORE UPDATE OR DELETE ON legal_marketing_preferences FOR EACH ROW EXECUTE FUNCTION legal_immutable();
CREATE FUNCTION legal_published_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF OLD.status='published' THEN RAISE EXCEPTION 'Published legal versions are immutable' USING ERRCODE='23514'; END IF; RETURN COALESCE(NEW,OLD); END $$;
CREATE TRIGGER legal_version_immutable BEFORE UPDATE OR DELETE ON legal_document_versions FOR EACH ROW EXECUTE FUNCTION legal_published_immutable();
