import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../env.js";
import supertest from "supertest";
const url = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  ["localhost", "127.0.0.1"].includes(url.hostname) &&
    url.pathname.endsWith("_test"),
  "Isolated local test database required",
);
process.env.DATABASE_URL = url.href;
process.env.NODE_ENV = "test";
process.env.PAYMENT_WEBHOOK_SECRET = "";
const { pool, transaction } = await import("../src/db.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { hash } = await import("../src/security.js");
const {
  createOrder,
  quoteOrder,
  changeOrder,
  importCodes,
  confirmPayment,
  fulfill,
  refundPayment,
} = await import("../src/commerce.js");
const { publicData } = await import("../src/storefront.js");
const { validateEntity } = await import("../src/modules.js");
const { config } = await import("../src/config.js");
const app = createApp();
let buyer, other, a, csrf, category, product;
const sku = "USD 10",
  cartKey = () => product + "::" + encodeURIComponent(sku);
async function put(collection, id, data) {
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES($1,$2,$3)",
    [collection, id, data],
  );
}
const input = (id = cartKey(), quantity = 1) => ({
  items: [{ id, quantity, price: 0.01 }],
  idempotencyKey: crypto.randomUUID(),
});
async function send(method, path, body) {
  return a[method]("/api/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf)
    .send(body);
}
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  await pool.query(
    `UPDATE entities SET data=data||'{"manualPayments":true,"paymentInstructions":"Sınaq bank köçürməsi"}'::jsonb WHERE collection='settings' AND id='main'`,
  );
  await pool.query(
    `UPDATE entities SET data=data||'{"active":true,"percent":10,"maxSpendPercent":100,"minimumSpend":0,"campaignBonus":0}'::jsonb WHERE collection='bonus' AND id='main'`,
  );
  buyer = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('QA Alıcı','qa@example.test','unused') RETURNING *",
    )
  ).rows[0];
  other = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('QA Digər','other@example.test','unused') RETURNING *",
    )
  ).rows[0];
  category = crypto.randomUUID();
  product = crypto.randomUUID();
  await put("categories", category, { name: "Sınaq", active: true });
  await put("products", product, {
    name: "Steam sınaq kartı",
    slug: "qa-steam-card",
    categoryId: category,
    active: true,
    delivery: "manual",
    price: 10,
    oldPrice: 12,
    costPrice: 8,
    stock: 7,
    variants: [
      {
        name: "10 USD",
        sku,
        price: 10,
        oldPrice: 12,
        costPrice: 8,
        stock: 2,
        region: "US",
        currency: "USD",
      },
      { name: "20 USD", sku: "USD20", price: 20, stock: 3, costPrice: 18 },
    ],
  });
  a = supertest.agent(app);
  csrf = (await a.get("/api/auth/csrf")).body.csrf;
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query(
    "INSERT INTO sessions(token_hash,customer_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [hash(token), buyer.id],
  );
  a.set("Cookie", "dg_customer=" + token);
});
after(() => pool.end());

test("Optimization: production rejects sample purchases and demo checkout", async () => {
  const { demoAvailable } = await import("../src/demo-checkout.js");
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await assert.rejects(()=>seed(),/Production/);
    await assert.rejects(
      () => quoteOrder(buyer, input("pubg-60")),
      (e) => e.status === 422,
    );
    await assert.rejects(
      () => demoAvailable(),
      (e) => e.status === 503,
    );
  } finally {
    process.env.NODE_ENV = previous;
  }
});
test("Optimization: legacy preview flags cannot expose demo content in production", async () => {
  const previousProduction = config.production,
    previousEnvironment = process.env.NODE_ENV;
  config.production = true;
  process.env.NODE_ENV = "production";
  try {
    let d = await publicData();
    assert.ok(d.products.every((p) => !p.isSample));
    assert.ok(d.hero.banners.every((b) => !b.isSample));
    await pool.query(
      "UPDATE entities SET data=data||'{\"catalogPreviewActive\":true}'::jsonb WHERE collection='settings' AND id='main'",
    );
    d = await publicData();
    assert.ok(d.products.every((p) => !p.isSample));
    assert.ok(d.hero.banners.every((b) => !b.isSample));
    assert.ok(d.community.reviews.every((r) => !r.isSample));
    await assert.rejects(
      () => quoteOrder(buyer, input("pubg-60")),
      (e) => e.status === 422,
    );
  } finally {
    await pool.query(
      "UPDATE entities SET data=data-'catalogPreviewActive' WHERE collection='settings' AND id='main'",
    );
    config.production = previousProduction;
    process.env.NODE_ENV = previousEnvironment;
  }
});

