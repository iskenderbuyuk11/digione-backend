-- Preserve every existing spin and ledger entry; close participation for the 2.1 preparation phase.
UPDATE entities SET data=data||'{"enabled":false,"status":"coming_soon"}'::jsonb,
  version=version+1,updated_at=now() WHERE collection='wheel' AND id='main';
ALTER TABLE lucky_spins ADD COLUMN IF NOT EXISTS campaign_version integer;
CREATE INDEX IF NOT EXISTS lucky_spins_history_filter ON lucky_spins(prize_key,created_at DESC);
-- Only replace the original prototype sector palette; preserve custom admin colors.
UPDATE entities e SET data=jsonb_set(data,'{prizes}',(
 SELECT jsonb_agg(CASE WHEN p->>'color' IN ('#3d3559','#343d57','#7656ad','#365f9f','#6e448e','#386c86','#80602f','#5b539f','#354d68')
 THEN p||jsonb_build_object('color',CASE WHEN ordinal%2=1 THEN '#ffd600' ELSE '#181818' END) ELSE p END ORDER BY ordinal)
 FROM jsonb_array_elements(e.data->'prizes') WITH ORDINALITY AS a(p,ordinal)
)) WHERE collection='wheel' AND id='main' AND jsonb_array_length(coalesce(data->'prizes','[]'::jsonb))>0;
