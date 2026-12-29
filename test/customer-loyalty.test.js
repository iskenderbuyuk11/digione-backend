import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import supertest from "supertest";
import "../env.js";

const db = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  db.pathname.endsWith("_test") &&
    ["localhost", "127.0.0.1"].includes(db.hostname),
  "Only an isolated local test database may be used",
);
process.env.DATABASE_URL = db.href;
process.env.NODE_ENV = "test";
const { pool, transaction } = await import("../src/db.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { config } = await import("../src/config.js");
const { passwordHash } = await import("../src/security.js");
const { createOrder, quoteOrder, confirmPayment, changeOrder, refundPayment } =
  await import("../src/commerce.js");
const {
  loyaltyFor,
  loyaltyProgress,
  loyaltyReduction,
  lockLoyaltyPolicy,
  notifyPolicyUpgrades,
} = await import("../src/loyalty.js");
const { getConfig } = await import("../src/security.js");
const { validateEntity } = await import("../src/modules.js");
const { gameFields, gameAccountFingerprint } =
  await import("../src/game-profiles.js");
let first,
  second,
  admin,
  a,
  b,
  product = "qa-loyalty-product";
const password = "Local test only " + randomUUID();
async function login(email) {
  const agent = supertest.agent(createApp());
  const { body } = await agent.get("/api/auth/csrf");
  const response = await agent
    .post("/api/auth/customer/login")
    .set("Origin", config.origin)
    .set("X-CSRF-Token", body.csrf)
    .send({ email, password });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const session = await agent.get("/api/auth/customer/session");
  return { agent, csrf: session.body.csrf };
}
const send = (actor, method, path, body) =>
  actor.agent[method]("/api/customer/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", actor.csrf)
    .send(body);
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  await pool.query(
    "UPDATE company_legal_settings SET enforcement_enabled=false WHERE id=true",
  );
  await pool.query(
    `UPDATE entities SET data=data||'{"manualPayments":true,"maintenance":false,"paymentInstructions":"TEST","notificationsEnabled":true}'::jsonb WHERE collection='settings' AND id='main'`,
  );
  await pool.query(
    `UPDATE entities SET data=data||'{"active":true,"percent":0,"campaignBonus":0,"premiumThreshold":10,"eliteThreshold":50,"vipThreshold":150,"premiumDiscountPercent":10,"premiumBonusPercent":5}'::jsonb WHERE collection='bonus' AND id='main'`,
  );
  const hash = await passwordHash(password);
  for (const email of [
    "qa-loyalty-a@test.example",
    "qa-loyalty-b@test.example",
  ]) {
    const row = (
      await pool.query(
        "INSERT INTO customers(name,email,password_hash) VALUES('QA loyalty',$1,$2) RETURNING id",
        [email, hash],
      )
    ).rows[0];
    if (!first) first = row;
    else second = row;
  }
  admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('QA loyalty','qa-loyalty-admin@test.example',$1,'super_admin') RETURNING id,name",
      [hash],
    )
  ).rows[0];
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('categories','qa-loyalty-game',$1)",
    [{ name: "QA Mobile Legends", game: "mobile-legends", active: true }],
  );
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('products',$1,$2)",
    [
      product,
      validateEntity("products", {
        name: "QA ID topup",
        categoryId: "qa-loyalty-game",
        price: 10,
        oldPrice: 10,
        costPrice: 2,
        stock: 10,
        active: true,
        delivery: "manual",
        playerIdRequirement: "required",
      }),
    ],
  );
  a = await login("qa-loyalty-a@test.example");
  b = await login("qa-loyalty-b@test.example");
});
after(async () => pool.end());

test("game profiles CRUD is private, validates fields and never accepts passwords", async () => {
  const body = {
    game: "mobile-legends",
    label: "Main account",
    playerName: "Oyunçu",
    playerId: "123456789",
    serverId: "1234",
  };
  assert.equal(
    (await supertest(createApp()).get("/api/customer/game-accounts")).status,
    401,
  );
  assert.equal(
    (await send(a, "post", "game-accounts", { ...body, serverId: "" })).status,
    422,
  );
  assert.equal(
    (
      await send(a, "post", "game-accounts", {
        ...body,
        password: "not stored",
      })
    ).status,
    422,
  );
  const saved = await send(a, "post", "game-accounts", body);
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const id = saved.body.id;
  assert.equal((await a.agent.get("/api/customer/game-accounts")).body.rows[0].playerName, body.playerName);
  assert.equal((await send(a, "post", "game-accounts", body)).status, 409);
  assert.equal(
    (await b.agent.get("/api/customer/game-accounts")).body.rows.length,
    0,
  );
  assert.equal(
    (
      await send(b, "patch", "game-accounts/" + id, {
        ...body,
        label: "Intruder",
      })
    ).status,
    404,
  );
  assert.equal((await send(b, "delete", "game-accounts/" + id)).status, 404);
  assert.equal(
    (
      await send(a, "patch", "game-accounts/" + id, {
        ...body,
        label: "Edited",
      })
    ).body.label,
    "Edited",
  );
  assert.equal(
    (await a.agent.get("/api/customer/game-accounts")).body.rows[0].serverId,
    "1234",
  );
  assert.equal((await send(a, "delete", "game-accounts/" + id)).status, 200);
  assert.equal(
    (await a.agent.get("/api/customer/game-accounts")).body.rows.length,
    0,
  );
});

