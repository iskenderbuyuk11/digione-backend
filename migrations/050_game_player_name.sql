ALTER TABLE customer_game_accounts
  ADD COLUMN IF NOT EXISTS player_name text NOT NULL DEFAULT ''
  CHECK (length(player_name) <= 80);
