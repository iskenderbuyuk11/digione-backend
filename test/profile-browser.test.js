import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../../frontend/",import.meta.url));
const require=createRequire(import.meta.url);
const playwright=process.env.DIGIONE_PLAYWRIGHT_PATH,chrome=process.env.DIGIONE_CHROME_PATH;
const options={skip:!playwright||!chrome,timeout:90000};
async function withProfile(scripts,run) {
  const {chromium}=require(playwright);
  const browser=await chromium.launch({headless:true,executablePath:chrome,args:["--disable-background-networking","--no-first-run"]});
  try{
    const origin="https://profile.test";
    const template=(await fs.readFile(path.join(root,"pages/customer.html"),"utf8")).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace("</head>",["mobile-navigation.js","customer-auth.js",...scripts,"customer-dashboard.js"].map(f=>'<script src="/assets/js/'+f+'" defer></script>').join("")+"</head>");
    const ctx=await browser.newContext({reducedMotion:"reduce",viewport:{width:1440,height:960},serviceWorkers:"block"});
    await ctx.route("**/*",async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==="/profile")return route.fulfill({contentType:"text/html",body:template});
      const f=path.resolve(root,"."+url.pathname), ext=path.extname(f);
      const type={".css":"text/css",".js":"application/javascript",".svg":"image/svg+xml",".webp":"image/webp",".png":"image/png",".woff2":"font/woff2"}[ext];
      if(!type||!f.startsWith(path.resolve(root)+path.sep))return route.fulfill({status:404,body:""});
      try{return route.fulfill({contentType:type,body:await fs.readFile(f)});}catch{return route.fulfill({status:404,body:""});}
    });
    await run(ctx, origin);
  }finally{await browser.close();}
}
test("Profile, frame, email and security controls across viewport sizes",options,()=>withProfile([],async(ctx,origin)=>{
    await ctx.addInitScript(()=>{
      const customer={id:"qa",public_id:"100001",name:"Ayla Məmmədova",first_name:"Ayla",last_name:"Məmmədova",phone:"+994501234567",created_at:"2026-10-01",email:"ayla@test.invalid",email_verified_at:"2026-10-02",avatar_frame:"strike",avatar:"/assets/images/hero/gaming-640.webp"};
      if (location.hash==="#unverified") {
        customer.email_verified_at=null;
        customer.has_password=false;
      }
      window.DigioneApi={
        session:async()=>customer,refreshSession:async()=>customer,
        request:async(endpoint,options)=>{
          if(endpoint==="customer/summary")return {customer,stats:{orderCount:8},notifications:[],balance:120,walletBalanceCents:12550,loyalty:{id:"premium",name:"Premium",progress:43,remainingCents:22800,next:{name:"Elite"}}};
          if(endpoint==="customer/profile"){
            window.lastSave=options.body;
            customer.avatar_frame=options.body.avatarFrame;
          }
          if(endpoint==="customer/password")window.passwordChanged=true;
          if(endpoint==="auth/customer/email-verification/send")return {cooldownSeconds:60,message:"Sent"};
          if(endpoint==="customer/avatar")return {avatar:"/assets/images/hero/battle-640.webp"};
          return {};
        }
      };
    });
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(origin+"/profile?tab=profile");
    await page.waitForSelector(".cd-player");
    await page.evaluate(()=>{document.documentElement.dataset.theme="dark";});
    for(const width of [1920,1280,1024,768,390,320]){
      await page.setViewportSize({width,height:960});
      await page.waitForFunction(w=>window.innerWidth===w && document.querySelector(".cd-cabinet").getBoundingClientRect().left < w*.05,width);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const dimensions=await page.evaluate(()=>{
        const host=document.querySelector(".cd-cabinet");
        const box=host.getBoundingClientRect();
        return {gutter:box.left,overflow:host.scrollWidth-host.clientWidth,right:box.right};
      });
      if(process.env.PROFILE_SCREENSHOTS)
        await page.locator("[data-account]").screenshot({path:path.join(process.env.PROFILE_SCREENSHOTS,width+".png")});
      assert.ok(dimensions.gutter<width*.05 && dimensions.right<=width && dimensions.overflow<=1,JSON.stringify({width,dimensions}));
    }
    assert.equal(await page.locator("[name=firstName]").inputValue(),"Ayla");
    assert.equal(await page.locator("[name=lastName]").inputValue(),"Məmmədova");
    await page.click("[data-edit-email]");
    await page.fill("[name=email]","new@test.invalid");
    assert.ok(await page.isHidden("[data-verified]"));
    assert.ok(await page.isVisible("[data-email-password]"));
    await page.click("[data-edit-email]");
    assert.ok(await page.isVisible("[data-verified]"));
    assert.equal(await page.locator("[name=email]").inputValue(),"ayla@test.invalid");
    await page.fill("[name=firstName]","Ayla Nur");
    await page.setInputFiles("[data-cd-photo-input]",path.join(root,"assets/images/hero/battle-640.webp"));
    await page.waitForSelector('[data-cd-photo] img[src$="battle-640.webp"]');
    assert.equal(await page.locator("[name=firstName]").inputValue(),"Ayla Nur");
    await page.check('[value="orbit"]');
    assert.ok(await page.isVisible('[data-cd-photo] [data-avatar-frame="orbit"]'));
    await page.click("[data-profile-form] [type=submit]");
    await page.waitForFunction(()=>window.lastSave?.avatarFrame==="orbit");
    assert.equal(await page.evaluate(()=>window.lastSave.currentPassword),undefined);
    await page.waitForSelector('[data-profile-form] [value="orbit"]:checked',{state:"attached"});
    await page.click(".cd-player-security");
    await page.waitForSelector("[data-password-form]");
    assert.equal(await page.locator("[data-profile-form]").count(),0);
    for(const name of ["currentPassword","newPassword","confirmPassword"])
      await page.fill("[name="+name+"]","profile-qa-value");
    assert.equal(await page.locator(".cd-security-hints .is-met").count(),2);
    await page.click("[data-password-form] [type=submit]");
    await page.waitForFunction(()=>window.passwordChanged);
    await page.goto(origin+"/profile");
    assert.ok(await page.isVisible('.cd-mobile-panel a[href="/profile?tab=security"]'));
    await page.goto(origin+"/profile?tab=profile#unverified");
    await page.waitForSelector("[data-verify-email]");
    assert.equal(await page.locator("[data-verified]").count(),0);
    await page.click("[data-verify-email]");
    await page.getByText("Sent",{exact:true}).waitFor();
    await page.setViewportSize({width:1440,height:940});
    await page.click('[data-cd-tab="security"]');
    assert.equal(await page.locator(".cd-security [href='/forgot-password']").count(),1);
    assert.equal(await page.locator("[data-password-form]").count(),0);
    assert.deepEqual(errors,[]);
  }));
