CREATE TABLE lucky_spins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  request_id uuid NOT NULL,
  spin_day date NOT NULL,
  prize_key text NOT NULL,
  prize jsonb NOT NULL,
  bonus_points integer NOT NULL DEFAULT 0 CHECK(bonus_points >= 0),
  coupon_code text NOT NULL DEFAULT '',
  coupon_id text,
  coupon_expires_at timestamptz,
  claim_status text NOT NULL DEFAULT 'none' CHECK(claim_status IN ('none','unclaimed','requested')),
  player_id text,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id,spin_day),
  UNIQUE(customer_id,request_id),
  CHECK((claim_status='requested') = (claimed_at IS NOT NULL AND player_id IS NOT NULL))
);
CREATE INDEX lucky_spins_customer_date ON lucky_spins(customer_id,created_at DESC);
