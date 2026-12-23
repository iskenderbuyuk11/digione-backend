import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import supertest from "supertest";
import "../env.js";
const database = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  database.pathname.endsWith("_test") &&
    ["127.0.0.1", "localhost"].includes(database.hostname),
  "Isolated local test database only",
);
process.env.DATABASE_URL = database.href;
process.env.NODE_ENV = "test";
process.env.TELEGRAM_BOT_TOKEN = "";
process.env.TELEGRAM_CHAT_ID = "";
const { pool, transaction } = await import("../src/db.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { config } = await import("../src/config.js");
const { passwordHash, encrypt } = await import("../src/security.js");
const {
  createOrder,
  confirmPayment,
  fulfill,
  refundPayment,
  changeOrder,
  orderDetails,
} = await import("../src/commerce.js");
const { familyBalanceAfter } = await import("../src/commerce-extensions.js");
const {
  scanTelegramCatalog,
  drainTelegram,
  processTelegramUpdate,
  telegramConfig,
} = await import("../src/telegram.js");
const { validateEntity } = await import("../src/modules.js");
const password = "Phase two test " + randomUUID(),
  product = "qa-stage2-digital",
  cheap = "qa-stage2-extra",
  out = "qa-stage2-out";
let a, b, c, admin, familyId, unpaid;
async function customer(name) {
  const email = name + "@test.example",
    row = (
      await pool.query(
        "INSERT INTO customers(name,email,password_hash) VALUES($1,$2,$3) RETURNING id,name",
        [name, email, await passwordHash(password)],
      )
    ).rows[0];
  const agent = supertest.agent(createApp()),
    csrf = (await agent.get("/api/auth/csrf")).body.csrf;
  const result = await agent
    .post("/api/auth/customer/login")
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf)
    .send({ email, password });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return {
    ...row,
    agent,
    csrf: (await agent.get("/api/auth/customer/session")).body.csrf,
  };
}
const request = (actor, method, path, body) =>
  actor.agent[method]("/api/customer/extensions/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", actor.csrf)
    .send(body);
const policy = (section, data) =>
  pool.query(
    "UPDATE extension_settings SET data=data||$2::jsonb WHERE section=$1",
    [section, data],
  );
const order = (customer, extras = {}) =>
  createOrder(customer, {
    items: [{ id: product, quantity: 1 }],
    idempotencyKey: randomUUID(),
    ...extras,
  });
const pay = (o) =>
  transaction((client) =>
    confirmPayment(client, o.id, {
      provider: "test",
      reference: randomUUID(),
      amount: o.total_cents,
    }),
  );
const complete = (o) => transaction((client) => fulfill(client, o.id));
const refund = (o) =>
  transaction((client) => refundPayment(client, o.id, randomUUID(), admin));
