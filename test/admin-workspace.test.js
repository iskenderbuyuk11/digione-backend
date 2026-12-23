import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import supertest from "supertest";
import "../env.js";
import { prizeProbability } from "../../frontend/admin/assets/wheel-prizes.js";

const testDb = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  testDb.pathname.endsWith("_test") &&
    ["localhost", "127.0.0.1"].includes(testDb.hostname),
);
process.env.DATABASE_URL = testDb.href;
process.env.NODE_ENV = "test";
process.env.SETUP_TOKEN = randomUUID();
const { pool } = await import("../src/db.js");
assert.equal(new URL(pool.options.connectionString).href, testDb.href);
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { config } = await import("../src/config.js");
const { createApp } = await import("../src/app.js");
const { createSandboxPayment } = await import("../src/commerce.js");
const { legalRequirements } = await import("../src/legal-core.js");
const { defaultWheel, validateWheel } =
  await import("../src/wheel-settings.js");

const app = createApp();
const password = "Admin workspace test " + randomUUID();
let owner, editor, editorId, ownerId, operatorId;

async function agent() {
  const client = supertest.agent(app);
  const csrf = (await client.get("/api/auth/csrf").expect(200)).body.csrf;
  return {
    get: (path) => client.get("/api/" + path),
    send: (method, path, body) =>
      client[method]("/api/" + path)
        .set("Origin", config.origin)
        .set("X-CSRF-Token", csrf)
        .send(body),
  };
}
const adminAccount = (email, role_id) => ({
  name: "Heyət sınağı",
  email,
  role_id,
  password,
});

before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  owner = await agent();
  await owner
    .send("post", "auth/admin/setup", {
      ...adminAccount("owner@workspace.test", "super_admin"),
      setupToken: config.setupToken,
    })
    .expect(201);
  const {
    rows: [account],
  } = await pool.query(
    "SELECT id FROM administrators WHERE email='owner@workspace.test'",
  );
  ownerId = account.id;
  await owner
    .send("put", "admin/roles/staff_editor", {
      name: "Heyət redaktoru",
      permissions: {
        administrators: ["read", "create", "update", "delete"],
        discounts: ["read"],
        "demo-orders": ["read"],
      },
    })
    .expect(200);
  editorId = (
    await owner
      .send(
        "post",
        "admin/administrators",
        adminAccount("editor@workspace.test", "staff_editor"),
      )
      .expect(201)
  ).body.id;
  editor = await agent();
  await editor
    .send("post", "auth/admin/login", {
      email: "editor@workspace.test",
      password,
    })
    .expect(200);
});
after(() => pool.end());

test("Product lookup is bounded, accent-aware, literal, and available to a discounts-only catalogue reader", async () => {
  await pool.query(`
    INSERT INTO entities(collection,id,data,position)
      SELECT 'products','lookup-'||n,jsonb_build_object('name','Əfsanə '||n),n FROM generate_series(1,25) n;
    INSERT INTO entities(collection,id,data,deleted_at) VALUES
      ('products','retired-lookup','{"name":"Əfsanə 0"}',now()),
      ('products','literal-lookup','{"name":"Əfsanə 50%_paket"}',null),
      ('products','other-lookup','{"name":"Başqa paket","price":123}',null);
  `);
  await editor.get("admin/products").expect(403);
  const first = (
    await editor
      .get("admin/product-options?q=" + encodeURIComponent("əfsanə"))
      .expect(200)
  ).body;
  assert.equal(first.items.length, 20);
  assert.equal(first.nextPage, 2);
  const second = (
    await editor
      .get(
        "admin/product-options?q=" + encodeURIComponent("əfsanə") + "&page=2",
      )
      .expect(200)
  ).body;
  assert.equal(second.items.length, 6);
  assert.equal(second.nextPage, null);
  assert.equal(
    new Set([...first.items, ...second.items].map((p) => p.id)).size,
    26,
  );
  assert.deepEqual(
    (
      await editor.get("admin/product-options?q=%25_").expect(200)
    ).body.items.map((p) => p.id),
    ["literal-lookup"],
  );
  const selected = (
    await editor
      .get("admin/product-options?ids=other-lookup&ids=retired-lookup")
      .expect(200)
  ).body.items;
  assert.deepEqual(selected, [{ id: "other-lookup", name: "Başqa paket" }]);
  assert.deepEqual(
    (await editor.get("admin/meta?products=omit").expect(200)).body.products,
    [],
  );
  await (await agent()).get("admin/product-options").expect(401);
});

