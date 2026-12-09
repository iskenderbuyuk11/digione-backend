-- Disabled by default through existing settings. Preserve the existing maintenance state.
INSERT INTO entities(collection,id,data) VALUES('developer-access','main','{"version":0,"entries":[]}'::jsonb) ON CONFLICT DO NOTHING;
