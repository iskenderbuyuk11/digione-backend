import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../../frontend/",import.meta.url));
const require=createRequire(import.meta.url);
const playwright=process.env.DIGIONE_PLAYWRIGHT_PATH,chrome=process.env.DIGIONE_CHROME_PATH;
test("Leaderboard, reward badge, profile IDs and responsive filter interactions in Chromium",{skip:!playwright||!chrome,timeout:90000},async()=>{
  const {chromium}=require(playwright);
  const browser=await chromium.launch({headless:true,executablePath:chrome,args:["--disable-background-networking","--no-first-run"]});
  try{
    const origin="https://leaderboard.test";
    const template=(await fs.readFile(path.join(root,"index.html"),"utf8")).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace("</head>",["mobile-navigation.js","customer-auth.js","leaderboard.js","home-filters.js","legal-client.js"].map(f=>'<script src="/assets/js/'+f+'" defer></script>').join("")+"</head>").replace("</body>",'<footer data-site-footer><div class="dc-footer-grid"></div></footer></body>');
    const ctx=await browser.newContext({reducedMotion:"reduce",viewport:{width:1440,height:960},serviceWorkers:"block"});
    await ctx.route("**/*",async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==="/api/legal/cookies")return route.fulfill({contentType:"application/json",body:JSON.stringify({choices:{necessary:true}})});
      if(url.pathname==="/api/legal/company")return route.fulfill({contentType:"application/json",body:JSON.stringify({company:{status:"QA",legalName:"QA Merchant",taxId:"1234567890",address:"Test address",email:"merchant@test.invalid"},documentSlugs:["privacy"]})});
      if(url.pathname==="/")return route.fulfill({contentType:"text/html",body:template});
      const f=path.resolve(root,"."+url.pathname), ext=path.extname(f);
      const type={".css":"text/css",".js":"application/javascript",".svg":"image/svg+xml",".webp":"image/webp",".png":"image/png",".woff2":"font/woff2"}[ext];
      if(!type||!f.startsWith(path.resolve(root)+path.sep))return route.fulfill({status:404,body:""});
      try{return route.fulfill({contentType:type,body:await fs.readFile(f)});}catch{return route.fulfill({status:404,body:""});}
    });
    await ctx.addInitScript(()=>{
      window.qaReady=true;
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async value=>{window.qaCopied=value;}}});
      window.DigioneApi={
        session:async()=>({id:"internal-uuid",public_id:"100001",name:"Ayla Test",email:"qa@test.invalid"}),
        request:async endpoint=>{
          if(endpoint==="rewards/ready")return {ready:window.qaReady};
          if(endpoint.startsWith("leaderboard"))return {rows:[{rank:1,totalCents:endpoint.endsWith("all")?145025:2050,name:endpoint.endsWith("all")?"Bora":"Ayla",avatar:null},{rank:2,totalCents:1400,name:"Cavid",avatar:null},{rank:3,totalCents:999,name:"Deniz",avatar:null}]};
          if(endpoint==="customer/overview")return {walletBalanceCents:1000,unreadNotifications:1};
          return {};
        }
      };
      window.DigioneCategoryUI={imageMarkup:()=>""};
    });
    const page=await ctx.newPage();
    await page.goto(origin);
    await page.locator(".dg-leaderboard-row").first().waitFor();
    assert.equal(await page.locator(".dg-leaderboard-row").count(),3);
    assert.equal(await page.locator(".rank-1 .dg-leaderboard-total").textContent(),"20,50 ₼");
    await page.locator(".lg-footer-trader").waitFor();
    assert.equal(await page.locator(".lg-footer-trader").getByText("QA Merchant").count(),1);
    assert.equal(await page.locator(".lg-footer-trader").getByText("Telefon",{exact:true}).count(),0);
    const trader=page.locator(".lg-footer-trader");
    const details=trader.locator("details");
    const compactHeight=(await trader.boundingBox()).height;
    assert.equal(await details.getAttribute("open"),null);
    assert.equal(await details.getByText("Test address",{exact:true}).isVisible(),false);
    await details.locator("summary").click();
    assert.equal(await details.getByText("Test address",{exact:true}).isVisible(),true);
    assert.equal(await details.getByRole("link",{name:"Tam rekvizitlər"}).getAttribute("href"),"/legal#sahibkar");
    await details.locator("summary").click();
    assert.ok((await trader.boundingBox()).height<=compactHeight+1);
    await page.getByRole("button",{name:"VÖEN kopyala"}).click();
    assert.equal(await page.evaluate(()=>window.qaCopied),"1234567890");
    assert.equal(await page.locator("[data-lg-copy-status]").textContent(),"Kopyalandı.");
    assert.ok((await trader.boundingBox()).height<=compactHeight+1,"copy feedback must not expand footer");
    await page.getByRole("button",{name:"Bütün zamanlar",exact:true}).click();
    await page.locator(".dg-leaderboard-row").first().getByText("Bora").waitFor();
    assert.match(await page.locator(".rank-1 .dg-leaderboard-total").textContent(),/1.?450,25 ₼/);
    await page.locator(".dg-auth-profile > [data-reward-indicator]").waitFor();
    assert.match(await page.locator(".dg-pp-meta").textContent(),/100001/);
    assert.doesNotMatch(await page.locator(".dg-pp-meta").textContent(),/internal-uuid/);
    await page.evaluate(async()=>{window.qaReady=false; await window.DigioneRewardBadge.refresh();});
    assert.equal(await page.locator(".dg-auth-profile > [data-reward-indicator]").isHidden(),true);
    await page.evaluate(()=>{
      let state={type:"all",category:"",min:"",max:"",sort:"featured",query:"",region:"",stock:"all",discount:false};
      window.DigioneHomeFilters({section:document.querySelector("#all-products"),categories:[{id:"steam",name:"Steam",order:1}],products:[{cents:2000}],get:()=>state,match:()=>[],apply:d=>{state=d;window.qaFilter=d;}});
    });
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:900});
      await trader.scrollIntoViewIfNeeded();
      const traderBox=await trader.boundingBox();
      assert.ok(traderBox.height<=170,"compact requisites at "+width+"px: "+traderBox.height);
      assert.ok(traderBox.x>=0 && traderBox.x+traderBox.width<=width+1,"requisites overflow at "+width+"px");
      await page.locator("[data-leaderboard]").scrollIntoViewIfNeeded();
      assert.equal(await page.locator("[data-leaderboard]").isVisible(),true,"leaderboard "+width);
      const [gold,silver,bronze] = await page.locator(".dg-leaderboard-avatar").evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().toJSON()));
      assert.ok(silver.right < gold.left && gold.right < bronze.left && gold.top < silver.top,"podium "+width);
      await page.locator(".dg-hf-trigger").click();
      const dialog=page.locator(".dg-hf");
      await dialog.waitFor();
      const box=await dialog.boundingBox();
      assert.ok(box.x>=-1 && box.x+box.width<=width+1,"dialog bounds "+width);
      assert.ok(await dialog.locator("legend").first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize))>=15);
      await dialog.locator('input[name="category"][value="steam"]').check();
      await dialog.locator("[data-hf-apply]").click();
      assert.equal(await page.evaluate(()=>window.qaFilter.category),"steam");
      await page.locator(".dg-hf-trigger").click();
      await dialog.locator("[data-hf-reset]").click();
      await dialog.locator("[data-hf-apply]").click();
      assert.equal(await page.evaluate(()=>window.qaFilter.category),"");
    }
    await page.evaluate(async()=>{window.qaReady=true;await window.DigioneRewardBadge.refresh();});
    await page.locator('.dg-mobile-tab[href="/profile"] [data-reward-indicator]').waitFor();
    const mobile = await ctx.newPage();
    await mobile.setViewportSize({width:390,height:844});
    await mobile.goto(origin);
    await mobile.locator('.dg-mobile-tab[href="/profile"] [data-reward-indicator]').waitFor();
    assert.equal(await mobile.locator('.dg-mobile-tab[href="/profile"] [data-reward-indicator]').isVisible(),true);
    await mobile.close();
    assert.equal(await page.locator('.dg-mobile-tab[href="/profile"] [data-reward-indicator]').isVisible(),true);
    await page.evaluate(async()=>{window.qaReady=false;await window.DigioneRewardBadge.refresh();});
    assert.equal(await page.locator('.dg-mobile-tab[href="/profile"] [data-reward-indicator]').isHidden(),true);
  }finally{await browser.close();}
});