test("Unified staff merges existing account types and enforces role scope, status and soft deletion", async () => {
  const support = {
    name: "Operator sınağı",
    email: "workspace-test@gmail.com",
    avatar: "",
    active: true,
    password,
    role_id: "support_agent",
  };
  operatorId = (
    await owner.send("post", "admin/support-operators", support).expect(200)
  ).body.id;
  const list = (await owner.get("admin/staff").expect(200)).body;
  assert.equal(list.items.find((a) => a.id === operatorId).support_only, true);
  assert.equal(list.items.find((a) => a.id === editorId).support_only, false);
  assert.equal(list.items.find((a) => a.id === ownerId).canDelete, false);
  assert.ok(!JSON.stringify(list).includes("password_hash"));
  const filtered = (
    await owner
      .get("admin/staff?kind=support&role=support_agent&q=workspace-test")
      .expect(200)
  ).body;
  assert.deepEqual(
    filtered.items.map((a) => a.id),
    [operatorId],
  );
  assert.equal(
    (await editor.get("admin/staff?kind=support").expect(200)).body.total,
    0,
  );
  assert.ok(
    !(await editor.get("admin/staff").expect(200)).body.assignable.some(
      (r) => r.id === "administrator",
    ),
  );
  assert.ok(
    !(await owner.get("admin/administrators").expect(200)).body.items.some(
      (a) => a.id === operatorId,
    ),
  );

  await editor
    .send(
      "post",
      "admin/administrators",
      adminAccount("elevate@workspace.test", "administrator"),
    )
    .expect(403);
  await editor
    .send(
      "post",
      "admin/administrators",
      adminAccount("super@workspace.test", "super_admin"),
    )
    .expect(403);
  await owner
    .send(
      "post",
      "admin/administrators",
      adminAccount("scope@workspace.test", "support_agent"),
    )
    .expect(422);
  await editor
    .send("patch", "admin/administrators/" + ownerId, { name: "Yeni ad" })
    .expect(403);
  await editor
    .send("put", "admin/roles/staff_editor", {
      permissions: { payments: ["read"] },
    })
    .expect(403);
  await owner
    .send("put", "admin/roles/support_operator", {
      permissions: { administrators: ["read"] },
    })
    .expect(422);
  await owner
    .send("patch", "admin/administrators/" + operatorId, {
      role_id: "administrator",
    })
    .expect(404);
  await owner.send("delete", "admin/administrators/" + operatorId).expect(404);
  await owner
    .send("put", "admin/support-operators/" + operatorId, {
      ...support,
      role_id: "super_admin",
    })
    .expect(422);
  await editor
    .send("patch", "admin/support-operators/" + operatorId, { active: false })
    .expect(403);
  await owner
    .send("patch", "admin/administrators/" + ownerId, { active: false })
    .expect(409);

  const account = (
    await owner
      .send(
        "post",
        "admin/administrators",
        adminAccount("profile@workspace.test", "content_manager"),
      )
      .expect(201)
  ).body.id;
  const profile = await agent();
  await profile
    .send("post", "auth/admin/login", {
      email: "profile@workspace.test",
      password,
    })
    .expect(200);
  await owner
    .send("patch", "admin/administrators/" + account, {
      name: "Yeni Heyət Adı",
      email: "renamed@workspace.test",
      active: false,
    })
    .expect(200);
  await profile.get("admin/meta").expect(401);
  const inactive = (
    await owner.get("admin/staff?status=inactive&q=renamed").expect(200)
  ).body;
  assert.equal(inactive.items[0].name, "Yeni Heyət Adı");
  await owner
    .send("patch", "admin/administrators/" + account, { active: true })
    .expect(200);
  await owner.send("delete", "admin/administrators/" + account).expect(200);
  await owner
    .send("patch", "admin/administrators/" + account, { active: true })
    .expect(404);
  await owner
    .send("put", "admin/support-operators/" + operatorId, {
      ...support,
      role_id: "support_operator",
    })
    .expect(200);
  await owner
    .send("patch", "admin/support-operators/" + operatorId, { active: false })
    .expect(200);
  await owner
    .get("admin/staff?role=support_operator&status=inactive")
    .expect(200)
    .expect(({ body }) => assert.equal(body.items[0].id, operatorId));
  await owner
    .send("delete", "admin/support-operators/" + operatorId)
    .expect(200);
  const { rows } = await pool.query(
    "SELECT id,active,deleted_at FROM administrators WHERE id=ANY($1::uuid[])",
    [[account, operatorId]],
  );
  assert.equal(rows.filter((a) => !a.active && a.deleted_at).length, 2);
  assert.equal(
    (await owner.get("admin/staff?status=inactive").expect(200)).body.total,
    0,
  );
});

