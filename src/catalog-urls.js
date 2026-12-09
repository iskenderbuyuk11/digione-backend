import { slugify, productSlug, productFamily } from './catalog-core.js';
import { fail } from './db.js';

export const catalogCollection = c => ['categories','subcategories','products'].includes(c);
export const catalogLock = client => client.query("SELECT pg_advisory_xact_lock(hashtext('digione-catalog-urls'))");
export const legacyCategorySlug = c => {
  const base=slugify(c.slug||c.name||c.id),suffix='-'+String(c.id).slice(0,8);
  return base.endsWith(suffix)?base:base+suffix;
};
export function catalogPaths(categories,products=[]) {
  const map=new Map(categories.map(c=>[c.id,c])),paths=new Map();
  function category(id,seen=new Set()) {
    if(paths.has(id))return paths.get(id);
    const c=map.get(id);if(!c||seen.has(id))return null;
    seen.add(id);
    const parent=c.parentId?category(c.parentId,seen):'/category';
    if(!parent)return null;
    const url=parent+'/'+(c.slug||slugify(c.name)||'kateqoriya');paths.set(id,url);return url;
  }
  categories.forEach(c=>category(c.id));
  return {categories:paths,products:new Map(products.map(p=>[p.id,(category(p.categoryId)||'/category')+'/'+(p.slug||slugify(p.name)||'mehsul')]))};
}

// Called inside the migration/admin transaction. Historical paths remain reserved,
// so renaming a category cannot send an old customer link to a different product.
export async function syncCatalogUrls(client,{initial=false}={}) {
  await catalogLock(client);
  const rows=(await client.query("SELECT collection,id,data FROM entities WHERE collection IN ('categories','products') AND deleted_at IS NULL ORDER BY created_at,id")).rows;
  const categories=new Map(rows.filter(r=>r.collection==='categories').map(r=>[r.id,r])),done=new Map();
  const reservations=new Map((await client.query('SELECT path,collection,entity_id FROM catalog_urls')).rows.map(r=>[r.path,r.collection+':'+r.entity_id]));
  const owner=r=>r.collection+':'+r.id;
  async function reserve(route,r,strict=true) {
    if(!route||!/^\/(?:category|product)\/[a-z0-9/-]+$/.test(route))return false;
    const prior=reservations.get(route);
    if(prior&&prior!==owner(r)){if(strict)fail(409,'Bu URL artıq istifadə olunur. Başqa slug seçin.');return false;}
    if(!prior){await client.query('INSERT INTO catalog_urls(path,collection,entity_id) VALUES($1,$2,$3)',[route,r.collection,r.id]);reservations.set(route,owner(r));}
    return true;
  }
  if(initial)for(const r of rows){
    if(r.collection==='categories')await reserve('/category/'+legacyCategorySlug({...r.data,id:r.id}),r,false);
    else {
      await reserve('/product/'+productSlug({...r.data,id:r.id}),r,false);
      await reserve('/product/'+(productFamily({...r.data,id:r.id}).familySlug||''),r,false);
    }
  }
  async function save(r,parent) {
    const previous=r.data.slug;
    const generated=!previous||(initial&&previous.endsWith('-'+r.id));
    const base=generated?(slugify(r.data.name)|| (r.collection==='categories'?'kateqoriya':'mehsul')):(initial?slugify(previous)||slugify(r.data.name):previous);
    if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(base))fail(422,'Slug yalnız kiçik latın hərfləri, rəqəm və tiredən ibarət olmalıdır.');
    let slug=base,route=parent+'/'+slug,n=2;
    while(reservations.has(route)&&reservations.get(route)!==owner(r)){
      if(!initial&&!generated)fail(409,'Bu URL artıq istifadə olunur. Başqa slug seçin.');
      slug=base+'-'+n++;route=parent+'/'+slug;
    }
    await reserve(route,r);
    if(r.data.slug!==slug||r.data.catalogPath!==route){
      await client.query("UPDATE entities SET data=data||$3::jsonb,version=version+1,updated_at=now() WHERE collection=$1 AND id=$2",[r.collection,r.id,JSON.stringify({slug,catalogPath:route})]);
      Object.assign(r.data,{slug,catalogPath:route});
    }
    return route;
  }
  async function visit(r,seen=new Set()){
    if(done.has(r.id))return done.get(r.id);
    if(seen.has(r.id))fail(422,'Kateqoriya ağacında dövr yarana bilməz.');seen.add(r.id);
    const parent=r.data.parentId?categories.get(r.data.parentId):null;
    if(r.data.parentId&&!parent)return null;
    const parentPath=parent?await visit(parent,seen):'/category';
    if(!parentPath)return null;
    const route=await save(r,parentPath);done.set(r.id,route);return route;
  }
  for(const r of categories.values())await visit(r);
  for(const r of rows.filter(r=>r.collection==='products')){
    const parent=done.get(r.data.categoryId);if(parent)await save(r,parent);
  }
}
