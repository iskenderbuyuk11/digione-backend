CREATE TABLE IF NOT EXISTS customer_game_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  game text NOT NULL CHECK (game IN ('pubg-mobile','free-fire','mobile-legends','genshin-impact')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  player_id text NOT NULL CHECK (length(player_id) BETWEEN 5 AND 20),
  server_id text NOT NULL DEFAULT '' CHECK (length(server_id) <= 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id,game,player_id,server_id)
);
CREATE INDEX IF NOT EXISTS customer_game_accounts_owner ON customer_game_accounts(customer_id,game);
CREATE INDEX IF NOT EXISTS orders_loyalty_paid_completed ON orders(customer_id) INCLUDE(total_cents) WHERE status='completed' AND payment_status='paid';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_bonus_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (loyalty_bonus_percent BETWEEN 0 AND 100);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS loyalty_discount_cents integer NOT NULL DEFAULT 0 CHECK (loyalty_discount_cents >= 0);
UPDATE entities SET data='{"premiumThreshold":100,"eliteThreshold":500,"vipThreshold":1500,"standardBonusPercent":0,"premiumBonusPercent":0,"eliteBonusPercent":0,"vipBonusPercent":0,"standardDiscountPercent":0,"premiumDiscountPercent":0,"eliteDiscountPercent":0,"vipDiscountPercent":0}'::jsonb || data,updated_at=now(),version=version+1 WHERE collection='bonus' AND id='main';