test("paid completed orders qualify once, refund removes spend, tier pricing and bonus snapshot are server-controlled", async () => {
  const make = () => ({
    items: [{ id: product, quantity: 1 }],
    gameAccounts: {
      "mobile-legends": { playerId: "123456789", serverId: "1234" },
    },
    idempotencyKey: randomUUID(),
  });
  await assert.rejects(createOrder(first, { ...make(), gameAccounts: {} }), {
    status: 422,
  });
  const input = make(),
    order = await createOrder(first, input);
  assert.equal(order.total_cents, 1000);
  assert.equal((await loyaltyFor(first.id)).name, "Standart");
  assert.equal((await createOrder(first, input)).id, order.id);
  const item = (
    await pool.query("SELECT game_account FROM order_items WHERE order_id=$1", [
      order.id,
    ])
  ).rows[0].game_account;
  assert.equal(item.serverId, "1234");
  assert.equal(item.verified, false);
  const pay = async (o) =>
    transaction((c) =>
      confirmPayment(c, o.id, {
        provider: "test",
        reference: randomUUID(),
        amount: o.total_cents,
      }),
    );
  await pay(order);
  assert.equal((await loyaltyFor(first.id)).spentCents, 0);
  await transaction((c) =>
    changeOrder(c, order.id, "completed", "Delivered test", admin),
  );
  assert.equal((await loyaltyFor(first.id)).name, "Premium");
  assert.equal((await loyaltyFor(second.id)).spentCents, 0);
  await pay(order);
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM notifications WHERE customer_id=$1 AND title='Yeni hesab səviyyəsi'",
          [first.id],
        )
      ).rows[0].count,
    ),
    1,
  );
  const quote = await quoteOrder(first, make());
  assert.equal(quote.loyaltyDiscountCents, 100);
  assert.equal(quote.totalCents - quote.feeCents, 900);
  const next = await createOrder(first, make());
  assert.equal(next.total_cents, 900);
  assert.equal(Number(next.loyalty_bonus_percent), 5);
  await pay(next);
  await transaction((c) =>
    changeOrder(c, next.id, "completed", "Delivered test", admin),
  );
  assert.equal(
    (
      await pool.query("SELECT amount FROM bonus_ledger WHERE source_key=$1", [
        "earned:" + next.id,
      ])
    ).rows[0].amount,
    45,
  );
  await transaction((c) => refundPayment(c, order.id, randomUUID(), admin));
  assert.equal((await loyaltyFor(first.id)).name, "Standart");
  assert.equal((await loyaltyFor(first.id)).spentCents, 900);
  await transaction(async (client) => {
    await lockLoyaltyPolicy(client);
    const old = await getConfig("bonus", client),
      updated = { ...old, premiumThreshold: 5 };
    await client.query(
      "UPDATE entities SET data=$1 WHERE collection='bonus' AND id='main'",
      [updated],
    );
    await notifyPolicyUpgrades(client, old, updated);
  });
  assert.equal((await loyaltyFor(first.id)).name, "Premium");
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM notifications WHERE customer_id=$1 AND title='Yeni hesab səviyyəsi'",
          [first.id],
        )
      ).rows[0].count,
    ),
    2,
  );
});

test("thresholds, margin floor and game fingerprint validation", () => {
  assert.equal(loyaltyProgress(150000, {}).name, "VIP");
  assert.equal(loyaltyReduction(1000, 50, 20, 100), 30);
  assert.throws(
    () =>
      validateEntity("bonus", {
        premiumThreshold: 100,
        eliteThreshold: 90,
        vipThreshold: 150,
      }),
    { status: 422 },
  );
  assert.throws(
    () => gameFields("mobile-legends", { playerId: "123456", serverId: "bad" }),
    { status: 422 },
  );
  assert.deepEqual(
    gameAccountFingerprint({
      gameAccount: { playerId: "123456", verificationToken: "old" },
    }),
    gameAccountFingerprint({
      gameAccounts: {
        "pubg-mobile": { playerId: "123456", verificationToken: "new" },
      },
    }),
  );
});
test("login top-ups require the selected item's account and preserve it on replay", async () => {
  const id = "qa-login-product";
  const productData = validateEntity("products", {name:"Login test",categoryId:"qa-loyalty-game",
    oldPrice:10,price:10,stock:8,delivery:"manual",active:true,loginTopup:true,playerIdRequirement:"required"});
  await pool.query("INSERT INTO entities(collection,id,data) VALUES('products',$1,$2)",[id,productData]);
  const input = {items:[{id,quantity:1}],idempotencyKey:randomUUID()};
  await quoteOrder(first,input);
  await assert.rejects(createOrder(first,input),{status:422});
  const login = {method:"E-poçt",identifier:"player@example.org"};
  const request = {...input,loginAccounts:{[id]:login}};
  const order = await createOrder(first,request);
  assert.equal((await createOrder(first,request)).id,order.id);
  const item = (await pool.query("SELECT game_account FROM order_items WHERE order_id=$1",[order.id])).rows[0];
  assert.deepEqual(item.game_account.login,login);
  await assert.rejects(createOrder(first,{...request,loginAccounts:{[id]:{...login,identifier:"other@example.org"}}}),{status:409});
  await pool.query("UPDATE entities SET data=data||$2::jsonb WHERE collection='products' AND id=$1",[id,{loginTopup:false,playerIdRequirement:"none"}]);
  await createOrder(first,{...input,idempotencyKey:randomUUID()});
  const profile = await send(a,"post","game-accounts",{game:"clash-royale",label:"Main",playerId:"#QJ2"});
  assert.equal(profile.status,201,JSON.stringify(profile.body));
  assert.equal(profile.body.playerId,"#QJ2");
});

