-- Preserve legacy uploads and promote the first configured song into the single CMS slot.
UPDATE entities
SET data = data || jsonb_build_object(
  'superTrack', coalesce(nullif(data->>'mediumTrack', ''), data->>'badTrack'),
  'superTitle', coalesce(CASE WHEN nullif(data->>'mediumTrack', '') IS NOT NULL
    THEN data->>'mediumTitle' ELSE data->>'badTitle' END, '')
), version = version + 1, updated_at = now()
WHERE collection = 'mood' AND id = 'main'
  AND nullif(data->>'superTrack', '') IS NULL
  AND coalesce(nullif(data->>'mediumTrack', ''), nullif(data->>'badTrack', '')) IS NOT NULL;