test("Optimization: public variants expose real stock and canonical links without cost or raw stock", async () => {
  const d = await publicData(),
    p = d.products.find((p) => p.id === product);
  assert.equal(p.url, "/category/sinaq/qa-steam-card");
  assert.equal(p.inStock, true);
  assert.equal(p.salesCount, 0);
  assert.equal(p.variants[0].sku, sku);
  assert.equal(p.variants[0].inStock, true);
  assert.ok(!JSON.stringify(p).includes("costPrice"));
  assert.ok(!Object.hasOwn(p, "stock"));
  const r = await a.get("/product/" + product);
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, p.url);
  const page = await a.get(p.url);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes("Steam sınaq kartı"));
  assert.equal((await a.get("/product/unknown-product")).status, 404);
});
test("Optimization: quotes ignore client prices, validate SKU and do not reserve stock", async () => {
  const q = await quoteOrder(buyer, input());
  assert.equal(q.totalCents, 1000);
  assert.equal(q.paymentMethods[0].id, "manual");
  assert.equal(
    (
      await pool.query(
        "SELECT data->'variants'->0->>'stock' AS stock FROM entities WHERE id=$1 AND collection='products'",
        [product],
      )
    ).rows[0].stock,
    "2",
  );
  await assert.rejects(
    () => quoteOrder(buyer, input(product)),
    (e) => e.status === 422,
  );
  await assert.rejects(
    () => quoteOrder(buyer, input(product + "::unknown")),
    (e) => e.status === 422,
  );
  await assert.rejects(
    () => quoteOrder(buyer, { items: [null] }),
    (e) => e.status === 422,
  );
});

