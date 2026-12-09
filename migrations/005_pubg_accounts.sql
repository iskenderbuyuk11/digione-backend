ALTER TABLE order_items ADD COLUMN IF NOT EXISTS game_account jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION ensure_pubg_categories() RETURNS void LANGUAGE plpgsql AS $$
DECLARE parent_record record; section record;
BEGIN
  FOR parent_record IN SELECT id,data FROM entities WHERE collection='categories' AND deleted_at IS NULL AND coalesce(data->>'parentId','')='' AND (data->>'game'='pubg-mobile' OR regexp_replace(lower(coalesce(data->>'name','')),'[^a-z0-9]','','g') IN ('pubgmobile','pubgm') OR id IN ('pubg','pubg-mobile')) LOOP
    UPDATE entities SET data=data||'{"game":"pubg-mobile"}'::jsonb,updated_at=now(),version=version+1 WHERE collection='categories' AND id=parent_record.id AND data->>'game' IS DISTINCT FROM 'pubg-mobile';
    FOR section IN SELECT * FROM (VALUES ('id-yukleme','ID YÜKLƏMƏ',10),('abunelikler','ABUNƏLİKLƏR',20),('epin','EPIN',30),('wow-coin','WOW COIN',40)) AS sections(slug,title,sort_order) LOOP
      INSERT INTO entities(collection,id,data,position) VALUES('categories',parent_record.id||'-'||section.slug,jsonb_build_object('name',section.title,'parentId',parent_record.id,'game','pubg-mobile','pubgSection',section.slug,'logo',coalesce(parent_record.data->>'logo',''),'active',true,'showSection',false,'order',section.sort_order),section.sort_order) ON CONFLICT DO NOTHING;
    END LOOP;
    UPDATE entities SET data=jsonb_set(data,'{categoryId}',to_jsonb(parent_record.id||'-id-yukleme')),updated_at=now(),version=version+1 WHERE collection='products' AND deleted_at IS NULL AND data->>'categoryId'=parent_record.id;
  END LOOP;
END $$;
SELECT ensure_pubg_categories();
