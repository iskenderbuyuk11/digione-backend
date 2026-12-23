ALTER TABLE chat_conversations
  ADD COLUMN customer_delivered_seq bigint NOT NULL DEFAULT 0,
  ADD COLUMN operator_delivered_seq bigint NOT NULL DEFAULT 0,
  ADD COLUMN ai_read_seq bigint NOT NULL DEFAULT 0;
