import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {Server} from 'socket.io';
import {io} from 'socket.io-client';
import {closeServer} from '../src/shutdown.js';

test('Nested cPanel pages resolve assets from the site root without SSR base injection',async()=>{
 for(const [name,route] of [['rewards','/rewards/wheel'],['product','/product/example'],['kateqoriya','/category/example']]){
  const html=await fs.readFile(new URL(`../../frontend/pages/${name}.html`,import.meta.url),'utf8');
  const assets=[...html.matchAll(/\b(?:src|href)="([^\"]*assets\/[^\"]+)"/g)].map(m=>m[1]).filter(v=>!v.startsWith('https:'));
  assert.ok(assets.length>20,`${name}: inspect real stylesheet, script and icon paths`);
  for(const value of assets){const resolved=new URL(value,'https://buykon.com'+route+'/');assert.ok(resolved.pathname.startsWith('/assets/'),`${name}: ${value} incorrectly resolves to ${resolved.pathname}`);}
 }
});

test('Shutdown finishes with an open SSE stream and an upgraded Socket.IO connection', async () => {
 const server=http.createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': open\n\n');});
 const realtime=new Server(server);
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin=`http://127.0.0.1:${server.address().port}`;
 const request=http.get(origin);const [response]=await once(request,'response');response.resume();
 response.on('error',()=>{});
 const socket=io(origin,{transports:['websocket'],reconnection:false});
 try {
  await once(socket,'connect');
  const start=performance.now();
  await closeServer(server,()=>new Promise(resolve=>realtime.close(resolve)),{graceMs:50});
  assert.ok(performance.now()-start<2000);
  assert.equal(server.listening,false);
 } finally {socket.close();request.destroy();server.closeAllConnections();server.close();}
});

const source=await fs.readFile(new URL('../../frontend/assets/js/store-api.js',import.meta.url),'utf8');
function client(fetcher){
 const window={};
 vm.runInNewContext(source,{window,fetch:fetcher,FormData,AbortController,setTimeout,clearTimeout});
 return window.DigioneApi;
}
const result=(data)=>({ok:true,status:200,json:async()=>data});
test('Parallel startup requests share one CSRF call and preserve request headers', async()=>{
 let csrfCalls=0;
 const api=client(async(path,options)=>{
  if(path.endsWith('/csrf')){csrfCalls++;await new Promise(resolve=>setTimeout(resolve,10));return result({csrf:'token'});}
  assert.equal(options.headers['X-CSRF-Token'],'token');return result({customer:null});
 });
 await Promise.all([api.session(),api.request('public'),api.request('legal/company')]);
 assert.equal(csrfCalls,1);
});
test('A temporary session network failure is retried on the next user action', async()=>{
 let sessions=0;
 const api=client(async path=>{
  if(path.endsWith('/csrf'))return result({csrf:'token'});
  if(++sessions===1)throw new TypeError('Temporary network error');
  return result({customer:{id:'restored'}});
 });
 await assert.rejects(api.session(),/Temporary network/);
 assert.equal((await api.session()).id,'restored');
 assert.equal(sessions,2);
});
test('Every storefront header initializes locally before the remote data script',async()=>{
 const files=['index.html','pages/customer.html','pages/endirimler.html','pages/kateqoriya.html','pages/melumat.html','pages/populyar.html','pages/xeberler.html'];
 for(const file of files){
  const html=await fs.readFile(new URL('../../frontend/'+file,import.meta.url),'utf8');
  const remote=/<script\b[^>]*src="https:\/\/api\.buykon\.com\/api\/storefront-data\.js"/.exec(html)?.index ?? -1;
  assert.ok(remote>=0,`${file}: storefront data script exists`);
  for(const name of ['store-api','header','navigation','mobile-navigation','branding']){
   const script=new RegExp(`<script\\b(?=[^>]*src="/?assets/js/${name}\\.js[^" ]*")(?=[^>]*\\bdefer\\b)[^>]*>`).exec(html);
   assert.ok(script && script.index<remote,`${file}: ${name} must run before remote data`);
  }
 }
});
