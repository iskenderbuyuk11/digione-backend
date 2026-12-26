-- Give category-created shelves a real Home Builder row and an independent position.
CREATE FUNCTION ensure_category_home_section(cat_id text, cat jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  slot integer;
  all_position integer;
BEGIN
  IF EXISTS (SELECT 1 FROM entities WHERE collection='home' AND deleted_at IS NULL
             AND data->>'kind'='shelf' AND data->>'categoryId'=cat_id) THEN
    RETURN;
  END IF;
  SELECT position INTO all_position FROM entities
    WHERE collection='home' AND id='all' AND deleted_at IS NULL;
  SELECT coalesce(max(position) + 1, 0) INTO slot FROM entities
    WHERE collection='home' AND deleted_at IS NULL
      AND (all_position IS NULL OR position < all_position);
  IF all_position IS NOT NULL AND slot >= all_position THEN
    UPDATE entities SET position=position+10,
      data=jsonb_set(data,'{order}',to_jsonb(position+10)),version=version+1,updated_at=now()
      WHERE collection='home' AND deleted_at IS NULL AND position>=all_position;
  END IF;
  INSERT INTO entities(collection,id,position,data)
  VALUES ('home', gen_random_uuid()::text, slot, jsonb_build_object(
    'kind','shelf', 'categoryId',cat_id, 'title',cat->>'name', 'order',slot,
    'active',true, 'original',false, 'fromCategory',true,
    'count',COALESCE(cat->'count','6'::jsonb),
    'productIds',COALESCE(cat->'productIds','[]'::jsonb)));
END;
$$;

CREATE FUNCTION sync_category_home_section() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  enabled boolean;
  patch jsonb := '{}'::jsonb;
  field text;
BEGIN
  IF NEW.collection='home' THEN
    -- A deleted shelf must not come back through the storefront fallback.
    IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND OLD.data->>'kind'='shelf'
       AND NOT EXISTS (SELECT 1 FROM entities WHERE collection='home' AND deleted_at IS NULL
                       AND data->>'kind'='shelf' AND data->>'categoryId'=OLD.data->>'categoryId') THEN
      UPDATE entities SET data=jsonb_set(data,'{showSection}','false'),version=version+1,updated_at=now()
        WHERE collection='categories' AND id=OLD.data->>'categoryId' AND data->>'showSection'='true';
    END IF;
    RETURN NEW;
  END IF;
  enabled := NEW.deleted_at IS NULL AND NEW.data->>'showSection'='true'
             AND (NEW.data->>'active') IS DISTINCT FROM 'false';
  IF enabled THEN
    PERFORM ensure_category_home_section(NEW.id, NEW.data);
  END IF;
  IF TG_OP='UPDATE' THEN
    -- Keep manual shelves and the administrator's ordering untouched.
    IF OLD.data->'showSection' IS DISTINCT FROM NEW.data->'showSection'
       OR OLD.data->'active' IS DISTINCT FROM NEW.data->'active'
       OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at THEN
      patch := jsonb_build_object('active',coalesce(enabled,false));
    END IF;
    IF OLD.data->'name' IS DISTINCT FROM NEW.data->'name' THEN
      patch := patch || jsonb_build_object('title',NEW.data->>'name');
    END IF;
    FOREACH field IN ARRAY ARRAY['count','productIds'] LOOP
      IF NEW.data ? field AND OLD.data->field IS DISTINCT FROM NEW.data->field THEN
        patch := patch || jsonb_build_object(field,NEW.data->field);
      END IF;
    END LOOP;
    IF patch = '{}'::jsonb THEN RETURN NEW; END IF;
    UPDATE entities h SET data=h.data || patch,version=h.version+1,updated_at=now()
    WHERE h.collection='home' AND h.deleted_at IS NULL AND h.data->>'kind'='shelf'
      AND h.data->>'fromCategory'='true' AND h.data->>'categoryId'=NEW.id
      AND h.data IS DISTINCT FROM (h.data || patch);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER category_home_section AFTER INSERT OR UPDATE OF data,deleted_at ON entities
  FOR EACH ROW WHEN (NEW.collection='categories') EXECUTE FUNCTION sync_category_home_section();
CREATE TRIGGER home_section_deleted AFTER UPDATE OF deleted_at ON entities
  FOR EACH ROW WHEN (NEW.collection='home' AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION sync_category_home_section();

SELECT ensure_category_home_section(id,data) FROM entities
WHERE collection='categories' AND deleted_at IS NULL AND data->>'showSection'='true'
  AND data->>'active' IS DISTINCT FROM 'false'
ORDER BY position,id;
