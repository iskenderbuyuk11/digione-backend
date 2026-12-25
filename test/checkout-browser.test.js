// Optional real Chromium regression test; all requests are intercepted and
// fixture data is synthetic. No connection to DIGIONE or payment providers.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url), root=fileURLToPath(new URL("../../frontend/",import.meta.url));
const playwright=process.env.DIGIONE_PLAYWRIGHT_PATH;
const chrome=process.env.DIGIONE_CHROME_PATH;
const fixtureOrigin="https://checkout.test";
const mime={".css":"text/css", ".js":"application/javascript", ".svg":"image/svg+xml", ".png":"image/png", ".webp":"image/webp", ".jpg":"image/jpeg", ".woff2":"font/woff2"};

test("Chromium checkout: native selection, mobile sizes, one POST, refresh, status and sandbox",{skip:!playwright||!chrome,timeout:90000},async()=>{
  const {chromium}=require(playwright);
  const browser=await chromium.launch({executablePath:chrome,headless:true,args:["--disable-background-networking","--disable-component-update","--disable-sync","--no-first-run","--no-default-browser-check","--disable-features=OptimizationHints,MediaRouter"]});
  try {
    const template=(await fs.readFile(path.join(root,"pages/customer.html"),"utf8")).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"").replace(/<html lang="az">/,'<html lang="az" data-theme="dark">').replace("</head>",['cart.js','checkout-result.js','order-tools.js','account.js'].map(f=>`<script src="/assets/js/${f}" defer></script>`).join("")+"</head>");
    const context=await browser.newContext({viewport:{width:1440,height:960},reducedMotion:"reduce",serviceWorkers:"block"});
    await context.route("**/*",async route=>{
      const url=new URL(route.request().url());
      if(url.href==="https://bank.example.test/pay"){await route.fulfill({contentType:"text/html",body:"Simulated bank"});return;}
      if(url.origin!==fixtureOrigin){await route.abort();return;}
      if(url.pathname==="/checkout"){await route.fulfill({contentType:"text/html",body:template});return;}
      const file=path.resolve(root,"."+url.pathname);
      const base=path.resolve(root)+path.sep;
      if(!file.startsWith(base)) {await route.abort();return;}
      if(!mime[path.extname(file)]){await route.fulfill({status:404,body:""});return;}
      try{await route.fulfill({contentType:mime[path.extname(file)],body:await fs.readFile(file)});}catch{await route.fulfill({status:404,body:""});}
    });
    await context.addInitScript(()=>{
      const fixture={id:"qa",name:"DIGIONE QA · Rəqəmsal hədiyyə",cents:1000,oldCents:1200,savedCents:200,image:"/assets/brands/steam.svg",delivery:"automatic"};
      let cart={qa:1};
      window.DigioneShop={products:[fixture],getCart:()=>({...cart}),setCart(value){cart={...value};document.dispatchEvent(new Event("digione:shop-update"));},formatPrice:n=>(n/100).toFixed(2).replace(".",",")+" ₼",productUrl:()=>"/product/qa"};
      window.__qaCalls=[];
      window.__qaMode=sessionStorage.getItem("qa-mode")||"wallet";
      window.__qaStatus=sessionStorage.getItem("qa-status")||"paid";
      const order=()=>({id:window.__qaMode==="manual"?"qa-manual":"qa-order",number:12345,created_at:"2026-12-21T12:00:00Z",payment_method:window.__qaMode==="epoint"?"epoint":window.__qaMode==="manual"?"manual":"wallet",payment_status:window.__qaStatus,status:window.__qaStatus==="paid"?"completed":window.__qaStatus==="failed"?"failed":window.__qaStatus==="cancelled"?"cancelled":"pending",total_cents:850,items:[{...fixture,quantity:1,unit_cents:1000}],history:[{status:"pending",created_at:"2026-12-21T12:00:00Z"}],codes:window.__qaStatus==="paid"?[{productId:"qa",code:"SYNTHETIC-QA"}]:[]});
      window.DigioneApi={refreshSession:async()=>({id:"qa-user"}),async request(endpoint,options={}){
        window.__qaCalls.push({endpoint,body:options.body});
        if(endpoint==="customer/summary")return {customer:{id:"qa-user"},balance:0,walletBalanceCents:5000,manualPayments:true,paymentInstructions:"QA bank instruction"};
        if(endpoint==="customer/extensions/features")return {};
        if(endpoint.startsWith("upsell?"))return {rows:[]};
        if(endpoint==="customer/checkout/quote")return {totalCents:850,subtotalCents:1000,discountCents:150,loyaltyDiscountCents:0,paymentMethods:window.__qaMode==="epoint"?[{id:"epoint",name:"Epoint"}]:window.__qaMode==="sandbox"?[{id:"sandbox",name:"Test ödənişi"}]:[{id:"wallet",name:"DIGIONE balansı ilə ödə",balanceCents:window.__qaMode==="insufficient"?500:5000,available:window.__qaMode!=="insufficient",shortfallCents:window.__qaMode==="insufficient"?350:0},{id:"manual",name:"Bank köçürməsi"}],pendingPaymentMethods:[{id:"giftcard",name:"Giftcard.az",message:"İnteqrasiya hazırlanır"}]};
        if(endpoint==="customer/orders"){sessionStorage.setItem("qa-posts",String(Number(sessionStorage.getItem("qa-posts")||0)+1));await new Promise(r=>setTimeout(r,130));if(window.__qaMode==="epoint" && options.body.expectedTotalCents===850 && options.body.paymentMethod==="epoint")return {order:order(),redirectUrl:"https://bank.example.test/pay"};return {order:{id:"qa-order"}};}
        if(endpoint==="customer/orders/qa-order"||endpoint==="customer/orders/qa-manual")return order();
        if(endpoint==="customer/sandbox-payments")return {testPayment:{id:"qa-test"}};
        if(endpoint==="customer/sandbox-payments/qa-test")return {testPayment:{test:true,status:"test_succeeded",number:"TST-1",totalCents:850,createdAt:order().created_at,items:[{name:"QA",unitCents:850,quantity:1}]}};
        throw Error("Unexpected fixture endpoint "+endpoint);
      }};
    });
    const page=await context.newPage(),errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(fixtureOrigin+"/checkout");
    await page.locator('.ct-pay-card--wallet input').waitFor({state:"attached"});
    assert.equal(await page.locator('.ct-pay-card--wallet input').isChecked(),true);
    assert.equal(await page.locator('.ct-pay-card--pending input').count(),0);
    await page.locator('.ct-pay-card--manual').click();
    assert.equal(await page.locator('.ct-pay-card--manual input').isChecked(),true);
    await page.locator('.ct-pay-card--wallet').click();
    assert.equal(await page.locator('.ct-pay-card--wallet input').isChecked(),true);
    assert.equal(await page.locator("[name=coupon]").evaluate(el=>el.form?.id),"ct-checkout-form");
    assert.equal(await page.locator(".ct-pay-card--wallet input").evaluate(el=>el.form?.id),"ct-checkout-form");
    await page.locator("[name=coupon]").fill("QA-CODE");
    await page.waitForFunction(()=>window.__qaCalls.some(c=>c.endpoint==="customer/checkout/quote"&&c.body.coupon==="QA-CODE"));
    await page.locator("button.ct-submit").waitFor({state:"visible"});
    await page.waitForFunction(()=>!document.querySelector("button.ct-submit").disabled);
    for(const width of [320,390,768,1024,1440]){
      await page.setViewportSize({width,height:960});
      assert.equal(await page.locator(".ct-checkout-host").evaluate(el=>el.scrollWidth>el.clientWidth),false,`checkout overflow ${width}`);
      assert.equal(await page.locator(".ct-pay-panel").evaluate(el=>el.scrollWidth>el.clientWidth),false,`payment overflow ${width}`);
    }
    if(process.env.DIGIONE_QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.DIGIONE_QA_SCREENSHOTS,"checkout-desktop.png"),fullPage:false});
    await page.setViewportSize({width:390,height:900});
    if(process.env.DIGIONE_QA_SCREENSHOTS){await page.locator(".ct-pay-panel").scrollIntoViewIfNeeded();await page.screenshot({path:path.join(process.env.DIGIONE_QA_SCREENSHOTS,"checkout-mobile.png")});}
    await page.locator("button.ct-submit").evaluate(b=>{b.click();b.click();});
    await page.locator('[data-result-state="paid"]').waitFor();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem("qa-posts")),"1");
    const submitted=await page.evaluate(()=>window.__qaCalls.find(c=>c.endpoint==="customer/orders").body);
    assert.equal(submitted.expectedTotalCents,850);
    assert.equal(submitted.paymentMethod,"wallet");
    assert.equal(submitted.coupon,"QA-CODE");
    assert.ok(submitted.idempotencyKey.length>=16);
    assert.equal(await page.locator(".ct-result-confetti").evaluate(el=>getComputedStyle(el).display),"none");
    await page.reload();await page.locator('[data-result-state="paid"]').waitFor();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem("qa-posts")),"1");
    for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:960});assert.equal(await page.locator(".ct-result-page").evaluate(el=>el.scrollWidth>el.clientWidth),false,`result overflow ${width}`);}
    if(process.env.DIGIONE_QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.DIGIONE_QA_SCREENSHOTS,"success-desktop.png")});
    await page.emulateMedia({reducedMotion:"no-preference"});
    assert.equal(await page.locator(".ct-result-confetti").count(),0);
    assert.equal(await page.locator("[data-result-heading]").textContent(),"Sifariş qəbzi");
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.evaluate(()=>document.documentElement.dataset.theme="light");
    assert.equal(await page.locator(".ct-result-page").evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await page.evaluate(()=>document.documentElement.dataset.theme="dark");
    await page.locator('a[href="#order-tracking"]').click();
    assert.ok(page.url().endsWith("#order-tracking"));
    const tracking=page.locator("#order-tracking");
    assert.equal(await tracking.locator('[aria-current="step"] strong').innerText(),"Tamamlanıb");
    assert.equal(await tracking.locator(".ct-tool-icon svg").count(),4);
    for(const width of [1440,390,320]){
      await page.setViewportSize({width,height:900});
      assert.equal(await tracking.evaluate(el=>el.scrollWidth>el.clientWidth),false);
      if(process.env.DIGIONE_QA_SCREENSHOTS)await tracking.screenshot({path:path.join(process.env.DIGIONE_QA_SCREENSHOTS,"tracking"+width+".png")});
    }
    await tracking.locator('[data-operation="refresh"]').click();
    await tracking.getByText("Status yoxlanıldı.").waitFor({timeout:4000});
    assert.ok(await page.evaluate(()=>scrollY>0));
    await page.setViewportSize({width:390,height:900});await page.evaluate(()=>scrollTo(0,0));
    if(process.env.DIGIONE_QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.DIGIONE_QA_SCREENSHOTS,"success-mobile.png")});
    await page.evaluate(()=>{sessionStorage.setItem("qa-mode","insufficient");});await page.goto(fixtureOrigin+"/checkout");await page.locator('.ct-pay-card--wallet input').waitFor({state:"attached"});
    assert.equal(await page.locator('.ct-pay-card--wallet input').isDisabled(),true);assert.equal(await page.locator('.ct-pay-card--manual input').isChecked(),true);
    await page.evaluate(()=>{sessionStorage.setItem("qa-mode","manual");sessionStorage.setItem("qa-status","unpaid");});await page.goto(fixtureOrigin+"/checkout");await page.locator('.ct-pay-card--manual').click();await page.locator("button.ct-submit").click();await page.locator('[data-result-state="pending"]').waitFor();
    assert.match(await page.locator('.ct-result-instructions').textContent(),/QA bank instruction/);
    await page.evaluate(()=>{window.__qaStatus="paid";});await page.locator('[data-result-refresh]').click();await page.locator('[data-result-state="paid"]').waitFor();
    for(const status of ["failed","cancelled","refunded"]){await page.evaluate(s=>sessionStorage.setItem("qa-status",s),status);await page.reload();await page.locator(`[data-result-state="${status}"]`).waitFor();assert.equal(await page.locator(".ct-result-confetti").count(),0);}
    await page.evaluate(()=>sessionStorage.setItem("qa-mode","sandbox"));await page.goto(fixtureOrigin+"/checkout");await page.locator('.ct-pay-card--sandbox input').waitFor({state:"attached"});await page.locator("button.ct-submit").click();await page.locator('[data-result-state="test"]').waitFor();assert.match(await page.locator('.ct-result-hero').textContent(),/REAL ÖDƏNİŞ DEYİL/);
    await page.evaluate(()=>{sessionStorage.setItem("qa-mode","epoint");sessionStorage.setItem("qa-status","failed");});
    await page.goto(fixtureOrigin+"/checkout");
    await page.locator(".ct-pay-card--epoint").click();
    await page.locator("button.ct-submit").click();
    await page.waitForURL("https://bank.example.test/pay");
    // Even a success URL cannot override a failed server response.
    await page.goto(fixtureOrigin+"/checkout?epoint=success");
    await page.locator('[data-result-state="failed"]').waitFor();
    assert.equal(page.url(),fixtureOrigin+"/checkout?order=qa-order");
    assert.match(await page.locator(".ct-result-hero").textContent(),/Ödəniş təsdiqlənmədi/);
    assert.equal(await page.locator(".ct-result-page").evaluate(el=>el.scrollWidth>el.clientWidth),false);
    if(process.env.DIGIONE_QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.DIGIONE_QA_SCREENSHOTS,"epoint-failed.png")});
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.evaluate(()=>sessionStorage.setItem("qa-status","paid"));
    await page.reload();
    await page.locator('[data-result-state="paid"]').waitFor();
    assert.match(await page.locator(".ct-result-hero").textContent(),/Ödəniş uğurla tamamlandı/);
    const fireworks=page.locator("canvas.ct-result-confetti");
    await fireworks.waitFor({timeout:3000});
    assert.equal(await fireworks.evaluate(c=>getComputedStyle(c).pointerEvents),"none");
    await page.waitForFunction(()=>{
      const c=document.querySelector("canvas.ct-result-confetti");
      if(!c)return false;
      const ctx=c.getContext("2d");
      return [0,Math.floor(c.width*.75)].every(x=>new Uint32Array(ctx.getImageData(x,0,Math.floor(c.width/4),c.height).data.buffer).some(n=>n));
    });
    await page.waitForTimeout(620);
    if(process.env.DIGIONE_QA_SCREENSHOTS)await page.screenshot({path:path.join(process.env.DIGIONE_QA_SCREENSHOTS,"epoint-success.png")});
    await fireworks.waitFor({state:"detached",timeout:5000});
    await context.grantPermissions(["clipboard-read","clipboard-write"],{origin:fixtureOrigin});
    await page.click("[data-ticket-copy]");
    await page.waitForSelector("[data-ticket-copy].is-copied");
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),"DGN-12345");
    await page.goto(fixtureOrigin+"/checkout?epoint=error");
    await page.getByText("Sifariş müəyyən edilmədi").waitFor();
    assert.deepEqual(errors,[]);
    await context.close();
  }finally{await browser.close();}
});
