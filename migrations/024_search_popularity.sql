-- Aggregate catalog selections only. No raw queries, customer IDs or IPs are stored.
CREATE TABLE IF NOT EXISTS catalog_search_popularity (
  product_id text NOT NULL,
  day date NOT NULL,
  searches integer NOT NULL DEFAULT 1 CHECK(searches BETWEEN 1 AND 100000000),
  PRIMARY KEY(product_id,day)
);
CREATE INDEX IF NOT EXISTS catalog_search_popularity_day ON catalog_search_popularity(day);
