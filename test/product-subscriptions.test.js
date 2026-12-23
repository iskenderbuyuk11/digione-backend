import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import "../env.js";
const db = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  db.pathname.endsWith("_test") &&
    ["localhost", "127.0.0.1"].includes(db.hostname),
);
process.env.DATABASE_URL = db.href;
process.env.NODE_ENV = "test";
const { pool, transaction } = await import("../src/db.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createOrder, confirmPayment, changeOrder, refundPayment } =
  await import("../src/commerce.js");
const { listCustomerSubscriptions, extendPeriod, subscriptionPlan } =
  await import("../src/product-subscriptions.js");
const { validateEntity } = await import("../src/modules.js");
const { passwordHash } = await import("../src/security.js");
let customer, other, product, admin;
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  await pool.query(
    "UPDATE company_legal_settings SET enforcement_enabled=false WHERE id=true",
  );
  await pool.query(
    `UPDATE entities SET data=data||'{"manualPayments":true,"maintenance":false,"paymentInstructions":"TEST bank transfer"}'::jsonb WHERE collection='settings' AND id='main'`,
  );
  const hash = await passwordHash("QA only password " + randomUUID());
  customer = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Subscription test','subscription@test.example',$1) RETURNING id",
      [hash],
    )
  ).rows[0];
  other = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Other customer','other-subscription@test.example',$1) RETURNING id",
      [hash],
    )
  ).rows[0];
  admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('QA','subscription-admin@test.example',$1,'super_admin') RETURNING id,name",
      [hash],
    )
  ).rows[0];
  const category = "qa-sub-category";
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('categories',$1,$2)",
    [category, { name: "QA", active: true }],
  );
  product = "qa-sub-product";
  const data = validateEntity("products", {
    name: "QA subscription",
    categoryId: category,
    price: 10,
    oldPrice: 10,
    costPrice: 2,
    stock: 10,
    active: true,
    delivery: "manual",
    isSubscription: "yes",
    subscriptionDuration: 1,
    subscriptionUnit: "month",
    subscriptionRenewalPrice: 7,
    subscriptionExpiryAction: "expired",
  });
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('products',$1,$2)",
    [product, data],
  );
});
after(async () => pool.end());
test("calendar duration clamps February and subscription fields validate", () => {
  assert.equal(
    extendPeriod("2024-01-31T12:00:00Z", 1, "month").toISOString(),
    "2024-02-29T12:00:00.000Z",
  );
  assert.equal(
    extendPeriod("2024-02-29T12:00:00Z", 1, "year").toISOString(),
    "2025-02-28T12:00:00.000Z",
  );
  assert.equal(subscriptionPlan({ isSubscription: "no" }, 100), null);
  assert.throws(
    () =>
      subscriptionPlan({ isSubscription: "yes", subscriptionDuration: 0 }, 100),
    { status: 422 },
  );
});
test("paid purchase, ownership, renewal idempotency, cancellation and refund", async () => {
  const order = await createOrder(customer, {
    items: [{ id: product, quantity: 2 }],
    idempotencyKey: randomUUID(),
  });
  assert.equal((await listCustomerSubscriptions(customer.id)).length, 0);
  await assert.rejects(
    transaction((c) =>
      confirmPayment(c, order.id, {
        provider: "test",
        reference: randomUUID(),
        amount: 1,
      }),
    ),
    { status: 422 },
  );
  const payment = (id, amount, reference) =>
    transaction((c) =>
      confirmPayment(c, id, { provider: "test", reference, amount }),
    );
  await payment(order.id, order.total_cents, "initial");
  await payment(order.id, order.total_cents, "initial-duplicate");
  const original = await listCustomerSubscriptions(customer.id);
  assert.equal(original.length, 2);
  assert.equal(original[0].history.length, 1);
  assert.equal(original[0].renewal_cents, 700);
  assert.equal((await listCustomerSubscriptions(other.id)).length, 0);
  const s = original[0],
    renewalSubscriptionId = s.id,
    idempotencyKey = randomUUID();
  await assert.rejects(
    createOrder(other, { renewalSubscriptionId, idempotencyKey }),
    { status: 404 },
  );
  const r = await createOrder(customer, {
    renewalSubscriptionId,
    idempotencyKey,
  });
  assert.equal(r.total_cents, 700);
  await assert.rejects(
    createOrder(customer, {
      items: [{ id: product, quantity: 1 }],
      idempotencyKey,
    }),
    { status: 409 },
  );
  assert.equal(
    (await createOrder(customer, { renewalSubscriptionId, idempotencyKey })).id,
    r.id,
  );
  assert.equal(
    (
      await createOrder(customer, {
        renewalSubscriptionId,
        idempotencyKey: randomUUID(),
      })
    ).id,
    r.id,
  );
  let updated = (await listCustomerSubscriptions(customer.id)).find(
    (x) => x.id === s.id,
  );
  assert.equal(+updated.expires_at, +s.expires_at);
  // Parallel duplicate callbacks cannot extend the period twice.
  await Promise.all([
    payment(r.id, 700, "renewal"),
    payment(r.id, 700, "renewal-duplicate"),
  ]);
  updated = (await listCustomerSubscriptions(customer.id)).find(
    (x) => x.id === s.id,
  );
  assert.equal(+updated.expires_at, +extendPeriod(s.expires_at, 1, "month"));
  assert.equal(updated.history.length, 2);
  const next = await createOrder(customer, {
    renewalSubscriptionId,
    idempotencyKey: randomUUID(),
  });
  const stockBefore = (
    await pool.query(
      "SELECT data->>'stock' AS stock FROM entities WHERE collection='products' AND id=$1",
      [product],
    )
  ).rows[0].stock;
  await transaction((c) =>
    changeOrder(c, next.id, "cancelled", "Test cancellation", admin),
  );
  const stockAfter = (
    await pool.query(
      "SELECT data->>'stock' AS stock FROM entities WHERE collection='products' AND id=$1",
      [product],
    )
  ).rows[0].stock;
  assert.equal(stockAfter, stockBefore);
  await payment(next.id, 700, "late");
  assert.equal(
    (await listCustomerSubscriptions(customer.id)).find((x) => x.id === s.id)
      .history.length,
    2,
  );
  await transaction((c) => refundPayment(c, r.id, "test-refund", admin));
  updated = (await listCustomerSubscriptions(customer.id)).find(
    (x) => x.id === s.id,
  );
  assert.equal(updated.current_status, "suspended");
  assert.ok(updated.history.some((h) => h.refunded_at));
  await assert.rejects(
    createOrder(customer, {
      renewalSubscriptionId,
      idempotencyKey: randomUUID(),
    }),
    { status: 409 },
  );
});