test("Account sections support mobile layouts, order detail, filters, renewal, family, gifts and privacy",options,()=>
  withProfile(["legal-client.js","customer-extensions.js","order-tools.js"],async(ctx,origin)=>{
    const now=new Date().toISOString();
    const legal={requirements:{items:[]},preferences:{allowed:true},requests:[],
      items:["İstifadəçi müqaviləsi","Məxfilik siyasəti","Məsafədən satış müqaviləsi"].map((title,i)=>({title,slug:"terms",version_id:"v"+i,version:"1.0",kind:"contract",context:"registration",accepted_at:now}))};
    await ctx.route(origin+"/api/**",async route=>{
      const url=new URL(route.request().url());
      const replies={"/api/legal/cookies":{choices:{necessary:true}},"/api/legal/company":{company:null},"/api/legal/me":legal,"/api/auth/csrf":{csrf:"qa"}};
      await route.fulfill({json:replies[url.pathname]||{}});
    });
    await ctx.addInitScript(()=>{
      const customer={name:"Ayla Məmmədova",id:"qa",public_id:"100001",email:"ayla@test.invalid"};
      const now=new Date().toISOString();
      const items=[{name:"PUBG Mobile · 660 UC",quantity:1,unit_cents:1250,image:"/assets/images/hero/battle-640.webp"}];
      const order={number:"2016",created_at:now,items,id:"qa-order",payment_method:"wallet",total_cents:1250,payment_status:"paid",status:"completed",history:[{status:"completed",created_at:now}]};
      const product={id:"service",name:"DIGIONE Plus",variant_name:"Premium",image:"/assets/images/hero/gaming-640.webp",started_at:now,expires_at:new Date(Date.now()+864000000).toISOString(),status:"active",current_status:"active",renewal_cents:1250,history:[{order_id:order.id,number:order.number,starts_at:now,ends_at:now}]};
      const family={family:{owner_id:"qa",id:"qa-family",name:"Bakı komandası",balance_points:120,active:true},isOwner:true,enabled:true,bonus:{enabled:true,earnPercent:3,spendRole:"all"},members:[customer,{name:"Azər Məmmədov",id:"two"}].map(m=>({...m,joined_at:now})),ledger:[{kind:"earned",amount:40,balance_after:120,created_at:now,name:"Ayla",number:"2016"}]};
      const gift={direction:"received",number:2016,items,id:"gift",created_at:now,status:"ready",senderName:"Anonim",message:"Ad günün mübarək!"};
      window.DigioneApi={
        session:async()=>customer,
        request:async(endpoint,options)=>{
          if(endpoint==="customer/summary")return {customer,stats:{orderCount:2},notifications:[]};
          if(endpoint.startsWith("customer/orders?")) {
            const params=new URLSearchParams(endpoint.split("?")[1]);
            const rows=params.get("q")?[]:[order,{...order,number:2017,status:"preparing",items:[{...items[0],name:"PlayStation Store • 25 USD",image:"/assets/images/hero/gaming-640.webp"}]}];
            return {items:rows,total:rows.length,limit:12};
          }
          if(endpoint==="customer/orders/qa-order")return order;
          if(endpoint.startsWith("customer/payments?"))return {totals:{paid:1250,refunded:0,count:1},limit:12,total:1,items:[{order_id:order.id,number:2016,amount_cents:1250,verified_at:now,reference:"qa-".repeat(22),provider:"wallet",status:"paid"}]};
          if(endpoint==="customer/subscriptions")return {rows:[product,{...product,id:"expired",current_status:"expired",pending_order_id:"pending",expires_at:now}]};
          if(endpoint==="customer/extensions/family/invites")return {token:"a".repeat(64)};
          if(endpoint.startsWith("customer/extensions/family?"))return location.hash==="#new"?{enabled:true}:family;
          if(endpoint.startsWith("customer/extensions/gifts?"))return {rows:endpoint.includes("filter=sent")?[]:[gift]};
          if(endpoint==="customer/extensions/gifts/claim"&&options.body.id==="gift"){gift.status="claimed";return {};}
          if(endpoint==="customer/extensions/gifts/gift/codes")return {codes:[{code:"QA-CODE"}]};
          return {};
        }
      };
    });
    const page=await ctx.newPage();
    page.setDefaultTimeout(4500);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    for(const [tab,selector] of Object.entries({orders:".cd-purchase",payments:".cd-payment",subscriptions:".cd-pass",family:".cx-balance",gifts:".cx-gift",legal:".cd-documents"})){
      await page.goto(origin+"/profile?tab="+tab);
      await page.waitForSelector(selector);
      await page.waitForFunction(()=>document.querySelector(".cd-art use")?.getBBox().width>0);
      const motion=()=>page.locator(".cd-art").evaluate(el=>getComputedStyle(el).animationName);
      assert.equal(await motion(),"none");
      await page.emulateMedia({reducedMotion:"no-preference"});
      assert.equal(await motion(),"cd-art-in");
      await page.emulateMedia({reducedMotion:"reduce"});
      await page.evaluate(()=>document.documentElement.dataset.theme="dark");
      for(const width of [1920,1440,1024,768,390,320]){
        await page.setViewportSize({width,height:950});
        await page.waitForFunction(w=>innerWidth===w,width);
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        await page.evaluate(async w=>{
          document.documentElement.dataset.theme=w===768?"light":"dark";
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
          await Promise.allSettled(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished));
        },width);
        if(process.env.PROFILE_SCREENSHOTS && [1440,390,768].includes(width))
          await page.screenshot({path:path.join(process.env.PROFILE_SCREENSHOTS,tab+width+".png")});
        const overflow=await page.evaluate(()=>[...document.querySelectorAll(".cd-hub,.cd-stage,.cd-surface,.cd-filters,.cd-bar")].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth]));
        assert.deepEqual(overflow,[],tab+" "+width+" "+JSON.stringify(overflow));
      }
      if(tab==="orders"||tab==="payments"){
        await page.locator("[data-cd-order]").first().click();
        await page.waitForSelector(".cd-order-history");
        assert.match(await page.locator(".dx-head h2").innerText(),tab==="payments"?/Ödəniş/:/Sifariş/);
        assert.ok(await page.locator(".dx-copy").count());
        assert.equal(await page.locator("dialog.dx").evaluate(el=>el.scrollWidth>el.clientWidth),false);
        if(process.env.PROFILE_SCREENSHOTS)
          await page.locator("dialog.dx").screenshot({path:path.join(process.env.PROFILE_SCREENSHOTS,tab+"-details.png")});
        await page.click("[data-cd-close]");
      }
      if(tab==="orders"){
        await page.fill("[data-list-filters] [name=q]","unknown");
        await page.click("[data-list-filters] button[type=submit]");
        await page.waitForSelector(".cd-hub .cd-empty");
        await page.click("[data-reset-filters]");
        await page.waitForSelector(".cd-purchase");
      }
      if(tab==="subscriptions"){
        assert.equal(await page.locator(".cd-renew a").first().getAttribute("href"),"/checkout?renewal=service");
        await page.selectOption("[data-sub-filter]","expired");
        assert.equal(await page.locator(".cd-renew a").getAttribute("href"),"/checkout?order=pending");
        await page.click(".cd-pass summary");
        await page.waitForSelector(".cd-pass li");
      }
      if(tab==="family"){
        await page.click('[data-cx-action="invite"]');
        await page.waitForSelector(".cx-share input");
        await page.goto(origin+"/profile?tab=family#new");
        await page.waitForSelector("[data-cx-form=join]");
        assert.ok(await page.isVisible("[data-cx-form=create]"));
      }
      if(tab==="gifts"){
        await page.click('[data-cx-action="claim-id"]');
        await page.click('[data-cx-action="codes"]');
        assert.equal(await page.textContent(".cx-code"),"QA-CODE");
        await page.selectOption("[data-cx-filter]","sent");
        await page.waitForSelector(".cd-empty");
      }
      if(tab==="legal"){
        assert.notEqual(await page.locator(".cd-documents h2 svg").evaluate(el=>getComputedStyle(el).stroke),"none");
        await page.click(".cd-privacy summary");
        await page.waitForSelector("[data-rights-form]");
        assert.equal(await page.locator("[data-legal-version]").count(),3);
        await Promise.all([page.waitForResponse(r=>r.url().endsWith("/me/marketing")),page.uncheck("[data-profile-marketing]")]);
        await page.setViewportSize({width:1440,height:900});
        await page.click("[data-cd-tab=orders]");
        await page.waitForSelector(".cd-purchase");
        await page.goBack();
        await page.waitForSelector(".cd-documents");
      }
    }
    assert.deepEqual(errors,[]);
  }));