const balance = async () =>
  (
    await pool.query(
      "SELECT balance_points,debt_points FROM families WHERE id=$1",
      [familyId],
    )
  ).rows[0];
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  await pool.query(
    "UPDATE company_legal_settings SET enforcement_enabled=false WHERE id=true",
  );
  await pool.query(
    'UPDATE entities SET data=data||\'{"manualPayments":true,"maintenance":false,"notificationsEnabled":true,"paymentInstructions":"QA TEST ONLY"}\'::jsonb WHERE collection=\'settings\' AND id=\'main\'',
  );
  await pool.query(
    "UPDATE entities SET data=data||'{\"active\":false}'::jsonb WHERE collection='bonus' AND id='main'",
  );
  admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('QA stage2','qa-stage2-admin@test.example',$1,'super_admin') RETURNING id,name",
      [await passwordHash(password)],
    )
  ).rows[0];
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('categories','qa-stage2',$1)",
    [{ name: "QA extensions", active: true }],
  );
  for (const [id, price, stock, delivery] of [
    [product, 10, 0, "automatic"],
    [cheap, 2.5, 5, "manual"],
    [out, 2.5, 0, "manual"],
  ]) {
    await pool.query(
      "INSERT INTO entities(collection,id,data) VALUES('products',$1,$2)",
      [
        id,
        validateEntity("products", {
          name: id,
          categoryId: "qa-stage2",
          price,
          oldPrice: price,
          costPrice: 1,
          stock,
          active: true,
          delivery,
          playerIdRequirement: "none",
        }),
      ],
    );
  }
  for (let i = 0; i < 15; i++)
    await pool.query(
      "INSERT INTO inventory_codes(product_id,ciphertext,fingerprint) VALUES($1,$2,$3)",
      [product, encrypt("QA-CODE-" + i), randomUUID()],
    );
  a = await customer("qa-stage2-a");
  b = await customer("qa-stage2-b");
  c = await customer("qa-stage2-c");
});
after(() => pool.end());
test("family ownership, one-use invites and private history", async () => {
  assert.equal(
    (await supertest(createApp()).get("/api/customer/extensions/family"))
      .status,
    401,
  );
  const made = await request(a, "post", "family", { name: "QA Family" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  familyId = made.body.id;
  assert.equal(
    (await request(b, "post", "family", { name: "qa family" })).status,
    409,
  );
  const invite = await request(a, "post", "family/invites", {});
  assert.equal(invite.status, 201, JSON.stringify(invite.body));
  assert.equal(
    (await request(b, "post", "family/join", { token: invite.body.token }))
      .status,
    200,
  );
  assert.equal(
    (await request(c, "post", "family/join", { token: invite.body.token }))
      .status,
    409,
  );
  assert.equal(
    (await request(b, "delete", "family/members/" + a.id)).status,
    403,
  );
  assert.equal((await request(c, "get", "family")).body.family, null);
  assert.equal((await request(b, "get", "family")).body.members.length, 2);
});
test("family bonuses only on paid completion, spending, refund and idempotency", async () => {
  await policy("family-bonuses", {
    earnPercent: 10,
    maxSpendPercent: 50,
    spendRole: "owner",
  });
  const earned = await order(b);
  assert.equal((await balance()).balance_points, 0);
  await pay(earned);
  assert.equal((await balance()).balance_points, 0);
  await complete(earned);
  await pay(earned);
  await complete(earned);
  assert.equal((await balance()).balance_points, 100);
  await assert.rejects(order(b, { familyBonus: 50 }), { status: 422 });
  const spending = await order(a, { familyBonus: 100 });
  assert.equal(spending.total_cents, 900);
  assert.equal((await balance()).balance_points, 0);
  await refund(earned);
  assert.deepEqual(await balance(), { balance_points: 0, debt_points: 100 });
  await transaction((client) =>
    changeOrder(client, spending.id, "cancelled", "QA cancel", admin),
  );
  assert.deepEqual(await balance(), { balance_points: 0, debt_points: 0 });
  const ledger = (await request(a, "get", "family")).body.ledger;
  assert.equal(ledger.length, 4);
  assert.deepEqual(familyBalanceAfter(0, 20, 25), { balance: 5, debt: 0 });
});
test("gift direct and link: payment gates, anonymous sender, exclusive claim and secret codes", async () => {
  const direct = await order(a, {
    gift: {
      mode: "account",
      recipientId: b.id,
      anonymous: true,
      message: "QA gift",
    },
  });
  assert.equal((await request(b, "get", "gifts")).body.rows.length, 0);
  const pending = (await request(a, "get", "gifts")).body.rows[0];
  assert.equal(pending.status, "pending");
  assert.equal(
    (await request(b, "post", "gifts/claim", { id: pending.id })).status,
    409,
  );
  await pay(direct);
  await complete(direct);
  assert.equal((await orderDetails(direct.id, a.id)).codes, undefined);
  const ready = (await request(b, "get", "gifts")).body.rows[0];
  assert.equal(ready.senderName, "Anonim");
  assert.equal(ready.status, "ready");
  assert.equal(
    (await request(c, "post", "gifts/claim", { id: ready.id })).status,
    404,
  );
  assert.equal(
    (await request(b, "post", "gifts/claim", { id: ready.id })).status,
    200,
  );
  assert.equal(
    (await request(b, "post", "gifts/claim", { id: ready.id })).status,
    409,
  );
  assert.equal(
    (await request(a, "get", "gifts/" + ready.id + "/codes")).status,
    404,
  );
  assert.match(
    (await request(b, "get", "gifts/" + ready.id + "/codes")).body.codes[0]
      .code,
    /^QA-CODE-/,
  );
  const linked = await order(a, { gift: { mode: "link" } });
  assert.equal(
    (await request(a, "get", "gifts")).body.rows.find(
      (g) => g.order_id === linked.id,
    ).token,
    undefined,
  );
  await pay(linked);
  await complete(linked);
  const g = (await request(a, "get", "gifts")).body.rows.find(
    (g) => g.order_id === linked.id,
  );
  assert.match(g.token, /^[a-f0-9]{64}$/);
  const claims = await Promise.all([
    request(b, "post", "gifts/claim", { token: g.token }),
    request(c, "post", "gifts/claim", { token: g.token }),
  ]);
  assert.deepEqual(claims.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (await request(a, "get", "gifts")).body.rows.find((x) => x.id === g.id)
      .token,
    undefined,
  );
  await refund(linked);
  assert.equal(
    (
      await request(
        claims[0].status === 200 ? b : c,
        "get",
        "gifts/" + g.id + "/codes",
      )
    ).status,
    404,
  );
  await assert.rejects(
    createOrder(a, {
      items: [{ id: cheap, quantity: 1 }],
      idempotencyKey: randomUUID(),
      gift: { mode: "link" },
    }),
    { status: 422 },
  );
});
test("upsell uses actual price, availability, exclusion and feature toggles", async () => {
  await policy("upsell", {
    productIds: [cheap, out],
    minPrice: 2,
    maxPrice: 3,
  });
  const app = supertest(createApp()),
    r = await app.get("/api/upsell?items=" + product);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(
    r.body.rows.map((x) => [x.id, x.price]),
    [[cheap, 2.5]],
  );
  assert.equal(
    (await app.get("/api/upsell?items=" + cheap)).body.rows.length,
    0,
  );
  assert.equal(
    (await app.get("/api/upsell?items=" + product + "&gift=1")).body.rows
      .length,
    0,
  );
  await policy("upsell", { enabled: false });
  assert.equal(
    (await app.get("/api/upsell?items=" + product)).body.rows.length,
    0,
  );
});
test("Telegram catalog baseline, deduplication, retry and fixed chat using mocks only", async () => {
  await policy("telegram-catalog", { enabled: true });
  let p = {
    id: "qa",
    name: "QA",
    price: 2.5,
    oldPrice: 3,
    inStock: true,
    image: "",
    url: "/product/qa",
    variants: [],
  };
  const data = () => Promise.resolve({ products: [p] });
  await scanTelegramCatalog(data);
  p = { ...p, inStock: false };
  await scanTelegramCatalog(data);
  await scanTelegramCatalog(data);
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM telegram_outbox WHERE bot='catalog'",
        )
      ).rows[0].count,
    ),
    1,
  );
  const env = {
    TELEGRAM_CATALOG_BOT_TOKEN: "123456:" + "x".repeat(30),
    TELEGRAM_CATALOG_CHAT_ID: "-10012345",
  };
  const calls = [];
  const mock = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return new Response(
      JSON.stringify(
        calls.length === 1
          ? { ok: false, error_code: 429, parameters: { retry_after: 1 } }
          : { ok: true, result: { message_id: 1 } },
      ),
      { status: calls.length === 1 ? 429 : 200 },
    );
  };
  assert.equal(await drainTelegram("catalog", { env, fetcher: mock }), 0);
  await pool.query(
    "UPDATE telegram_outbox SET next_attempt_at=now() WHERE bot='catalog'",
  );
  assert.equal(await drainTelegram("catalog", { env, fetcher: mock }), 1);
  assert.equal(await drainTelegram("catalog", { env, fetcher: mock }), 0);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((x) => x.chat_id === "-10012345"));
  assert.ok(calls.every((x) => x.entities[0].type === "bold"));
  p = { ...p, inStock: true, image: "https://digione.az/image.png" };
  await scanTelegramCatalog(data);
  assert.equal(
    await drainTelegram("catalog", {
      env,
      fetcher: async (_, options) => {
        const body = JSON.parse(options.body);
        calls.push(body);
        if (body.photo)
          return Response.json({ ok: false, error_code: 400 }, { status: 400 });
        return Response.json({ ok: true, result: {} });
      },
    }),
    1,
  );
  assert.equal(calls[2].caption, calls[3].text);
  assert.deepEqual(calls[2].caption_entities, calls[3].entities);
  assert.match(calls[3].text, /🟢 Yenidən stokda/);
});
test("Telegram order outbox, denied unknown admin, no fake payment and replay protection", async () => {
  await policy("telegram-orders", { enabled: true, commands: true });
  unpaid = await order(a);
  const cfg = telegramConfig("orders", {
    TELEGRAM_ADMIN_BOT_TOKEN: "123:" + "x".repeat(30),
    TELEGRAM_ADMIN_CHAT_ID: "-10042",
    TELEGRAM_ADMIN_USERS: JSON.stringify({ 101: admin.id }),
  });
  const update = (id, from, chat, text) => ({
    update_id: id,
    message: {
      date: Math.floor(Date.now() / 1000),
      chat: { id: chat },
      from: { id: from },
      text,
    },
  });
  await processTelegramUpdate(
    update(1, 999, -10042, "/status DGN-" + unpaid.number + " completed fake"),
    cfg,
  );
  await processTelegramUpdate(update(2, 101, -999, "/orders"), cfg);
  await processTelegramUpdate(
    update(3, 101, -10042, "/status DGN-" + unpaid.number + " completed fake"),
    cfg,
  );
  await processTelegramUpdate(
    update(3, 101, -10042, "/status DGN-" + unpaid.number + " completed fake"),
    cfg,
  );
  const record = (
    await pool.query("SELECT status,payment_status FROM orders WHERE id=$1", [
      unpaid.id,
    ])
  ).rows[0];
  assert.equal(record.payment_status, "unpaid");
  assert.notEqual(record.status, "completed");
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM telegram_outbox WHERE event_key='telegram-reply:3'",
        )
      ).rows[0].count,
    ),
    1,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM telegram_outbox WHERE event_type='newOrder' AND payload->>'orderId'=$1",
          [unpaid.id],
        )
      ).rows[0].count,
    ),
    1,
  );
  await processTelegramUpdate(
    update(4, 101, -10042, "/order DGN-" + unpaid.number),
    cfg,
  );
  const calls = [];
  await drainTelegram("orders", {
    env: {
      TELEGRAM_ADMIN_BOT_TOKEN: cfg.token,
      TELEGRAM_ADMIN_CHAT_ID: cfg.chatId,
    },
    fetcher: async (_, options) => {
      calls.push(JSON.parse(options.body));
      return Response.json({ ok: true, result: {} });
    },
  });
  const first = calls.find((x) =>
    x.text.startsWith("✅ Yeni rəqəmsal sifariş"),
  );
  assert.match(first.text, /📦 Məhsul: qa-stage2-digital/);
  assert.ok(first.entities.some((e) => e.type === "code"));
  assert.ok(
    calls.some(
      (x) =>
        x.text.startsWith("🧾 Sifariş məlumatları") && x.entities.length > 1,
    ),
  );
  assert.ok(
    calls.every(
      (x) => x.chat_id === cfg.chatId && !x.text.includes("QA-CODE-"),
    ),
  );
});