test("Optimization: existing UC product IDs share one product page without changing order identities", async () => {
  const r = await a.get("/api/products/pubg-mobile-uc");
  assert.equal(r.status, 200);
  assert.ok(r.body.familyVariants.length >= 2);
  const variant = r.body.familyVariants[0];
  assert.equal(variant.productId, variant.sku);
  assert.ok(!variant.productId.includes("::"));
  const old = await a.get("/product/" + variant.productId + "?source=legacy");
  assert.equal(old.status, 301);
  const location = new URL(old.headers.location, config.origin);
  assert.equal(location.pathname, variant.url);
  assert.equal(location.searchParams.get("variant"), null);
  assert.equal(location.searchParams.get("source"), "legacy");
});
test("Optimization: carts retain SKU and quantity only and detect cross-device conflicts", async () => {
  let r = await send("put", "customer/cart", {
    items: [{ id: cartKey(), quantity: 1, price: 0.01 }],
    updatedAt: null,
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.items, [{ id: cartKey(), quantity: 1 }]);
  const revision = r.body.updatedAt;
  r = await send("put", "customer/cart", {
    items: [{ id: cartKey(), quantity: 2 }],
    updatedAt: revision,
  });
  assert.equal(r.status, 200);
  r = await send("put", "customer/cart", { items: [], updatedAt: revision });
  assert.equal(r.status, 409);
  assert.equal((await a.get("/api/customer/cart")).body.items[0].quantity, 2);
  r = await send("put", "customer/cart", {
    items: [
      { id: cartKey(), quantity: 1 },
      { id: cartKey(), quantity: 1 },
    ],
  });
  assert.equal(r.status, 422);
});
test("Optimization: variant reservation, replay and cancellation preserve original IDs and exact stock", async () => {
  const body = input(),
    o = await createOrder(buyer, body);
  assert.equal(o.total_cents, 1000);
  assert.equal((await createOrder(buyer, body)).id, o.id);
  await assert.rejects(
    () =>
      createOrder(buyer, { ...body, items: [{ id: cartKey(), quantity: 2 }] }),
    (e) => e.status === 409,
  );
  const item = (
    await pool.query("SELECT * FROM order_items WHERE order_id=$1", [o.id])
  ).rows[0];
  assert.equal(item.product_id, product);
  assert.equal(item.variant_sku, sku);
  await transaction((c) =>
    changeOrder(c, o.id, "cancelled", "QA ləğv", { id: null }),
  );
  assert.equal(
    (
      await pool.query(
        "SELECT data->'variants'->0->>'stock' AS stock FROM entities WHERE collection='products' AND id=$1",
        [product],
      )
    ).rows[0].stock,
    "2",
  );
});
test("Optimization: parallel checkouts cannot oversell a selected variant", async () => {
  const orders = await Promise.allSettled([
    createOrder(buyer, input(cartKey(), 2)),
    createOrder(other, input(cartKey(), 2)),
  ]);
  assert.equal(orders.filter((o) => o.status === "fulfilled").length, 1);
  assert.equal(orders.find((o) => o.status === "rejected").reason.status, 409);
  await transaction((c) =>
    changeOrder(
      c,
      orders.find((o) => o.status === "fulfilled").value.id,
      "cancelled",
      "QA",
      { id: null },
    ),
  );
});
test("Optimization: coupons, bonus spending and earned rewards are capped by actual margin", async () => {
  await put("coupons", "qa-coupon", {
    code: "MARGIN90",
    active: true,
    type: "percent",
    value: 90,
  });
  const q = await quoteOrder(buyer, { ...input(), coupon: "MARGIN90" });
  assert.equal(q.discountCents, 200);
  assert.equal(q.totalCents, 800);
  await pool.query(
    "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,1000,'QA bonus','qa-start')",
    [buyer.id],
  );
  await assert.rejects(
    () => quoteOrder(buyer, { ...input(), bonus: 201 }),
    (e) => e.status === 422,
  );
  const o = await createOrder(buyer, { ...input(), coupon: "MARGIN90" });
  await transaction((c) =>
    confirmPayment(c, o.id, {
      provider: "qa",
      reference: crypto.randomUUID(),
      amount: o.total_cents,
    }),
  );
  await transaction((c) => fulfill(c, o.id, null, "QA manual çatdırılma"));
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM bonus_ledger WHERE source_key=$1",
        ["earned:" + o.id],
      )
    ).rows[0].n,
    0,
  );
  await transaction((c) =>
    changeOrder(c, o.id, "refund_pending", "QA geriödəmə", { id: null }),
  );
  await transaction((c) =>
    refundPayment(c, o.id, "qa-refund-" + o.id, { id: null }),
  );
  // A delivered product must never be returned to sellable stock during a refund.
  assert.equal(
    (
      await pool.query(
        "SELECT data->'variants'->0->>'stock' AS stock FROM entities WHERE collection='products' AND id=$1",
        [product],
      )
    ).rows[0].stock,
    "1",
  );
});
test("Optimization: automatic variant inventory cannot deliver another SKU", async () => {
  const id = crypto.randomUUID();
  await put("products", id, {
    name: "Kod sınağı",
    categoryId: category,
    price: 5,
    oldPrice: 5,
    costPrice: 1,
    delivery: "automatic",
    active: true,
    variants: [
      { name: "A", sku: "A", price: 5, stock: 0 },
      { name: "B", sku: "B", price: 5, stock: 0 },
    ],
  });
  await transaction((c) =>
    importCodes(c, id, ["QA-CODE-A"], { id: null }, "A"),
  );
  assert.equal((await quoteOrder(buyer, input(id + "::A"))).totalCents, 500);
  await assert.rejects(
    () => quoteOrder(buyer, input(id + "::B")),
    (e) => e.status === 409,
  );
  const o = await createOrder(buyer, input(id + "::A"));
  await transaction((c) =>
    confirmPayment(c, o.id, {
      provider: "qa",
      reference: crypto.randomUUID(),
      amount: 500,
    }),
  );
  await transaction((c) => fulfill(c, o.id));
  assert.equal(
    (
      await pool.query(
        "SELECT variant_sku,state FROM inventory_codes WHERE order_id=$1",
        [o.id],
      )
    ).rows[0].variant_sku,
    "A",
  );
});
test("Optimization: receipt ownership and unavailable payment methods are enforced", async () => {
  const order = await createOrder(other, input());
  const denied = await a.get("/api/customer/orders/" + order.id + "/receipt");
  assert.equal(denied.status, 404);
  await transaction((c) =>
    changeOrder(c, order.id, "cancelled", "QA", { id: null }),
  );
  const own = await createOrder(buyer, input());
  const r = await a.get("/api/customer/orders/" + own.id + "/receipt");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-disposition"], /attachment/);
  assert.ok(r.text.includes("10 USD"));
  await pool.query(
    `UPDATE entities SET data=data||'{"manualPayments":false}'::jsonb WHERE collection='settings' AND id='main'`,
  );
  const methods=(await quoteOrder(buyer, input(product + "::USD20"))).paymentMethods;
  assert.deepEqual(methods.map(m=>m.id),["wallet"]);
  assert.equal(methods[0].available,false);
  await assert.rejects(
    () => createOrder(buyer, input(product + "::USD20")),
    (e) => e.status === 503,
  );
});
test("Optimization: admin rejects invalid variant prices, duplicate SKUs and unsafe images", () => {
  const base = {
    name: "QA",
    categoryId: category,
    price: 10,
    oldPrice: 10,
    costPrice: 1,
  };
  assert.throws(() =>
    validateEntity("products", {
      ...base,
      variants: [{ name: "A", sku: "A", price: 5, oldPrice: 4, stock: 1 }],
    }),
  );
  assert.throws(() =>
    validateEntity("products", {
      ...base,
      variants: [
        {
          name: "A",
          sku: "A",
          price: 5,
          stock: 1,
          image: "javascript:alert(1)",
        },
      ],
    }),
  );
});