test("Saved players, purchase selection and profile menu stability",options,()=>withProfile(["category-ui.js","game-accounts.js"],async(ctx,origin)=>{
  await ctx.grantPermissions(["clipboard-read","clipboard-write"],{origin});
  await ctx.addInitScript(()=>{
    const customer={id:"qa",name:"Ayla",email:"qa@test.invalid",created_at:new Date().toISOString()};
    window.DigioneCategories=[{game:"mobile-legends",url:"/profile?tab=game-accounts#shop",image:"/assets/images/hero/battle-640.webp"}];
    window.DigioneApi={session:async()=>customer,request:async(endpoint,opts={})=>{
      if(endpoint==="customer/summary")return {customer,stats:{},notifications:[]};
      if(!endpoint.startsWith("customer/game-accounts"))return {};
      const rows=JSON.parse(sessionStorage.getItem("rows")||"[]");
      if(opts.method==="POST")rows.push({...opts.body,id:crypto.randomUUID()});
      if(opts.method==="PATCH")Object.assign(rows.find(r=>endpoint.endsWith(r.id)),opts.body);
      if(opts.method==="DELETE")rows.splice(rows.findIndex(r=>endpoint.endsWith(r.id)),1);
      sessionStorage.setItem("rows",JSON.stringify(rows));
      return {rows};
    }};
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(origin+"/profile?tab=game-accounts");
  await page.waitForSelector(".ga-empty");
  const geometry=()=>page.evaluate(()=>[scrollY,document.documentElement.clientWidth,getComputedStyle(document.documentElement).overflowY,document.querySelector(".cd-hub").getBoundingClientRect().left]);
  const before=await geometry();
  await page.click(".dg-header .dg-register");
  await page.waitForSelector(".dg-pp-backdrop.is-open");
  assert.deepEqual(await geometry(),before);
  await page.keyboard.press("Escape");
  assert.deepEqual(await geometry(),before);
  for(const player of ["12345678","87654321"]){
    await page.click(player==="12345678"?"[data-start]":"[data-add]");
    await page.selectOption(".ga-panel [name=game]","mobile-legends");
    for(const [key,value] of Object.entries({label:"Hesab "+player,playerId:player,serverId:"345",playerName:"Ayla"}))
      await page.fill(".ga-panel [name="+key+"]",value);
    await page.click(".ga-panel [type=submit]");
    await page.waitForSelector(".ga-card:has-text('"+player+"')");
  }
  await page.locator("[data-edit]").last().click();
  await page.fill(".ga-panel [name=label]","Əsas hesabım");
  await page.click(".ga-panel [type=submit]");
  await page.waitForSelector(".ga-card:has-text('Əsas hesabım')");
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:900});
    assert.equal(await page.locator(".ga-card").last().evaluate(el=>el.scrollWidth>el.clientWidth||el.getBoundingClientRect().right>innerWidth),false);
    if(process.env.PROFILE_SCREENSHOTS)await page.locator(".ga-card").last().screenshot({path:path.join(process.env.PROFILE_SCREENSHOTS,"game"+width+".png")});
  }
  await page.locator(".ga-card [data-copy]").last().click();
  await page.waitForFunction(()=>document.querySelector("[data-game-feedback]").textContent.includes("kopyalandı"));
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),"87654321");
  await page.locator("[data-buy]").last().click();
  await page.waitForURL("**#shop");
  await page.reload();
  await page.evaluate(()=>window.DigioneGame.mountLookup(document.body.appendChild(document.createElement("div")),{game:"mobile-legends",required:true}));
  await page.waitForSelector(".pg-saved-picker");
  assert.deepEqual(await page.evaluate(()=>window.DigioneGame.orderAccount("mobile-legends")),{playerId:"87654321",serverId:"345"});
  await page.evaluate(()=>{window.DigioneConfirm=async()=>true;});
  await page.locator(".ga-card [data-delete]").last().click();
  await page.waitForFunction(()=>document.querySelectorAll(".ga-card").length===1);
}));
