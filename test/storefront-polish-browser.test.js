import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import path from "node:path";
const root=fileURLToPath(new URL("../../frontend/",import.meta.url));
const {DIGIONE_PLAYWRIGHT_PATH:driver,DIGIONE_CHROME_PATH:chrome}=process.env;

test("CMS exposes one song, a separate validated chime and no category banner", async () => {
  const {moduleMap, validateEntity} = await import("../src/modules.js");
  const fields = id => moduleMap.get(id).fields;
  assert.ok(!fields("categories").some(f=>f.key==="banner"));
  assert.deepEqual(fields("mood").filter(f=>f.type==="audio").map(f=>f.key),["superTrack","chimeTrack"]);
  const settings={enabled:false,volume:25,chimeEnabled:true,chimeTrack:"/uploads/audio/qa.mp3",chimeVolume:65};
  const result=validateEntity("mood",settings);
  for (const [key,value] of Object.entries(settings)) assert.equal(result[key],value);
  for (const invalid of [{chimeTrack:"http://insecure.invalid/qa.mp3"},{chimeTrack:"/uploads/audio/qa.html"},{chimeVolume:101},{chimeVolume:-1}]) {
    assert.throws(()=>validateEntity("mood",{...settings,...invalid}),error=>error.status===422);
  }
});

test("Storefront category, newsletter, logo, player input, notifications and confirmations",
  {skip: !driver || !chrome, timeout:60000}, async () => {
  const {chromium}=createRequire(import.meta.url)(driver);
  const browser=await chromium.launch({executablePath:chrome,args:["--mute-audio"]});
  try {
    const page=await browser.newPage({viewport:{width:360,height:800},reducedMotion:"reduce"});
    page.setDefaultTimeout(3500);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.stack));
    const source=await fs.readFile(path.join(root,"pages/kateqoriya.html"),"utf8");
    const scripts=["branding","category-ui","mobile-navigation","notifications","game-accounts","products","community-data","community","storefront","home-filters","category-page"];
    const html=source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"")
      .replace("</head>",scripts.map(s=>'<script defer src="/assets/js/'+s+'.js"></script>').join("")+
        '<link rel="stylesheet" href="/assets/css/product-page.css"></head>');
    await page.route("**/*",async r=>{
      const {pathname}=new URL(r.request().url());
      if(pathname==="/category/games") return r.fulfill({contentType:"text/html",body:html});
      if(pathname.startsWith("/assets/")) {
        const file=path.resolve(root,pathname.slice(1));
        if(file.startsWith(root)) return r.fulfill({path:file}).catch(()=>r.abort());
      }
      return r.abort();
    });
    await page.addInitScript(()=>{
      window.DigioneSite={settings:{},integrations:{emailAvailable:true},mood:{chimeVolume:23}};
      window.DigioneProducts=[];
      window.DigioneCategories=[{id:"games",name:"Games",url:"/category/games",active:true,banner:"/old.png"}];
      window.DigioneApi={session:async()=>null,request:async()=>({})};
      window.sent=[];
      window.DigioneCommunityService={subscribe:async ({email})=>{
        window.sent.push(email);
        await new Promise(resolve=>setTimeout(resolve,80));
        return {accepted:true};
      }};
      window.EventSource=class extends EventTarget {};
      const AudioClass=Audio;
      window.Audio=class extends AudioClass { constructor(){super();window.qaSound=this;} };
    });
    await page.goto("https://shop.test/category/games");
    assert.deepEqual(errors,[]);
    assert.equal(await page.locator(".dg-category-banner,.dg-deals__note").count(),0);
    await page.locator(".dg-category-layout").waitFor();
    assert.equal(await page.locator(".dg-category-sidebar").count(),0);
    await page.click(".dg-category-layout .dg-hf-trigger");
    await page.waitForSelector("dialog.dg-hf[open]");
    await page.click("[data-hf-close]");
    for(const width of [320,390,768,1280]){
      await page.setViewportSize({width,height:780});
      const rect=await page.locator(".dc-subscribe__field").boundingBox();
      assert.ok(rect.x>=0 && rect.x+rect.width<=width+1,"newsletter width "+width);
      const size=await page.locator(".dc-subscribe input").boundingBox();
      assert.ok(size.width>110,"email width "+width+" "+size.width);
      const logo=page.locator(".dg-header .dg-brand__logo");
      await logo.evaluate(img=>img.decode());
      await page.waitForFunction(()=>document.querySelector(".dg-header .dg-brand__logo").style.getPropertyValue("--logo-scale")>1);
    }
    await page.locator(".dc-subscribe input").fill("player@example.org");
    await page.locator("[data-subscribe]").evaluate(f=>{f.requestSubmit(); f.requestSubmit()});
    await page.waitForFunction(()=>!document.querySelector("[data-subscribe]").hasAttribute("aria-busy"));
    assert.deepEqual(await page.evaluate(()=>window.sent),["player@example.org"]);
    assert.equal(await page.locator(".dc-subscribe input").inputValue(),"");
    await page.evaluate(()=>{
      const wrapper=document.createElement("div");
      wrapper.className="pd-page";
      document.body.append(wrapper);
      window.DigioneGame.mountLookup(wrapper.appendChild(document.createElement("div")),{required:true});
    });
    await page.locator(".pg-lookup-input input").focus();
    assert.equal(await page.locator(".pg-lookup-input input").evaluate(n=>getComputedStyle(n).outlineStyle),"none");
    for (const accept of [false,true]) {
      await page.evaluate(()=>{window.answer=window.DigioneConfirm("Confirm?")});
      if(accept) await page.locator(".dg-confirm [value=yes]").click();
      else await page.keyboard.press("Escape");
      assert.equal(await page.evaluate(()=>window.answer),accept);
    }
    await page.evaluate(()=>{window.DigioneNotify.show({title:"QA",message:"QA"});});
    await page.waitForFunction(()=>window.qaSound.currentTime>0);
    assert.equal(await page.evaluate(()=>window.qaSound.volume),.23);
    await page.evaluate(()=>{
      history.replaceState(null,"","/bonuses");
      const root=document.createElement("section");
      root.dataset.account="";
      document.body.append(root);
      window.DigioneApi.request=async()=>({terms:{acceptedAt:"2026-12-01",rules:[]},rules:{active:true,percent:5},items:[],limit:10,total:0});
    });
    await page.addScriptTag({url:"/assets/js/bonuses.js"});
    await page.locator("#bonus-rules").waitFor();
    assert.equal(await page.locator("#bonus-rules details").count(),0);
    await page.locator("[data-bonus-calculator]").fill("123");
    assert.equal(await page.locator('#bonus-rules a[href="/rewards"]').count(),1);
    assert.deepEqual(errors,[]);
  } finally {await browser.close()}
});
