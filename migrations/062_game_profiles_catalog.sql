ALTER TABLE customer_game_accounts
  DROP CONSTRAINT customer_game_accounts_game_check,
  DROP CONSTRAINT customer_game_accounts_player_id_check,
  ADD CHECK (length(game) BETWEEN 1 AND 100),
  ADD CHECK (length(player_id) BETWEEN 1 AND 100);