test("subscription management checks permissions, records changes and notifies only the owner",async()=>{
  const express=(await import("express")).default;
  const request=(await import("supertest")).default;
  const {subscriptionAdmin}=await import("../src/product-subscriptions.js");
  const app=express();
  let role="super_admin";
  app.use(express.json(),(req,res,next)=>{
    req.admin={...admin,role_id:role};
    next();
  },subscriptionAdmin);
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));
  const client=request(app);
  const list=await client.get("/?q=subscription&status=active").expect(200);
  assert.equal(list.body.stats.active,1);
  const row=list.body.rows[0],url="/"+row.id;
  role="viewer";
  await client.patch(url).send({extendDays:12}).expect(403);
  role="super_admin";
  await client.patch(url).send({extendDays:0}).expect(422);
  await client.patch(url).send({extendDays:12}).expect(200);
  await client.patch(url).send({duration:1,unit:"month",renewalCents:900,autoRenew:false,expiryAction:"expired"}).expect(200);
  const changed=(await listCustomerSubscriptions(customer.id)).find(s=>s.id===row.id);
  assert.equal(+changed.expires_at,+extendPeriod(row.expires_at,12,"day"));
  assert.equal(changed.renewal_cents,900);
  const message=randomUUID();
  await client.post(url+"/notify").send({message}).expect(200);
  const {rows}=await pool.query("SELECT customer_id FROM notifications WHERE message=$1",[message]);
  assert.deepEqual(rows,[{customer_id:customer.id}]);
  await client.patch(url).send({status:"cancelled"}).expect(200);
  const events=await client.get(url+"/events").expect(200);
  assert.equal(events.body.rows.length,4);
});