test("Security login and test sendMessage requests both conceal IP and location", async (t) => {
  const express = (await import("express")).default;
  const { setTimeout: delay } = await import("node:timers/promises");
  process.env.TELEGRAM_BOT_TOKEN = "123:fake-test-token";
  process.env.TELEGRAM_CHAT_ID = "-10042";
  t.after(() => {
    process.env.TELEGRAM_BOT_TOKEN = "";
    process.env.TELEGRAM_CHAT_ID = "";
  });
  const { adminSecurityRouter, recordAdminSecurityEvent } =
    await import("../src/admin-security.js?mockTelegram");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://api.ipapi.is/")
      return Response.json({
        location: { city: "Bakı", country: "Azərbaycan" },
      });
    assert.match(url, /fake-test-token\/sendMessage$/);
    calls.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  });
  const ip = "192.0.2.74";
  const app = express();
  app.use((req, res, next) => {
    req.admin = { ...admin, role_id: "super_admin" };
    Object.defineProperty(req.socket, "remoteAddress", {
      value: ip,
      configurable: true,
    });
    next();
  });
  app.use(adminSecurityRouter());
  await supertest(app).post("/test-telegram").expect(200);
  await recordAdminSecurityEvent(
    { socket: { remoteAddress: ip }, ip },
    "login_success",
    "success",
    { adminId: admin.id },
  );
  for (let i = 0; i < 50 && calls.length < 2; i++) await delay(10);
  assert.equal(calls.length, 2);
  for (const body of calls) {
    assert.equal(body.chat_id, "-10042");
    assert.deepEqual(
      body.entities
        .filter((e) => e.type === "spoiler")
        .map((e) => body.text.slice(e.offset, e.offset + e.length)),
      [ip, "Bakı, Azərbaycan"],
    );
  }
});

