import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import '../env.js';
import supertest from 'supertest';
const db=new URL(process.env.TEST_DATABASE_URL);
assert.ok(['localhost','127.0.0.1'].includes(db.hostname)&&db.pathname.endsWith('_test'));
process.env.DATABASE_URL=db.href;process.env.NODE_ENV='test';
const {pool,transaction}=await import('../src/db.js');
const {migrate}=await import('../scripts/migrate.js'),{seed}=await import('../scripts/seed.js');
const {createApp}=await import('../src/app.js'),{hash}=await import('../src/security.js');
const {syncCatalogUrls,legacyCategorySlug}=await import('../src/catalog-urls.js');
const {publicData}=await import('../src/storefront.js');
const app=createApp();let a,csrf,rootId,childId,productId,oldRoot,oldChild,oldProduct;
const send=(method,path,body)=>a[method]('/api/admin/'+path).set('X-CSRF-Token',csrf).send(body);
const create=async(collection,data)=>{const r=await send('post',collection,{data});assert.equal(r.status,201,JSON.stringify(r.body));return r.body.id;};
const update=async(collection,id,patch)=>{const r=(await a.get('/api/admin/'+collection+'/'+id)).body;return send('put',collection+'/'+id,{version:r.version,data:{...r.data,...patch}});};
before(async()=>{
  await pool.query('DROP SCHEMA public CASCADE');await pool.query('CREATE SCHEMA public');await migrate();await seed();
  const id=(await pool.query("INSERT INTO administrators(name,email,password_hash,role_id) VALUES('URL Admin','url@test.invalid','unused','super_admin') RETURNING id")).rows[0].id;
  const token=crypto.randomBytes(32).toString('hex');await pool.query("INSERT INTO sessions(token_hash,admin_id,expires_at,mfa_verified) VALUES($1,$2,now()+interval '1 day',true)",[hash(token),id]);
  a=supertest.agent(app);a.set('Cookie','dg_admin='+token);csrf=(await a.get('/api/auth/csrf')).body.csrf;
});
after(()=>pool.end());
test('URLs: backfill keeps entity IDs, inventory fields and old category/product addresses',async()=>{
  rootId=crypto.randomUUID();childId=crypto.randomUUID();productId=crypto.randomUUID();
  for(const [collection,id,data] of [['categories',rootId,{name:'Əyləncə və Ödəniş',active:true}],['categories',childId,{name:'İD yükləmə',parentId:rootId,active:true}],['products',productId,{name:'Şans paketi 10',slug:'sans-paketi-10-'+productId,categoryId:childId,price:10,oldPrice:10,stock:7,active:true,delivery:'manual'}]])await pool.query('INSERT INTO entities(collection,id,data) VALUES($1,$2,$3)',[collection,id,data]);
  oldRoot='/category/'+legacyCategorySlug({id:rootId,name:'Əyləncə və Ödəniş'});oldChild='/category/'+legacyCategorySlug({id:childId,name:'İD yükləmə'});oldProduct='/product/sans-paketi-10-'+productId;
  const before=Number((await pool.query('SELECT count(*) FROM entities')).rows[0].count);
  await transaction(c=>syncCatalogUrls(c,{initial:true}));
  assert.equal(Number((await pool.query('SELECT count(*) FROM entities')).rows[0].count),before);
  const p=(await publicData()).products.find(p=>p.id===productId);assert.equal((await pool.query("SELECT data->>'stock' AS stock FROM entities WHERE collection='products' AND id=$1",[productId])).rows[0].stock,'7');assert.equal(p.url,'/category/eylence-ve-odenis/id-yukleme/sans-paketi-10');
  for(const url of [oldRoot,oldChild,oldProduct,'/kateqoriya.html?category='+childId])assert.equal((await a.get(url)).status,301,url);
});
test('URLs: nested category and product URLs load directly, refresh, and have canonical sitemap/breadcrumb metadata',async()=>{
  const d=await publicData(),p=d.products.find(p=>p.id===productId),c=d.categories.find(c=>c.id===childId);
  for(const url of [p.url,c.url])for(let i=0;i<2;i++){const r=await a.get(url);assert.equal(r.status,200,url);assert.ok(r.text.includes('rel="canonical" href="http://127.0.0.1:4173'+url+'"'));assert.match(r.text,/BreadcrumbList/);}
  const sitemap=(await a.get('/sitemap.xml')).text;assert.ok(sitemap.includes(p.url));assert.ok(sitemap.includes(c.url));assert.ok(!p.url.includes(productId));
  const api=(await a.get('/api/catalog/resolve').query({path:p.url})).body;assert.deepEqual(api,{type:'product',url:p.url});
  assert.equal((await a.get('/category/missing/missing')).status,404);
});
test('URLs: admin creates automatic readable slugs, numeric suffixes, and manual duplicate/invalid slugs are refused',async()=>{
  const one=await create('categories',{name:'Yeni Əyləncə'}),two=await create('categories',{name:'Yeni Əyləncə'});
  const d=await publicData();assert.equal(d.categories.find(c=>c.id===one).slug,'yeni-eylence');assert.equal(d.categories.find(c=>c.id===two).slug,'yeni-eylence-2');
  assert.equal((await update('categories',two,{slug:'yeni-eylence'})).status,409);
  assert.equal((await update('categories',two,{slug:'Əyləncə sahəsi'})).status,422);
  const child=await create('subcategories',{name:'Ödəniş',parentId:one,slug:'odenis'});
  const conflict=await send('post','products',{data:{name:'Başqa məhsul',slug:'odenis',categoryId:one,price:5,oldPrice:5,delivery:'manual'}});assert.equal(conflict.status,409,JSON.stringify(conflict.body));
  assert.equal((await publicData()).categories.find(c=>c.id===child).url,'/category/yeni-eylence/odenis');
});
test('URLs: renaming or moving a parent keeps historical descendant links as single-hop 301 redirects',async()=>{
  const before=await publicData(),p=before.products.find(p=>p.id===productId),c=before.categories.find(c=>c.id===childId);
  assert.equal((await update('categories',rootId,{slug:'premium'})).status,200);
  const now=(await publicData()).products.find(p=>p.id===productId);assert.equal(now.url,'/category/premium/id-yukleme/sans-paketi-10');
  for(const path of [p.url,oldProduct]){const r=await a.get(path);assert.equal(r.status,301);assert.equal(r.headers.location,now.url);}
  assert.equal((await a.get(c.url)).status,301);
  assert.equal((await update('subcategories',childId,{slug:'id'})).status,200);
  assert.equal((await a.get(p.url)).headers.location,'/category/premium/id/sans-paketi-10');
  assert.equal((await a.get('/category/premium/id/sans-paketi-10')).status,200);
});
test('URLs: product slug changes, duplicate actions and internal legacy links stay consistent',async()=>{
  assert.equal((await update('products',productId,{slug:'pm-10'})).status,200);
  assert.equal((await a.get(oldProduct)).headers.location,'/category/premium/id/pm-10');
  const copy=await send('post','products/'+productId+'/duplicate',{});assert.equal(copy.status,201);
  const row=(await a.get('/api/admin/products/'+copy.body.id)).body;assert.ok(row.data.slug);assert.notEqual(row.data.slug,'pm-10');
  await pool.query("UPDATE entities SET data=jsonb_set(data,'{links}',$1) WHERE collection='header' AND id='main'",[JSON.stringify([{label:'Əyləncə',href:'/kateqoriya.html?category='+childId}])]);
  assert.equal((await publicData()).site.header.links[0].href,'/category/premium/id');
});
test('URLs: old grouped-product variant IDs resolve to readable product paths without UUID query parameters',async()=>{
  const d=await publicData(),p=d.products.find(p=>p.familySlug&&d.products.some(v=>v.id!==p.id&&v.familySlug===p.familySlug));
  assert.ok(p);const variant=d.products.find(v=>v.id!==p.id&&v.familySlug===p.familySlug);
  const r=await a.get('/product/'+p.familySlug+'?variant='+variant.id);assert.equal(r.status,301);assert.equal(r.headers.location,variant.url);assert.ok(!r.headers.location.includes('?variant='));assert.doesNotMatch(r.headers.location,/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/);
});
test('URLs: moving a subcategory preserves every historical product path and concurrent duplicate slugs are atomic',async()=>{
  const parent=await create('categories',{name:'Yeni məkan',slug:'mekan'});
  assert.equal((await update('subcategories',childId,{parentId:parent})).status,200);
  assert.equal((await a.get(oldProduct)).headers.location,'/category/mekan/id/pm-10');
  assert.equal((await a.get('/category/premium/id/pm-10')).headers.location,'/category/mekan/id/pm-10');
  const results=await Promise.all([send('post','categories',{data:{name:'Birinci',slug:'parallel'}}),send('post','categories',{data:{name:'İkinci',slug:'parallel'}})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  assert.equal((await publicData()).categories.filter(c=>c.slug==='parallel').length,1);
});