test("Demo records stay out of real order, payment, dashboard and analytics totals", async () => {
  const buyer = await agent();
  const email = "buyer@workspace.test";
  await buyer
    .send("post", "auth/customer/register", {
      name: "Demo Müştəri",
      email,
      password,
      phone: "+994501231234",
    })
    .expect(201);
  const {
    rows: [customer],
  } = await pool.query("SELECT id,name,email FROM customers WHERE email=$1", [
    email,
  ]);
  await pool.query(`
    INSERT INTO entities(collection,id,data) VALUES
      ('categories','workspace-demo-category','{"name":"Sınaq kateqoriyası","active":true}'),
      ('products','workspace-demo-product','{"name":"Sınaq məhsulu","categoryId":"workspace-demo-category","price":12,"stock":50,"active":true,"delivery":"manual"}');
  `);
  const snapshot = async () => {
    const [orders, payments, report, insights] = await Promise.all(
      ["orders", "payments", "analytics?period=today", "insights?range=7d"].map(
        (path) =>
          owner
            .get("admin/" + path)
            .expect(200)
            .then((r) => r.body),
      ),
    );
    const {
      current,
      finance: { activeCustomers: _activeCustomers, ...finance },
      sales,
      revenue,
      best,
    } = report;
    return {
      orders,
      payments,
      current,
      finance,
      sales,
      revenue,
      best,
      insights: {
        current: insights.current,
        orders: insights.orders,
        payments: insights.payments,
        products: insights.products,
      },
    };
  };
  const quote = (
    await buyer.get("demo/checkout/workspace-demo-product").expect(200)
  ).body;
  const initial = await snapshot();
  const demo = (
    await buyer
      .send("post", "demo/orders", {
        productId: quote.id,
        quantity: 2,
        expectedUnitCents: quote.unitCents,
        termsAccepted: true,
        termsVersion: quote.termsVersion,
        code: "demo2026digione",
        idempotencyKey: randomUUID(),
      })
      .expect(201)
  ).body.order;
  await pool.query(
    `UPDATE entities SET data=data||'{"maintenance":true,"sandboxPaymentsActive":true}' WHERE collection='settings' AND id='main'`,
  );
  try {
    const proof = await legalRequirements("checkout", {
      type: "customer",
      id: customer.id,
    });
    const sandbox = await createSandboxPayment(customer, {
      items: [{ id: quote.id, quantity: 3 }],
      paymentMethod: "sandbox",
      idempotencyKey: randomUUID(),
      legal: {
        items: proof.items.map((i) => ({
          accepted: true,
          versionId: i.version_id,
          hash: i.content_hash,
        })),
      },
    });
    assert.equal(sandbox.totalCents, 3600);
    await owner.get("admin/sandbox-payments/" + sandbox.id).expect(200);
    await editor.get("admin/sandbox-payments/" + sandbox.id).expect(403);
  } finally {
    await pool.query(
      `UPDATE entities SET data=data||'{"maintenance":false,"sandboxPaymentsActive":false}' WHERE collection='settings' AND id='main'`,
    );
  }
  await editor.get("admin/demo-orders/" + demo.id).expect(200);
  await owner
    .get("admin/sandbox-payments")
    .expect(200)
    .expect(({ body }) => assert.equal(body.total, 1));
  assert.deepEqual(await snapshot(), initial);
  const {
    rows: [product],
  } = await pool.query(
    "SELECT data FROM entities WHERE collection='products' AND id=$1",
    [quote.id],
  );
  assert.equal(product.data.stock, 50);
});

test("Wheel editor probability reports match the existing server validation", () => {
  const fractional = structuredClone(defaultWheel);
  const targets = fractional.prizes.filter((p) => p.active);
  targets[0].weight += 0.01;
  targets[1].weight -= 0.01;
  assert.deepEqual(prizeProbability(fractional.prizes), {
    label: "100%",
    warning: "",
    active: targets.length,
  });
  assert.doesNotThrow(() => validateWheel(fractional));
  targets[0].weight += 1;
  assert.match(prizeProbability(fractional.prizes).warning, /100%/);
  assert.throws(() => validateWheel(fractional), /100%/);
  targets[0].weight -= 1;
  targets[1].quantity = 0;
  assert.match(prizeProbability(fractional.prizes).warning, /ehtiyat/);
  assert.throws(() => validateWheel(fractional), /mövcud sayı/);
});