test("admin offer pricing is rechecked in checkout and gift reports never contain codes", async () => {
  const express = (await import("express")).default;
  const {extensionsAdmin}=await import("../src/extensions-admin.js");
  const app=express();
  app.use(express.json(),(req,res,next)=>{
    req.admin={...admin,role_id:"super_admin"};
    next();
  },extensionsAdmin);
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));
  const client=supertest(app), store=supertest(createApp());
  const rule={id:randomUUID(),mainId:product,productId:cheap,enabled:true,kind:"percent",value:20,startsAt:null,endsAt:null};
  const settings={enabled:true,automatic:false,minPrice:2,maxPrice:3,productIds:[],offers:[rule]};
  await client.patch("/upsell").send({...settings,offers:[{...rule,value:90}]}).expect(422);
  await client.patch("/upsell").send(settings).expect(200);
  const suggested=await store.get("/api/upsell?items="+product).expect(200);
  assert.equal(suggested.body.rows[0].price,2);
  const cart=await store.get("/api/upsell?items="+product+","+cheap).expect(200);
  assert.deepEqual(cart.body.applied,[{id:cheap,cents:200}]);
  const bought=await order(a,{items:[{id:product,quantity:1},{id:cheap,quantity:1}]});
  assert.equal(bought.subtotal_cents,1200);
  await pay(bought);
  const report=await client.get("/upsell").expect(200);
  assert.equal(report.body.stats[0].id,rule.id);
  assert.equal(Number(report.body.stats[0].cents),200);
  const standalone=await order(b,{items:[{id:cheap,quantity:1}]});
  assert.equal(standalone.subtotal_cents,250);
  const gifts=await client.get("/gifts?direction=received&mode=account").expect(200);
  assert.ok(gifts.body.rows.length);
  assert.ok(gifts.body.rows.every(g=>g.claimed_at && g.items.length));
  assert.doesNotMatch(gifts.text,/token_|ciphertext|QA-CODE/);
});
