CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Fold Azerbaijani uppercase letters even on databases initialized with the C locale.
CREATE FUNCTION admin_search_text(value text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN lower(translate(value, 'ƏĞİÖŞÜÇIı', 'əğiöşüçii'));

CREATE INDEX IF NOT EXISTS admin_product_options_name_idx
  ON entities USING gin (admin_search_text(data->>'name') gin_trgm_ops)
  WHERE collection='products' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS admin_product_options_position_idx
  ON entities (position, id)
  WHERE collection='products' AND deleted_at IS NULL;
