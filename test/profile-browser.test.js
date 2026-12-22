import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../../frontend/",import.meta.url));
const require=createRequire(import.meta.url);
const playwright=process.env.DIGIONE_PLAYWRIGHT_PATH,chrome=process.env.DIGIONE_CHROME_PATH;
test("Profile, frame, email and security controls across viewport sizes",{skip:!playwright||!chrome,timeout:90000},async()=>{
  const {chromium}=require(playwright);
  const browser=await chromium.launch({headless:true,executablePath:chrome,args:["--disable-background-networking","--no-first-run"]});
  try{
    const origin="https://profile.test";
    const template=(await fs.readFile(path.join(root,"pages/customer.html"),"utf8")).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace("</head>",["mobile-navigation.js","customer-auth.js","customer-dashboard.js"].map(f=>'<script src="/assets/js/'+f+'" defer></script>').join("")+"</head>");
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
  }finally{await browser.close();}
});