test("Catalogue filters match live SKU stock, direct category counts and access rules", async () => {
  await pool.query(`
    INSERT INTO entities(collection,id,data) VALUES
      ('categories','cw-root','{"name":"CW root"}'),
      ('categories','cw-child','{"name":"CW child","parentId":"cw-root"}'),
      ('products','cw-variant','{"name":"CW variant","categoryId":"cw-child","price":10,"oldPrice":10,"stock":98,"variants":[{"sku":"cw_%sku","name":"A","price":8,"stock":2},{"sku":"off","name":"B","price":6,"active":false,"stock":100}]}'),
      ('products','cw-auto','{"name":"CW automatic","categoryId":"cw-child","price":12,"oldPrice":12,"stock":55,"delivery":"automatic"}');
    INSERT INTO inventory_codes(product_id,ciphertext,fingerprint,variant_sku)
      VALUES ('cw-auto','unused','cw-one',''),('cw-auto','unused','cw-two','retired');`);
  const path = "admin/catalog-workspace/";
  await editor.get(path + "products").expect(403);
  await editor.send("post", path + "products/apply", {}).expect(403);
  const list = async (section, query) =>
    (
      await owner
        .get(path + section)
        .query(query)
        .expect(200)
    ).body;
  const root = await list("categories", { q: "cw-root" });
  assert.equal(root.items[0].children, 1);
  const children = await list("subcategories", { categoryId: "cw-root" });
  assert.equal(children.total, 1);
  assert.equal(children.items[0].products, 2);
  const query = {
    categoryId: "cw-child",
    stock: "low",
    status: "true",
    minPrice: "10",
    maxPrice: "12",
  };
  const first = await list("products", {
    ...query,
    limit: 1,
    sort: "priceDesc",
  });
  assert.equal(first.total, 2);
  assert.equal(first.items[0].stock, 1);
  const variant = await list("products", { ...query, q: "_%sku" });
  assert.equal(variant.total, 1);
  assert.equal(variant.items[0].stock, 2);
  assert.equal((await list("products", { ...query, stock: "ready" })).total, 0);
  await owner.get(path + "products?sort=bad").expect(422);
  await owner
    .send("post", "admin/categories/bulk", {
      ids: ["cw-root"],
      action: "delete",
    })
    .expect(409);
});

test("Catalogue price previews do not write and bulk changes reject stale and unsafe updates atomically", async () => {
  await pool.query(`
    INSERT INTO entities(collection,id,data) VALUES
      ('categories','cw-prices','{"name":"Prices"}'),
      ('products','cw-a','{"name":"Price A","categoryId":"cw-prices","price":10,"oldPrice":10,"stock":2,"variants":[{"sku":"a","name":"A","price":8,"stock":2}]}'),
      ('products','cw-b','{"name":"Price B","categoryId":"cw-prices","price":20,"oldPrice":20,"costPrice":19,"delivery":"automatic"}');`);
  const path = "admin/catalog-workspace/products/";
  const items = ["cw-a", "cw-b"].map((id) => ({ id, version: 1 }));
  const change = { type: "price", mode: "percent", value: 10 };
  const send = (action, patch, selected = items) =>
    owner.send("post", path + action, { items: selected, change: patch });
  const current = async () =>
    (await owner.get("admin/products/cw-a").expect(200)).body;
  const result = await send("preview", change).expect(200);
  assert.deepEqual(
    result.body.preview.map((row) => row.to),
    [11, 8.8, 22],
  );
  await send("apply", { type: "stock", value: 9 }).expect(422);
  await send("apply", { type: "discount", mode: "amount", value: 2 }).expect(
    422,
  );
  assert.equal((await current()).version, 1);
  await send("apply", change).expect(200);
  await send("apply", change).expect(409);
  const row = await current();
  assert.equal(row.data.price, 11);
  assert.equal(row.data.variants[0].price, 8.8);
  await send("apply", { type: "discount", mode: "amount", value: 1 }, [
    { id: row.id, version: row.version },
  ]).expect(200);
  const discounted = await current();
  assert.equal(discounted.data.price, 10);
  assert.equal(discounted.data.oldPrice, 11);
  assert.equal(discounted.data.variants[0].price, 7.8);
  await send("apply", { type: "stock", value: 5 }, [
    { id: row.id, version: discounted.version },
  ]).expect(200);
  assert.equal((await current()).data.variants[0].stock, 5);
});
