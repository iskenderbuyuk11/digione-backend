-- Preserve canonical and historical paths without changing any product/category IDs.
CREATE TABLE catalog_urls (
  path text PRIMARY KEY CHECK (path ~ '^/(category|product)/[a-z0-9/-]+$'),
  collection text NOT NULL CHECK (collection IN ('categories','products')),
  entity_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX catalog_urls_entity ON catalog_urls(collection,entity_id);