test("FPAY hosted checkout verifies result fields and settles repeated callbacks once", async t => {
  Object.assign(process.env,{FPAY_USERNAME:"qa",FPAY_AUTH_KEY:"test-only",FPAY_ENABLED:"true",FPAY_MERCHANT_NAME:"qa-shop"});
  const {createHash,createHmac}=await import("node:crypto");
  const paymentKey=randomUUID();
  let outgoing, amount;
  const {startFpay}=await import("../src/fpay-orders.js");
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const path=new URL(url).pathname;
    const body=JSON.parse(options.body);
    const digest=createHash("sha256").update(options.body).digest("hex");
    assert.equal(options.headers["X-Signature"],createHmac("sha256","test-only").update([options.headers["X-Timestamp"],"POST",path,digest].join(".")).digest("hex"));
    if(path==="/get-payment-key"){
      outgoing=body;
      return Response.json({status:"OK",data:{paymentKey,redirectUrl:"https://ecommerce.fpay.az/pay/"+paymentKey}});
    }
    assert.equal(path,"/result");
    return Response.json({status:"OK",data:{paymentKey,merchantTransactionId:outgoing.merchantTransactionId,
      amount,merchantName:"qa-shop",currency:"AZN",transactionType:"SMS",status:"SUCCESS"}});
  });
  const cart={items:[{id:product,quantity:1}],paymentMethod:"fizza",idempotencyKey:randomUUID(),
    gameAccounts:{"mobile-legends":{playerId:"123456789",serverId:"1234"}}};
  const option=(await quoteOrder(second,cart)).paymentMethods.find(m=>m.id==="fizza");
  assert.equal(option.available,true);
  cart.expectedTotalCents=option.totalCents;
  await pool.query("UPDATE customers SET phone='+994500000000' WHERE id=$1",[second.id]);
  const stock = async () => (await pool.query(
    "SELECT (data->>'stock')::int AS count FROM entities WHERE collection='products' AND id=$1", [product],
  )).rows[0].count;
  const initial = await stock();
  const abandoned = await createOrder(second,{...cart,idempotencyKey:randomUUID()});
  assert.equal(await stock(), initial);
  await transaction(client => changeOrder(client, abandoned.id, "cancelled", "test", {id:null}));
  assert.equal(await stock(), initial);
  const order=await createOrder(second,cart);
  assert.equal(await stock(), initial);
  assert.equal((await startFpay(order.id)).redirectUrl,"https://ecommerce.fpay.az/pay/"+paymentKey);
  assert.equal(outgoing.amount,option.totalCents);
  const app=supertest(createApp());
  amount=1;
  await app.get("/api/payments/fpay/result/"+paymentKey).expect(422);
  assert.equal(await stock(), initial);
  amount=option.totalCents;
  await app.get("/api/payments/fpay/result/"+paymentKey).expect(200);
  await app.get("/api/payments/fpay/return/"+paymentKey).expect(303);
  assert.equal(await stock(), initial - 1);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM payments WHERE order_id=$1 AND provider='fizza'",[order.id])).rows[0].n,1);

  await pool.query("UPDATE entities SET data=jsonb_set(data,'{stock}','1') WHERE collection='products' AND id=$1", [product]);
  const competing = await Promise.all([1, 2].map(() =>
    createOrder(second, { ...cart, idempotencyKey: randomUUID() })));
  assert.equal(await stock(), 1);
  const results = await Promise.all(competing.map(o => transaction(client =>
    confirmPayment(client, o.id, { provider: "fizza", reference: randomUUID(), amount: o.total_cents }))));
  assert.equal(results.filter(result => result.needsRefund).length, 1);
  assert.equal(await stock(), 0);
  const loser = competing[results.findIndex(result => result.needsRefund)];
  const pending = (await pool.query("SELECT * FROM orders WHERE id=$1", [loser.id])).rows[0];
  assert.equal(pending.status, "refund_pending");
  assert.equal(pending.stock_allocated, false);
  const { releaseOrder } = await import("../src/commerce.js");
  await transaction(client => releaseOrder(client, pending));
  assert.equal(await stock(), 0);
});
