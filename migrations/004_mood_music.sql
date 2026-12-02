INSERT INTO entities(collection,id,data) VALUES('mood','main','{"enabled":true,"volume":30,"superTitle":"","superTrack":"","mediumTitle":"","mediumTrack":"","badTitle":"","badTrack":""}') ON CONFLICT DO NOTHING;
UPDATE roles SET permissions=jsonb_set(permissions,'{mood}','["read","create","update","delete"]'::jsonb) WHERE id IN ('administrator','content_manager') AND NOT permissions ? 'mood';
