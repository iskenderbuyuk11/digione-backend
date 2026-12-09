ALTER TABLE sessions ADD COLUMN IF NOT EXISTS mfa_verified boolean NOT NULL DEFAULT false;
-- A positive historic cost snapshot is known; a default zero remains unknown.
UPDATE order_items SET cost_recorded=true WHERE cost_cents>0 AND NOT cost_recorded;
