-- Replay protection for signed staff-only IPC. No LIVE order or payment state is changed.
CREATE TABLE sandbox_telegram_bridge_calls (
  request_id text PRIMARY KEY,
  payload_hash text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
