import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import '../env.js';
import supertest from 'supertest';
const target=new URL(process.env.TEST_DATABASE_URL);
assert.ok(['localhost','127.0.0.1'].includes(target.hostname)&&target.pathname.endsWith('_test'));
process.env.DATABASE_URL=target.href;process.env.NODE_ENV='test';
const {pool}=await import('../src/db.js'),{migrate}=await import('../scripts/migrate.js'),{seed}=await import('../scripts/seed.js'),{hash}=await import('../src/security.js'),{createApp}=await import('../src/app.js'),{config,root,frontendRoot}=await import('../src/config.js'),{canonicalIp,publicIp,validateDeveloperAccess}=await import('../src/developer-access.js');
const app=createApp(),csrf=new WeakMap();let owner,viewer,buyer,phpServer,nodeServer,phpOrigin,nodeOrigin,temp,privateConfig;const original={...config};
const phpCandidate=process.env.PHP_BINARY||(process.platform==='win32'?path.join(root,'.runtime/php-8.4.28/php.exe'):'php');
const phpAvailable=spawnSync(phpCandidate,['-v'],{windowsHide:true,stdio:'ignore'}).status===0;
async function agent(kind,id){const a=supertest.agent(app);if(kind){const token=crypto.randomBytes(32).toString('hex');await pool.query(`INSERT INTO sessions(token_hash,${kind==='admin'?'admin_id':'customer_id'},expires_at,mfa_verified) VALUES($1,$2,now()+interval '1 day',true)`,[hash(token),id]);a.set('Cookie',`dg_${kind}=${token}`);}csrf.set(a,(await a.get('/api/auth/csrf')).body.csrf);return a;}
const send=(a,method,url,body)=>a[method]('/api/'+url).set('X-CSRF-Token',csrf.get(a)).send(body);
async function save(patch={}){const current=(await owner.get('/api/admin/developer-access')).body;return send(owner,'put','admin/developer-access',{enabled:current.enabled,message:current.message,entries:current.entries,version:current.version,...patch});}
const ip=(value,label='Developer')=>({ip:value,label,active:true});
before(async()=>{
 await pool.query('DROP SCHEMA public CASCADE');await pool.query('CREATE SCHEMA public');await migrate();await seed();
 const admin=(await pool.query("INSERT INTO administrators(name,email,password_hash,role_id,mfa_secret) VALUES('Developer Admin','dev-admin@test.invalid','unused','super_admin','test-fixture') RETURNING id")).rows[0].id;
 await pool.query("INSERT INTO roles(id,name,permissions) VALUES('dev-viewer','Viewer',$1)",[{ 'developer-access':['read','update']}]);
 const limited=(await pool.query("INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Viewer','viewer@test.invalid','unused','dev-viewer') RETURNING id")).rows[0].id;
 const customer=(await pool.query("INSERT INTO customers(name,email,password_hash) VALUES('Buyer','dev-buyer@test.invalid','unused') RETURNING id")).rows[0].id;
 owner=await agent('admin',admin);viewer=await agent('admin',limited);buyer=await agent('customer',customer);
});
after(async()=>{
 if(phpServer&&phpServer.exitCode===null){const closed=once(phpServer,'close');phpServer.kill();await closed;}
 if(nodeServer){nodeServer.closeAllConnections();await new Promise(resolve=>nodeServer.close(resolve));}
 Object.assign(config,original);await pool.end();
 if(temp){const actual=await fs.realpath(temp),base=await fs.realpath(path.join(root,'.runtime'));assert.ok(actual.startsWith(base+path.sep)&&path.basename(actual).startsWith('developer-php-test-'));await fs.rm(actual,{recursive:true,force:true});}
});
test('Developer: canonical exact IPv4/IPv6 and mapped addresses cannot create duplicate or wildcard access',()=>{
 assert.equal(canonicalIp('::ffff:192.0.2.4'),'192.0.2.4');assert.equal(canonicalIp('::ffff:c000:204'),'192.0.2.4');assert.equal(canonicalIp('2001:0DB8:0000::1'),'2001:db8::1');
 for(const value of ['*','0.0.0.0/0','192.0.2.0/24','192.0.2.4,127.0.0.1','1.2.3.999','fe80::1%eth0','example.com'])assert.equal(canonicalIp(value),null);
 assert.equal(publicIp('127.0.0.1'),false);assert.equal(publicIp('::1'),false);assert.equal(publicIp('::ffff:10.0.0.1'),false);
 assert.throws(()=>validateDeveloperAccess({enabled:true,version:0,message:'Test',entries:[ip('192.0.2.4'),ip('::ffff:c000:204')]}),e=>e.status===422);
});
test('Developer: only a super administrator can read or modify the IP list; CSRF remains required',async()=>{
 assert.equal((await owner.get('/api/admin/developer-access')).status,200);assert.equal((await viewer.get('/api/admin/developer-access')).status,403);assert.equal((await buyer.get('/api/admin/developer-access')).status,401);
 assert.equal((await send(viewer,'put','admin/developer-access',{enabled:true,version:0,message:'Test',entries:[]})).status,403);
 assert.equal((await owner.put('/api/admin/developer-access').send({enabled:true})).status,403);
 const metadata=(await viewer.get('/api/admin/meta')).body;assert.ok(!metadata.modules.some(m=>m.id==='developer-access'));
 assert.equal((await owner.get('/api/admin/developer-access')).body.enabled,false);
});
test('Developer: maintenance blocks every customer HTML/API route while admin, health and assets remain available',async()=>{
 assert.equal((await save({enabled:true,message:'Developer yoxlaması',entries:[ip('198.51.100.4','PRIVATE DEV LABEL')]})).status,200);
 for(const route of ['/','/rewards','/rewards/wheel','/product/steam-wallet','/kateqoriya','/profile','/login','/category/example','/maintenance?next=%2Frewards']){const r=await supertest(app).get(route);assert.equal(r.status,503,route);assert.equal(r.headers['cache-control'],'no-store');assert.match(r.headers['x-robots-tag'],/noindex/);assert.match(r.text,/data-maintenance-message/);assert.doesNotMatch(r.text,/<a\b|live-chat\.js|cart-sync\.js|rewards\.js/);}
 for(const route of ['/api/public','/api/storefront-data.js','/api/rewards','/api/customer/summary','/api/events','/api/games/pubg/player']){const r=await buyer.get(route);assert.equal(r.status,503,route);assert.equal(r.body.code,'MAINTENANCE');assert.ok(!JSON.stringify(r.body).includes('PRIVATE DEV LABEL'));}
 assert.equal((await owner.get('/')).status,503,'an admin session does not bypass the IP restriction');assert.equal((await owner.get('/api/admin/meta')).status,200);assert.equal((await owner.get('/admin/developer-access')).status,200);assert.equal((await supertest(app).get('/api/health/ready')).status,200);assert.equal((await supertest(app).get('/assets/css/header.css')).status,200);
});
test('Developer: multiple active IPs allow browsing, persist after reload, and do not enable maintenance-time orders',async()=>{
 const r=await save({entries:[ip('127.0.0.1','This device'),ip('2001:db8::4','Second device')]});assert.equal(r.status,200,JSON.stringify(r.body));const reloaded=(await owner.get('/api/admin/developer-access')).body;assert.equal(reloaded.entries.length,2);assert.equal(reloaded.currentIp,'127.0.0.1');
 for(const url of ['/','/rewards/wheel','/api/public','/api/rewards','/api/customer/summary'])assert.equal((await buyer.get(url)).status,200,url);
 const publicData=(await buyer.get('/api/public')).body;assert.ok(!JSON.stringify(publicData).includes('Second device'));
 const {createOrder}=await import('../src/commerce.js');await assert.rejects(createOrder({id:'unused'},{items:[{id:'product',quantity:1}],idempotencyKey:crypto.randomUUID()}),e=>e.status===503);
});
test('Developer: per-IP disable/removal takes effect and turning maintenance off preserves the saved IP list',async()=>{
 let current=(await owner.get('/api/admin/developer-access')).body;
 assert.equal((await save({entries:current.entries.map(e=>({...e,active:e.ip!=='127.0.0.1'}))})).status,200);assert.equal((await buyer.get('/api/public')).status,503);
 assert.equal((await save({entries:current.entries.filter(e=>e.ip!=='127.0.0.1')})).status,200);assert.equal((await supertest(app).get('/')).status,503);
 assert.equal((await save({enabled:false})).status,200);current=(await owner.get('/api/admin/developer-access')).body;assert.equal(current.entries.length,1);assert.equal((await supertest(app).get('/')).status,200);
});
test('Developer: invalid entries and stale edits cannot partially replace maintenance settings',async()=>{
 const current=(await owner.get('/api/admin/developer-access')).body;
 for(const entries of [[ip('invalid')],[ip('2001:db8::1'),ip('2001:0db8::1')],Array.from({length:101},(_,i)=>ip('198.51.100.'+i))])assert.equal((await send(owner,'put','admin/developer-access',{...current,enabled:true,entries})).status,422);
 assert.equal((await owner.get('/api/admin/developer-access')).body.version,current.version);
 assert.equal((await save({message:'New message'})).status,200);assert.equal((await send(owner,'put','admin/developer-access',{...current,message:'Stale message'})).status,409);assert.equal((await owner.get('/api/admin/developer-access')).body.message,'New message');
});
test('Developer: spoofed forwarded headers cannot grant access; a trusted proxy uses the last untrusted peer',async()=>{
 await save({enabled:true,entries:[ip('198.51.100.4')]});app.set('trust proxy',false);assert.equal((await supertest(app).get('/').set('X-Forwarded-For','198.51.100.4')).status,503);
 app.set('trust proxy','loopback');assert.equal((await supertest(app).get('/').set('X-Forwarded-For','198.51.100.4, 203.0.113.7')).status,503);assert.equal((await supertest(app).get('/').set('X-Forwarded-For','198.51.100.4')).status,200);app.set('trust proxy',false);
});
test('Developer: edge policy checks require a fresh IP-bound HMAC and never return the allowlist or secret',async()=>{
 config.frontendEdgeSecret=crypto.randomBytes(32).toString('hex');const ip='198.51.100.4',ts=String(Math.floor(Date.now()/1000));const signature=crypto.createHmac('sha256',config.frontendEdgeSecret).update(ts+'\n'+ip).digest('hex');
 assert.equal((await supertest(app).get('/api/maintenance/edge-status?ip='+ip+'&ts='+ts)).status,403);
 let r=await supertest(app).get('/api/maintenance/edge-status?ip='+ip+'&ts='+ts).set('x-developer-edge-signature',signature);assert.equal(r.status,200);assert.equal(r.body.allowed,true);assert.deepEqual(Object.keys(r.body).sort(),['allowed','enabled','message']);
 assert.equal((await supertest(app).get('/api/maintenance/edge-status?ip=203.0.113.1&ts='+ts).set('x-developer-edge-signature',signature)).status,403);
 assert.equal((await supertest(app).get('/api/maintenance/edge-status?ip='+ip+'&ts='+(Number(ts)-60)).set('x-developer-edge-signature',signature)).status,403);
});
test('Developer: production refuses private proxy IPs and cannot activate split-host maintenance before cPanel is connected',async()=>{
 config.production=true;config.frontendEdgeSecret='';const oldApi=config.apiOrigin;config.apiOrigin='https://api.example.test';
 try{assert.throws(()=>validateDeveloperAccess({enabled:true,message:'Test',version:1,entries:[ip('127.0.0.1')]}),e=>e.status===422);assert.throws(()=>validateDeveloperAccess({enabled:true,message:'Test',version:1,entries:[ip('::ffff:192.168.0.1')]}),e=>e.status===422);const current=(await owner.get('/api/admin/developer-access')).body;const r=await send(owner,'put','admin/developer-access',{...current,enabled:true,entries:[ip('198.51.100.4')]});assert.equal(r.status,422,JSON.stringify(r.body));assert.match(r.body.error,/cPanel/);assert.equal((await owner.get('/api/admin/developer-access')).body.version,current.version);}finally{config.production=false;config.apiOrigin=oldApi;}
});
async function freePort(){const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function configurePhp(secret){await fs.writeFile(privateConfig,`<?php return ['apiOrigin'=>'${nodeOrigin}','secret'=>'${secret}'];`);}
test('Developer PHP: real PHP gate checks REMOTE_ADDR, blocks spoofing, serves root assets and follows saved access changes',{skip:!phpAvailable},async()=>{
 config.frontendEdgeSecret=crypto.randomBytes(32).toString('hex');nodeServer=app.listen(0,'127.0.0.1');await once(nodeServer,'listening');nodeOrigin='http://127.0.0.1:'+nodeServer.address().port;
 temp=path.join(root,'.runtime','developer-php-test-'+crypto.randomUUID());await fs.mkdir(temp,{recursive:true});privateConfig=path.join(temp,'edge.php');await configurePhp(config.frontendEdgeSecret);
 const router=path.join(temp,'router.php');await fs.writeFile(router,`<?php if(str_starts_with(parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH),'/assets/')) return false; require '${path.join(frontendRoot,'maintenance-gateway.php').replaceAll('\\','/')}';`);
 phpOrigin='http://127.0.0.1:'+await freePort();phpServer=spawn(phpCandidate,['-S',phpOrigin.slice(7),'-t',frontendRoot,router],{windowsHide:true,stdio:'ignore',env:{...process.env,DIGIONE_EDGE_CONFIG:privateConfig}});
 for(let i=0;i<50;i++){try{if((await fetch(phpOrigin+'/maintenance-gateway.php?health=1')).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
 const status=await(await fetch(phpOrigin+'/maintenance-gateway.php?health=1')).json();assert.equal(status.configured,true);assert.equal(status.backendReachable,true);assert.equal(status.clientIp,'127.0.0.1');
 await save({enabled:true,entries:[ip('198.51.100.4')]});await fetch(phpOrigin+'/maintenance-gateway.php?health=1');let r=await fetch(phpOrigin+'/rewards/wheel',{headers:{'X-Forwarded-For':'198.51.100.4'}});assert.equal(r.status,503);assert.match(await r.text(),/data-maintenance-message/);
 await save({entries:[ip('127.0.0.1')]});await fetch(phpOrigin+'/maintenance-gateway.php?health=1');r=await fetch(phpOrigin+'/rewards/wheel');assert.equal(r.status,200);const html=await r.text();assert.match(html,/<base href="\/">/);assert.match(html,/data-rewards-root/);assert.equal((await fetch(phpOrigin+'/assets/css/header.css')).status,200);
 const catalog=(await owner.get('/api/public')).body;
 const nested=catalog.products.find(p=>p.url.startsWith('/category/'));
 for(const route of [nested.url,catalog.categories.find(c=>c.id===nested.categoryId).url]){const response=await fetch(phpOrigin+route);assert.equal(response.status,200,route);const html=await response.text();assert.match(html,/<base href="\/"\s*\/?>/);assert.ok(html.includes('rel="canonical"'));assert.match(html,/property="og:url"/);}
 const redirected=await fetch(phpOrigin+'/product/'+nested.id,{redirect:'manual'});assert.equal(redirected.status,301);assert.equal(redirected.headers.get('location'),nested.url);
 const xml=await fetch(phpOrigin+'/sitemap.xml');assert.equal(xml.status,200);assert.match(await xml.text(),/<urlset/);
 const robots=await fetch(phpOrigin+'/robots.txt');assert.equal(robots.status,200);assert.match(await robots.text(),/Disallow: \/admin/);
 await save({enabled:false});await fetch(phpOrigin+'/maintenance-gateway.php?health=1');assert.equal((await fetch(phpOrigin+'/rewards/wheel')).status,200);
});
test('Developer PHP: a wrong shared key fails closed even when public maintenance is off',{skip:!phpAvailable},async()=>{
 await configurePhp(crypto.randomBytes(32).toString('hex'));const r=await fetch(phpOrigin+'/rewards/wheel');assert.equal(r.status,503);assert.match(r.headers.get('cache-control'),/no-store/);assert.ok(!(await r.text()).includes(config.frontendEdgeSecret));await configurePhp(config.frontendEdgeSecret);
});
test('Developer PHP: production activation succeeds only after the real cPanel health handshake',{skip:!phpAvailable},async()=>{
 const oldOrigin=config.origin,oldApi=config.apiOrigin,oldSupport=config.supportOrigin,oldStreamer=config.streamerOrigin;config.origin=phpOrigin;config.apiOrigin=nodeOrigin;config.supportOrigin=phpOrigin;config.streamerOrigin=phpOrigin;config.production=true;
 try{const r=await save({enabled:true,entries:[ip('198.51.100.4')]});assert.equal(r.status,200,JSON.stringify(r.body));assert.equal((await owner.get('/api/admin/developer-access')).body.enabled,true);}finally{config.production=false;config.origin=oldOrigin;config.apiOrigin=oldApi;config.supportOrigin=oldSupport;config.streamerOrigin=oldStreamer;await save({enabled:false});}
});
