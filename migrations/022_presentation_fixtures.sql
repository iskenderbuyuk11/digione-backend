-- Tag only untouched bundled presentation fixtures; preserve edited content and all commerce records.
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='news' AND id='steam-endirimleri' AND data->>'title'='Steam endirimləri başladı!' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='news' AND id='pubg-yeni-movsum' AND data->>'title'='PUBG Mobile yeni mövsüm yenilikləri.' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='news' AND id='suni-intellekt-yenilikleri' AND data->>'title'='Süni intellekt dünyasında son yeniliklər.' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='banners' AND id='gaming' AND data->>'title'='Oyunun səviyyəsini yüksəlt.' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='banners' AND id='battle' AND data->>'title'='Qələbəyə bir addım daha yaxın.' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='banners' AND id='gifts' AND data->>'title'='Bir kart. Saysız imkan.' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='banners' AND id='subscriptions' AND data->>'title'='Sevdiyin ritmi tap.' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=data||'{"isSample":true}'::jsonb WHERE collection='banners' AND id='offers' AND data->>'title'='Daha çox imkan səni gözləyir.' AND version=1 AND NOT data ? 'isSample';
UPDATE entities SET data=jsonb_set(data,'{brandColor}','"#FFD600"'::jsonb) WHERE collection='settings' AND id='main' AND lower(data->>'brandColor')='#f6cf32';