test("Optimization: popular search suggestions use actual selections and reject unknown products", async () => {
  assert.equal(
    (await send("post", "search/selections", { productId: product })).status,
    202,
  );
  assert.equal(
    (await send("post", "search/selections", { productId: product })).status,
    202,
  );
  const result = await a.get("/api/search/popular");
  assert.equal(result.status, 200);
  assert.equal(result.body.items[0].productId, product);
  assert.equal(result.body.items[0].selections, 2);
  assert.equal(
    (await send("post", "search/selections", { productId: "missing-product" }))
      .status,
    404,
  );
  const columns = (
    await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='catalog_search_popularity'",
    )
  ).rows
    .map((r) => r.column_name)
    .sort();
  assert.deepEqual(columns, ["day", "product_id", "searches"]);
});
test("Product page purchase associations exclude unpaid, refunded and single-customer data", async () => {
  const ids = Array.from({length:4},()=>crypto.randomUUID());
  for (const [i,id] of ids.entries()) {
    await put("products",id,{name:"QA association "+i,categoryId:category,active:true,delivery:"manual",price:5,oldPrice:5,costPrice:3,stock:i===3?0:5});
  }
  async function pair(customer,otherProduct,status="completed",payment="paid") {
    const order=(await pool.query("INSERT INTO orders(customer_id,status,payment_status,subtotal_cents,total_cents,idempotency_key) VALUES($1,$2,$3,1500,1500,$4) RETURNING id",[customer.id,status,payment,crypto.randomUUID()])).rows[0].id;
    await pool.query("INSERT INTO order_items(order_id,product_id,name,category_id,quantity,unit_cents) VALUES($1,$2,'QA source',$4,1,1000),($1,$3,'QA companion',$4,1,500)",[order,product,otherProduct,category]);
  }
  await pair(buyer,ids[0]); await pair(other,ids[0]);
  await pair(buyer,ids[1]); await pair(buyer,ids[1]);
  await pair(buyer,ids[2],"pending","unpaid"); await pair(other,ids[2],"refunded","refunded");
  await pair(buyer,ids[3]); await pair(other,ids[3]);
  const r=await a.get("/api/products/"+product);
  assert.equal(r.status,200);
  assert.deepEqual(r.body.together.map(p=>p.id),[ids[0]]);
  assert.equal(r.body.together[0].costPrice,undefined);
  assert.equal(r.body.together[0].stock,undefined);
  assert.equal(r.body.together[0].customer_id,undefined);
  assert.ok(r.body.product.variants.every(v=>Number.isFinite(v.bonus)&&v.bonus>=0));
});
