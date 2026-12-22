-- Keep name as the display name for registration, orders and legacy clients.
-- NULL parts are split on read until the customer saves their preferred spelling.
ALTER TABLE customers
  ADD COLUMN first_name text,
  ADD COLUMN last_name text,
  ADD COLUMN avatar_frame text NOT NULL DEFAULT 'none'
    CHECK (avatar_frame IN ('none', 'strike', 'orbit', 'pixel', 'royal'));
