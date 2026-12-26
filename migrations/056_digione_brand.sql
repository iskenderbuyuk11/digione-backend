-- Retire only the previous Digione artwork. Keep newer admin uploads intact.
WITH previous(field, filename) AS (
  VALUES
    ('logo', '3ed27906-9be6-4d59-866f-a5c47997e98d.webp'),
    ('logoLight', 'f1d4a03c-68e6-4d30-a577-cab47eaf1cdd.webp'),
    ('logoDark', 'f42c521e-920d-40f1-9dbb-926914480e4d.webp'),
    ('favicon', 'a9401faf-4f14-432b-9535-58530d7b61e4.webp'),
    ('seoImage', '9d4a3a44-a163-48bc-b764-b91a3621ecd4.webp')
), matched AS (
  SELECT e.collection, e.id, array_agg(p.field) AS fields
  FROM entities e
  JOIN previous p ON right(e.data ->> p.field, length(p.filename)) = p.filename
  WHERE e.collection IN ('settings','header') AND e.deleted_at IS NULL
  GROUP BY e.collection, e.id
)
UPDATE entities AS e
SET data = e.data - m.fields, version = e.version + 1, updated_at = now()
FROM matched m
WHERE e.collection = m.collection AND e.id = m.id;
