-- Match individual catalog products, leaving special offers and galleries intact.
WITH artwork(name, file_name) AS (
  VALUES
    ('Brawl Stars 30 Elmas',   '30-elmas.webp'),
    ('Brawl Stars 80 Elmas',   '80-elmas.webp'),
    ('Brawl Stars 170 Elmas',  '170-elmas.webp'),
    ('Brawl Stars 360 Elmas',  '360-elmas.webp'),
    ('Brawl Stars 950 Elmas',  '950-elmas.webp'),
    ('Brawl Stars 2000 Elmas', '2000-elmas.webp'),
    ('Brawl Stars Pass',       'brawl-pass.webp'),
    ('Brawl Stars Pass Plus',  'brawl-pass-plus.webp'),
    ('Brawl Stars Pro Pass',   'pro-pass.webp')
)
UPDATE entities AS p
SET data = jsonb_set(p.data, '{image}', to_jsonb('/assets/images/products/brawl-stars/' || a.file_name)),
    version = p.version + 1,
    updated_at = now()
FROM artwork AS a
WHERE p.collection = 'products'
  AND p.deleted_at IS NULL
  AND p.data->>'name' = a.name
  AND p.data->>'image' IS DISTINCT FROM '/assets/images/products/brawl-stars/' || a.file_name;
