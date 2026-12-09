CREATE TABLE chat_visitors (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), token_hash text UNIQUE NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '90 days', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE support_sessions (
 token_hash text PRIMARY KEY, admin_id uuid NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '8 hours', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE support_operators (
 admin_id uuid PRIMARY KEY REFERENCES administrators(id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'offline' CHECK(status IN ('online','busy','offline')),
 last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE chat_conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid REFERENCES customers(id), visitor_id uuid REFERENCES chat_visitors(id),
 status text NOT NULL DEFAULT 'ai' CHECK(status IN ('ai','waiting','active','closed')),
 assigned_to uuid REFERENCES administrators(id), ai_generation integer NOT NULL DEFAULT 0,
 customer_read_seq bigint NOT NULL DEFAULT 0, operator_read_seq bigint NOT NULL DEFAULT 0,
 customer_seen_at timestamptz, waiting_at timestamptz, accepted_at timestamptz, closed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((customer_id IS NOT NULL)::int+(visitor_id IS NOT NULL)::int=1),
 CHECK(status<>'active' OR assigned_to IS NOT NULL)
);
CREATE UNIQUE INDEX chat_one_customer_open ON chat_conversations(customer_id) WHERE status<>'closed';
CREATE UNIQUE INDEX chat_one_visitor_open ON chat_conversations(visitor_id) WHERE status<>'closed';
CREATE INDEX chat_queue ON chat_conversations(status,updated_at DESC);
CREATE INDEX chat_customer_history ON chat_conversations(customer_id,created_at DESC);
CREATE TABLE chat_messages (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
 conversation_id uuid NOT NULL REFERENCES chat_conversations(id),
 sender text NOT NULL CHECK(sender IN ('customer','operator','ai','system')),
 operator_id uuid REFERENCES administrators(id), body text NOT NULL DEFAULT '' CHECK(length(body)<=6000),
 nonce uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(conversation_id,sender,nonce)
);
CREATE INDEX chat_message_history ON chat_messages(conversation_id,seq);
CREATE TABLE chat_files (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES chat_conversations(id),
 message_seq bigint REFERENCES chat_messages(seq), storage_name text UNIQUE NOT NULL,
 name text NOT NULL, mime text NOT NULL, bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 5242880),
 owner_kind text NOT NULL CHECK(owner_kind IN ('customer','visitor','operator')), owner_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_file_conversation ON chat_files(conversation_id);
CREATE TABLE chat_notes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES chat_conversations(id),
 operator_id uuid NOT NULL REFERENCES administrators(id), body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE chat_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES chat_conversations(id),
 operator_id uuid REFERENCES administrators(id), action text NOT NULL, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE chat_ai_jobs (
 message_seq bigint PRIMARY KEY REFERENCES chat_messages(seq), conversation_id uuid NOT NULL REFERENCES chat_conversations(id),
 generation integer NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','done')),
 lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_ai_pending ON chat_ai_jobs(status,lease_until);
