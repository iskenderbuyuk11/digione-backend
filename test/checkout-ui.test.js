import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import postcss from "postcss";

const read = path => fs.readFile(new URL("../../frontend/"+path, import.meta.url),"utf8");
const window = {DigioneShop:{products:[],getCart(){return{}},setCart(){},formatPrice:cents=>(cents/100).toFixed(2)+" ₼"}};
vm.runInNewContext(await read("assets/js/cart.js"),{window,document:{addEventListener(){}},location:{pathname:"/checkout"}});
vm.runInNewContext(await read("assets/js/checkout-result.js"),{window});
const {paymentCards}=window.DigioneCart, ui=window.DigioneCheckoutResult;
const order={id:"qa-order",number:123,created_at:"2026-12-21T12:00:00Z",payment_status:"paid",status:"completed",payment_method:"wallet",total_cents:850,items:[{name:"QA <script>",quantity:1,unit_cents:1000}],history:[{status:"completed",created_at:"2026-12-21T12:00:00Z"}],codes:[{productId:"qa",code:"TEST-ONLY"}]};

test("server payment methods have accessible radio cards; inactive and insufficient methods cannot be selected",()=>{
  const markup=paymentCards([{id:"wallet",name:"DIGIONE balansı ilə ödə",available:false,balanceCents:500,shortfallCents:350},{id:"manual",name:"Bank köçürməsi"}],[{id:"giftcard",name:"Giftcard.az",message:"Hazırlanır"}],"manual","paymentMethod","ct-checkout-form");
  assert.match(markup,/value="wallet"[^>]*disabled/);
  assert.match(markup,/Çatışmayan məbləğ: 3\.50/);
  assert.match(markup,/value="manual"[^>]*form="ct-checkout-form"[^>]*checked/);
  assert.match(markup,/ct-pay-card--pending" aria-disabled="true"/);
  assert.doesNotMatch(markup,/value="giftcard"/);
  assert.match(paymentCards([{id:"sandbox",name:"Test"}],[],"sandbox"),/TEST REJİMİ/);
});

test("only server paid status yields real success and confetti; every other state has its own heading",()=>{
  const paid=ui.orderMarkup(order,{celebrate:true});
  assert.match(paid,/Ödəniş uğurla tamamlandı!/);
  assert.match(paid,/ct-result-confetti/);
  assert.match(paid,/8,50 ₼/);
  assert.match(paid,/QA &lt;script&gt;/);
  assert.match(paid,/href="#order-tracking"/);
  assert.match(paid,/href="\/profile\?tab=orders"/);
  assert.match(paid,/TEST-ONLY/);
  for(const [payment_status,status,expected] of [["unpaid","pending","pending"],["failed","failed","failed"],["unpaid","cancelled","cancelled"],["refunded","refunded","refunded"],["paid","refund_pending","refund_pending"],["paid","failed","paid_attention"],["unpaid","completed","pending"]]){
    const state={...order,payment_status,status};
    assert.equal(ui.stateFor(state),expected);
    const markup=ui.orderMarkup(state,{celebrate:true});
    assert.match(markup,new RegExp(`data-result-state="${expected}"`));
    assert.doesNotMatch(markup,/Ödəniş uğurla tamamlandı!|ct-result-confetti/);
    if(payment_status!=="paid") assert.doesNotMatch(markup,/TEST-ONLY/);
  }
  assert.match(ui.statusMarkup("checking"),/Ödəniş yoxlanılır/);
  assert.match(ui.statusMarkup("error","<img>"),/&lt;img&gt;/);
});

test("Epoint uses the checkout receipt and distinguishes delayed and failed payments",()=>{
  const epoint = {...order,payment_method:"epoint"};
  const pending = ui.orderMarkup({...epoint,status:"pending",payment_status:"unpaid"});
  const failed = ui.orderMarkup({...epoint,status:"failed",payment_status:"failed"},{celebrate:true});
  assert.match(ui.orderMarkup(epoint), /Ödəniş uğurla tamamlandı!/);
  assert.match(pending,/Ödəniş hələ təsdiqlənməyib/);
  assert.match(failed,/Ödəniş təsdiqlənmədi/);
  assert.match(failed,/Epoint · Bank kartı/);
  assert.doesNotMatch(pending+failed+ui.statusMarkup("unknown"),/Ödəniş uğurla tamamlandı!|ct-result-confetti|TEST-ONLY/);
});

test("manual payment instructions and sandbox receipts preserve their distinct meanings",()=>{
  const unpaid=ui.orderMarkup({...order,payment_status:"unpaid",status:"pending",payment_method:"manual"},{instructions:"QA bank instruction"});
  assert.match(unpaid,/QA bank instruction/);
  assert.match(unpaid,/data-result-refresh/);
  assert.doesNotMatch(unpaid,/Ödənilmiş məbləğ/);
  const sandbox=ui.sandboxMarkup({test:true,status:"test_succeeded",number:"TST-1",totalCents:850,createdAt:order.created_at,items:[{name:"QA",unitCents:850,quantity:1}]});
  assert.match(sandbox,/TEST · REAL ÖDƏNİŞ DEYİL/);
  assert.doesNotMatch(sandbox,/Ödəniş uğurla tamamlandı!|ct-result-confetti|Sifarişimi izlə/);
  assert.match(ui.sandboxMarkup({status:"test_succeeded"}),/data-result-state="error"/);
});

test("checkout styles are scoped, fluid, support reduced motion and use existing icon symbols",async()=>{
  const css=postcss.parse(await read("assets/css/checkout.css"));
  assert.ok(css.nodes.some(n=>n.type==="atrule"&&n.params.includes("prefers-reduced-motion")));
  assert.ok(css.nodes.some(n=>n.type==="atrule"&&n.params.includes("980px")));
  const sprite=await read("assets/icons/lucide.svg");
  for(const id of ["wallet-cards","building-2","code-xml","gift","circle-check","shield-check","lock-keyhole","file-check","package-check","clock","info","history","x"]){assert.ok(sprite.includes(`id="${id}"`),id);}
  const html=await read("pages/customer.html");
  assert.match(html,/checkout\.css\?v=/);
  assert.ok(html.indexOf("checkout-result.js")<html.indexOf("account.js"));
});
