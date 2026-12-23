import { approveTestWheel } from "./legal-fixtures.js";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../env.js";
import supertest from "supertest";
import sharp from "sharp";
import fs from "node:fs/promises";
const testUrl = process.env.TEST_DATABASE_URL;
assert.ok(
  testUrl &&
    new URL(testUrl).pathname.endsWith("_test") &&
    ["127.0.0.1", "localhost"].includes(new URL(testUrl).hostname),
  "Tests require an isolated local *_test database",
);
process.env.DATABASE_URL = testUrl;
process.env.NODE_ENV = "test";
process.env.PUBG_LOOKUP_PROVIDER = "";
process.env.PUBG_LOOKUP_API_KEY = "";
process.env.PAYMENT_WEBHOOK_SECRET = crypto.randomBytes(32).toString("hex");
process.env.SETUP_TOKEN = crypto.randomBytes(32).toString("hex");
const { pool } = await import("../src/db.js");
assert.ok(
  new URL(pool.options.connectionString).href ===
    new URL(process.env.TEST_DATABASE_URL).href,
  "Test pool must use the isolated test URL before any query",
);
const { config } = await import("../src/config.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { totp, verifyPassword } = await import("../src/security.js");
const app = createApp();
let owner,
  ownerCsrf,
  customer,
  customerCsrf,
  categoryId,
  automaticId,
  manualId,
  paidOrder,
  customerId,
  otherCustomer,
  contentManager;
const password = crypto.randomBytes(24).toString("hex");
const tokens = new WeakMap();
async function agent() {
  const a = supertest.agent(app);
  const r = await a.get("/api/auth/csrf");
  assert.equal(r.status, 200);
  tokens.set(a, r.body.csrf);
  return a;
}
function send(a, method, path, body) {
  const r = a[method]("/api/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", tokens.get(a));
  return body === undefined ? r : r.send(body);
}
async function createCustomer(email) {
  const a = await agent();
  const r = await send(a, "post", "auth/customer/register", {
    email,
    password,
    name: "Sınaq Müştərisi",
    phone: "+994000000000",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return a;
}
async function entity(collection, data) {
  const r = await send(owner, "post", "admin/" + collection, { data });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}
async function update(collection, id, changes) {
  const r = await owner.get("/api/admin/" + collection + "/" + id);
  assert.equal(r.status, 200);
  return send(owner, "put", "admin/" + collection + "/" + id, {
    data: { ...r.body.data, ...changes },
    version: r.body.version,
  });
}
function signed(body) {
  const raw = JSON.stringify(body),
    time = String(Math.floor(Date.now() / 1000));
  return {
    raw,
    time,
    signature: crypto
      .createHmac("sha256", config.webhookSecret)
      .update(time + "." + raw)
      .digest("hex"),
  };
}
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  await approveTestWheel();
  owner = await agent();
  const r = await send(owner, "post", "auth/admin/setup", {
    name: "Sınaq Administratoru",
    email: "owner@test.example",
    password,
    setupToken: config.setupToken,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
});
after(async () => {
  await pool.end();
});

test("SSH password recovery revokes sessions and preserves MFA without reactivating disabled accounts", async () => {
  const { resetAdminPassword } =
    await import("../scripts/reset-admin-password.js");
  const { encrypt, verifyPassword } = await import("../src/security.js");
  const email = "recovery-cli@test.example";
  const secret = encrypt("JBSWY3DPEHPK3PXP");
  const codes = ["existing-recovery-hash"];
  const admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id,mfa_secret,mfa_pending,recovery_hashes,mfa_last_step) SELECT 'Recovery Test',$1,password_hash,'super_admin',$2,$2,$3,123 FROM administrators WHERE email='owner@test.example' RETURNING id,password_hash",
      [email, secret, JSON.stringify(codes)],
    )
  ).rows[0];
  const temporaryPassword = crypto.randomBytes(24).toString("hex");
  try {
    await pool.query(
      "INSERT INTO sessions(token_hash,admin_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
      [crypto.randomBytes(32).toString("hex"), admin.id],
    );
    await pool.query(
      "INSERT INTO auth_challenges(token_hash,admin_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')",
      [crypto.randomBytes(32).toString("hex"), admin.id],
    );
    await assert.rejects(resetAdminPassword(email, "short"), /14–128/);
    assert.equal(
      (
        await pool.query(
          "SELECT password_hash FROM administrators WHERE id=$1",
          [admin.id],
        )
      ).rows[0].password_hash,
      admin.password_hash,
    );
    await resetAdminPassword(email, temporaryPassword);
    const changed = (
      await pool.query("SELECT * FROM administrators WHERE id=$1", [admin.id])
    ).rows[0];
    assert.equal(
      await verifyPassword(temporaryPassword, changed.password_hash),
      true,
    );
    assert.equal(changed.mfa_secret, secret);
    assert.equal(changed.mfa_pending, secret);
    assert.deepEqual(changed.recovery_hashes, codes);
    assert.equal(Number(changed.mfa_last_step), 123);
    assert.equal(
      Number(
        (
          await pool.query("SELECT count(*) FROM sessions WHERE admin_id=$1", [
            admin.id,
          ])
        ).rows[0].count,
      ),
      0,
    );
    assert.equal(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM auth_challenges WHERE admin_id=$1",
            [admin.id],
          )
        ).rows[0].count,
      ),
      0,
    );
    assert.equal(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM audit_logs WHERE action='password_reset_cli' AND actor_id=$1",
            [admin.id],
          )
        ).rows[0].count,
      ),
      1,
    );
    await pool.query("UPDATE administrators SET active=false WHERE id=$1", [
      admin.id,
    ]);
    await assert.rejects(
      resetAdminPassword(email, temporaryPassword),
      /deaktivdir/,
    );
    assert.equal(
      (
        await pool.query("SELECT active FROM administrators WHERE id=$1", [
          admin.id,
        ])
      ).rows[0].active,
      false,
    );
  } finally {
    await pool.query("DELETE FROM administrators WHERE id=$1", [admin.id]);
  }
});

test("The new domains preserve CORS, CSRF and legacy storefront links", async () => {
  const original = { origin: config.origin, apiOrigin: config.apiOrigin };
  config.origin = "https://digione.az";
  config.apiOrigin = "https://api.digione.az";
  const footer = (await pool.query("SELECT id,data FROM entities WHERE collection='footer' AND deleted_at IS NULL LIMIT 1")).rows[0];
  try {
    const request = supertest(app);
    const preflight = await request
      .options("/api/auth/customer/login")
      .set("Host", "api.digione.az")
      .set("Origin", config.origin)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "Content-Type, X-CSRF-Token");
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers["access-control-allow-origin"],
      config.origin,
    );
    assert.equal(preflight.headers["access-control-allow-credentials"], "true");
    const untrusted = await request
      .options("/api/auth/customer/login")
      .set("Host", "api.digione.az")
      .set("Origin", "https://untrusted.example");
    assert.equal(untrusted.status, 403);
    assert.equal(untrusted.headers["access-control-allow-origin"], undefined);
    const legacyOrigin = await request
      .options("/api/auth/customer/login")
      .set("Host", "api.digione.az")
      .set("Origin", "https://buykon.com");
    assert.equal(legacyOrigin.status, 403);
    assert.equal(legacyOrigin.headers["access-control-allow-origin"], undefined);
    const token = await request
      .get("/api/auth/csrf")
      .set("Host", "api.digione.az")
      .set("Origin", config.origin);
    assert.equal(token.status, 200);
    const cookie = token.headers["set-cookie"]
      .map((value) => value.split(";")[0])
      .join("; ");
    const login = await request
      .post("/api/deployment-csrf-check")
      .set("Host", "api.digione.az")
      .set("Origin", config.origin)
      .set("Cookie", cookie)
      .set("X-CSRF-Token", token.body.csrf)
      .send({ email: "absent@deployment.example", password });
    assert.equal(login.status, 404);
    const rejected = await request
      .post("/api/deployment-csrf-check")
      .set("Host", "api.digione.az")
      .set("Origin", "https://untrusted.example")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", token.body.csrf)
      .send({ email: "absent@deployment.example", password });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers["access-control-allow-origin"], undefined);
    assert.equal(
      (await request.get("/").set("Host", "api.digione.az")).body.service,
      "Digione API",
    );
    const { uploadUrl } = await import("../src/config.js");
    assert.equal(
      uploadUrl("/uploads/example.webp"),
      "https://api.digione.az/uploads/example.webp",
    );
    assert.equal(
      uploadUrl("https://api.buykon.com/uploads/example.webp?v=2"),
      "https://api.digione.az/uploads/example.webp?v=2",
    );
    assert.equal(uploadUrl("/assets/example.webp"), "/assets/example.webp");
    const columns = [{ id: "migration", links: [
      { href: "https://www.buykon.com/melumat/topic=privacy#huquqlar" },
      { href: "https://external.example/privacy" },
    ] }];
    await pool.query("UPDATE entities SET data=data || $2::jsonb WHERE collection='footer' AND id=$1", [footer.id, JSON.stringify({ columns })]);
    const publicData = await request.get("/api/public").set("Host", "api.digione.az");
    assert.equal(publicData.status, 200);
    assert.deepEqual(publicData.body.community.footer.columns[0].links.map((link) => link.href), [
      "https://digione.az/melumat/topic=privacy#huquqlar",
      "https://external.example/privacy",
    ]);
  } finally {
    Object.assign(config, original);
    await pool.query("UPDATE entities SET data=$2::jsonb WHERE collection='footer' AND id=$1", [footer.id, JSON.stringify(footer.data)]);
  }
});
test("Admin routes, CSRF, no default password and no private static files", async () => {
  const anonymous = await agent();
  assert.equal((await anonymous.get("/admin")).status, 302);
  assert.equal((await anonymous.get("/api/admin/products")).status, 401);
  assert.equal(
    (
      await owner
        .post("/api/admin/products")
        .send({ data: { name: "No CSRF" } })
    ).status,
    403,
  );
  assert.equal(
    (
      await owner
        .post("/api/admin/products")
        .set("Origin", "https://evil.example")
        .set("X-CSRF-Token", tokens.get(owner))
        .send({ data: { name: "No origin" } })
    ).status,
    403,
  );
  assert.equal(
    (
      await send(owner, "post", "auth/admin/setup", {
        name: "Second Owner",
        email: "two@test.example",
        password,
        setupToken: config.setupToken,
      })
    ).status,
    409,
  );
  for (const path of [
    "/.env",
    "/server/config.js",
    "/.runtime/admin-setup-key.txt",
    "/package-lock.json",
  ])
    assert.equal((await owner.get(path)).status, 404, path);
  const users = await owner.get("/api/admin/administrators");
  assert.ok(!JSON.stringify(users.body).includes("password_hash"));
  assert.equal(users.body.total, 1);
  const dashboard = await owner.get("/api/admin/dashboard");
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.body.current.revenue, 0);
  assert.equal(dashboard.body.current.orders, 0);
  assert.equal(dashboard.body.current.customers, 0);
});
test("RBAC is enforced by the API; content manager cannot change products or roles", async () => {
  const result = await send(owner, "post", "admin/administrators", {
    name: "Kontent Meneceri",
    email: "content@test.example",
    password,
    role_id: "content_manager",
  });
  assert.equal(result.status, 201);
  const content = await agent();
  contentManager = content;
  assert.equal(
    (
      await send(content, "post", "auth/admin/login", {
        email: "content@test.example",
        password,
      })
    ).status,
    200,
  );
  assert.equal((await content.get("/api/admin/products")).status, 403);
  assert.equal((await content.get("/api/admin/subcategories")).status, 403);
  assert.equal((await content.get("/api/admin/extensions/telegram-orders")).status,403);
  assert.equal((await content.get("/api/admin/extensions/families")).status,403);
  const extension = await owner.get("/api/admin/extensions/family-bonuses");
  assert.equal(extension.status,200);
  assert.equal((await send(owner,"patch","admin/extensions/family-bonuses",{...extension.body.settings,earnPercent:101})).status,422);
  assert.equal((await send(owner,"patch","admin/extensions/family-bonuses",{...extension.body.settings,earnPercent:5})).status,200);
  assert.equal((await send(owner,"patch","admin/extensions/family-bonuses",extension.body.settings)).status,200);
  assert.equal(
    (
      await send(content, "post", "admin/products/reorder", {
        ids: [],
        versions: {},
      })
    ).status,
    403,
  );
  assert.equal((await content.get("/api/admin/roles")).status, 403);
  assert.equal((await content.get("/api/admin/benefits")).status, 200);
  const id = (await owner.get("/api/admin/administrators")).body.items.find(
    (a) => a.role_id === "super_admin",
  ).id;
  assert.equal(
    (
      await send(owner, "patch", "admin/administrators/" + id, {
        active: false,
      })
    ).status,
    409,
  );
});
test("Products, categories, optimistic locking and publication use PostgreSQL", async () => {
  categoryId = await entity("categories", {
    name: "Sınaq kateqoriyası",
    active: true,
    order: 999,
  });
  automaticId = await entity("products", {
    name: "Avtomatik test məhsulu",
    categoryId,
    price: 10,
    oldPrice: 20,
    costPrice: 3,
    bonus: 25,
    delivery: "automatic",
    stock: 0,
    active: true,
  });
  manualId = await entity("products", {
    name: "Manual test məhsulu",
    categoryId,
    price: 5,
    oldPrice: 5,
    costPrice: 1,
    stock: 10,
    delivery: "manual",
    active: true,
  });
  const row = (await owner.get("/api/admin/products/" + automaticId)).body;
  assert.equal(row.data.discount, 50);
  assert.equal(
    (
      await update("products", automaticId, {
        description: "Bazadan gələn məlumat",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(owner, "put", "admin/products/" + automaticId, {
        data: row.data,
        version: row.version,
      })
    ).status,
    409,
  );
  const published = (await owner.get("/api/public")).body.products.find(
    (p) => p.id === automaticId,
  );
  assert.equal(published.price, 10);
  assert.equal(published.description, "Bazadan gələn məlumat");
  assert.ok(!Object.hasOwn(published, "costPrice"));
  assert.equal(
    (await send(owner, "delete", "admin/categories/" + categoryId)).status,
    409,
  );
  assert.equal(
    (
      await entity("subcategories", {
        name: "Alt kateqoriya",
        parentId: categoryId,
        active: true,
      })
    ).length,
    36,
  );
  const child = (await owner.get("/api/admin/subcategories")).body.items.find(
    (c) => c.data.name === "Alt kateqoriya",
  );
  assert.equal(
    (await update("categories", categoryId, { parentId: child.id })).status,
    422,
  );
});
test("Digital inventory is encrypted, deduplicated and never publicly exposed", async () => {
  const r = await send(owner, "post", "admin/inventory/import", {
    productId: automaticId,
    codes: "ACTIVATION-PRIVATE-ONE\nACTIVATION-PRIVATE-ONE",
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.inserted, 1);
  assert.equal(r.body.duplicates, 1);
  const db = (
    await pool.query("SELECT * FROM inventory_codes WHERE product_id=$1", [
      automaticId,
    ])
  ).rows[0];
  assert.notEqual(db.ciphertext, "ACTIVATION-PRIVATE-ONE");
  assert.ok(!db.ciphertext.includes("ACTIVATION"));
  const list = await owner.get("/api/admin/inventory");
  assert.ok(!JSON.stringify(list.body).includes("ciphertext"));
  assert.ok(!JSON.stringify(list.body).includes("ACTIVATION-PRIVATE-ONE"));
  const again = await send(owner, "post", "admin/inventory/import", {
    productId: automaticId,
    codes: "ACTIVATION-PRIVATE-ONE",
  });
  assert.equal(again.body.inserted, 0);
  assert.equal(again.body.duplicates, 1);
  const revealed = await send(
    owner,
    "post",
    "admin/inventory/" + db.id + "/reveal",
    { reason: "İnteqrasiya sınağında yoxlama" },
  );
  assert.equal(revealed.body.code, "ACTIVATION-PRIVATE-ONE");
  const audit = (await owner.get("/api/admin/audit?limit=100")).body;
  assert.ok(!JSON.stringify(audit).includes("ACTIVATION-PRIVATE-ONE"));
});
test("Checkout uses server prices, separates payment/order status and protects ownership", async () => {
  customer = await createCustomer("buyer@test.example");
  customerId = (await customer.get("/api/auth/customer/session")).body.customer
    .id;
  const created = await send(customer, "post", "customer/orders", {
    items: [{ id: automaticId, quantity: 1, price: 0.01 }],
    idempotencyKey: crypto.randomUUID(),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  paidOrder = created.body.order;
  assert.equal(paidOrder.total_cents, 1000);
  assert.equal(paidOrder.payment_status, "unpaid");
  assert.equal(paidOrder.status, "pending");
  assert.equal(
    (
      await send(owner, "patch", "admin/orders/" + paidOrder.id, {
        status: "completed",
        note: "Ödənilmədən çatdırmağa cəhd",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await send(owner, "patch", "admin/orders/" + paidOrder.id, {
        status: "payment_confirmed",
      })
    ).status,
    409,
  );
  const detail = (await customer.get("/api/customer/orders/" + paidOrder.id))
    .body;
  assert.ok(!detail.codes);
  assert.ok(!detail.note);
  const other = (otherCustomer = await createCustomer("other@test.example"));
  assert.equal(
    (await other.get("/api/customer/orders/" + paidOrder.id)).status,
    404,
  );
  assert.equal(
    (
      await send(other, "post", "customer/orders", {
        items: [{ id: automaticId, quantity: 1 }],
        idempotencyKey: crypto.randomUUID(),
      })
    ).status,
    409,
  );
});
test("Signed webhook is checked, delivery is atomic and event replay cannot double-credit bonuses", async () => {
  assert.equal(
    (
      await update("bonus", "main", {
        active: true,
        percent: 0,
        maxSpendPercent: 30,
        registrationBonus: 0,
        campaignBonus: 0,
      })
    ).status,
    200,
  );
  const body = {
    eventId: "event-first-payment",
    orderId: paidOrder.id,
    amountCents: 1000,
    currency: "AZN",
    status: "paid",
  };
  const s = signed(body);
  assert.equal(
    (
      await owner
        .post("/api/payments/webhook")
        .set("x-payment-timestamp", s.time)
        .set("x-payment-signature", "invalid")
        .send(body)
    ).status,
    401,
  );
  const sendHook = () =>
    owner
      .post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("x-payment-timestamp", s.time)
      .set("x-payment-signature", s.signature)
      .send(s.raw);
  const results = await Promise.all([sendHook(), sendHook()]);
  assert.ok(
    results.every((r) => r.status === 200),
    results.map((r) => JSON.stringify(r.body)).join(","),
  );
  const detail = (await customer.get("/api/customer/orders/" + paidOrder.id))
    .body;
  assert.equal(detail.status, "completed");
  assert.equal(detail.payment_status, "paid");
  assert.equal(detail.codes.length, 1);
  assert.equal(detail.codes[0].code, "ACTIVATION-PRIVATE-ONE");
  const b = (await customer.get("/api/customer/summary")).body;
  assert.equal(b.balance, 25);
  assert.equal(
    Number(
      (
        await pool.query("SELECT count(*) FROM payments WHERE order_id=$1", [
          paidOrder.id,
        ])
      ).rows[0].count,
    ),
    1,
  );
  assert.equal(
    (
      await send(
        owner,
        "delete",
        "admin/inventory/" +
          (
            await pool.query(
              "SELECT id FROM inventory_codes WHERE order_id=$1",
              [paidOrder.id],
            )
          ).rows[0].id,
      )
    ).status,
    409,
  );
  const tampered = signed({ ...body, amountCents: 1 });
  assert.equal(
    (
      await owner
        .post("/api/payments/webhook")
        .set("Content-Type", "application/json")
        .set("x-payment-timestamp", tampered.time)
        .set("x-payment-signature", tampered.signature)
        .send(tampered.raw)
    ).status,
    409,
  );
});
test("Order workspace searches, excludes private codes, and serves authorized receipts", async () => {
  const path = "/api/admin/orders";
  const detail = await owner.get(path + "/" + paidOrder.id).expect(200);
  assert.equal(detail.body.items[0].delivered, 1);
  assert.ok(!detail.body.codes);
  assert.equal(detail.body.payments.length, 1);
  assert.ok(Array.isArray(detail.body.emails));
  for (const q of ["DGN-" + paidOrder.number, "#" + detail.body.public_id, customerId, "buyer@test.example", "Müştərisi"]) {
    const list = await owner.get(path).query({q, paymentStatus:"paid", limit:1}).expect(200);
    assert.equal(list.body.items[0].id, paidOrder.id);
    assert.equal(Number(list.body.summary.paid), paidOrder.total_cents);
  }
  const day = new Date(Date.parse(detail.body.created_at) + 4 * 3600000).toISOString().slice(0,10);
  const onDay = await owner.get(path).query({from:day,to:day,q:paidOrder.id}).expect(200);
  assert.equal(onDay.body.total,1);
  await owner.get(path).query({from:"2025-02-30"}).expect(422);
  const receipt = path + "/" + paidOrder.id + "/receipt.pdf";
  await owner.get(receipt).expect("content-type", /application\/pdf/).expect("content-disposition", /inline/).expect(200);
  await owner.get(receipt + "?download=1").expect("content-disposition", /attachment/).expect(200);
  await customer.get(receipt).expect(401);
  const bulk = {ids:[paidOrder.id],status:"cancelled",confirmed:true};
  await send(owner,"post","admin/orders/bulk",bulk).expect(409);
  await send(owner,"post","admin/orders/bulk",{...bulk,status:"completed"}).expect(422);
});

test("Manual stock and bonus adjustments are transactional and auditable", async () => {
  const key = crypto.randomUUID(),
    body = { items: [{ id: manualId, quantity: 1 }], idempotencyKey: key };
  const first = await send(customer, "post", "customer/orders", body),
    repeat = await send(customer, "post", "customer/orders", body);
  assert.equal(first.status, 201);
  assert.equal(first.body.order.id, repeat.body.order.id);
  await send(owner, "post", "admin/orders/bulk", {
    ids: [first.body.order.id, paidOrder.id],
    confirmed: true,
    status: "cancelled",
  }).expect(409);
  const unchanged = await owner.get("/api/admin/orders/" + first.body.order.id).expect(200);
  assert.equal(unchanged.body.status, "pending");
  assert.equal(
    (await owner.get("/api/admin/products/" + manualId)).body.data.stock,
    9,
  );
  assert.equal(
    (
      await send(owner, "patch", "admin/orders/" + first.body.order.id, {
        status: "cancelled",
        note: "Sınaq ləğvi",
      })
    ).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/admin/products/" + manualId)).body.data.stock,
    10,
  );
  assert.equal(
    (
      await send(owner, "patch", "admin/orders/" + first.body.order.id, {
        status: "cancelled",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await send(owner, "post", "admin/customers/" + customerId + "/bonus", {
        amount: 100,
        reason: "Kampaniya üçün əl ilə bonus",
      })
    ).status,
    200,
  );
  assert.equal((await customer.get("/api/customer/summary")).body.balance, 125);
  assert.equal(
    (
      await send(owner, "post", "admin/customers/" + customerId + "/bonus", {
        amount: -1000,
        reason: "Mənfi balansa cəhd",
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await send(owner, "post", "admin/customers/" + customerId + "/bonus", {
        amount: 10,
        reason: "",
      })
    ).status,
    422,
  );
});
test("Promocode date limits and simultaneous usage limit are enforced", async () => {
  await entity("coupons", {
    name: "Köhnə kampaniya",
    code: "EXPIRED",
    type: "percent",
    value: 10,
    active: true,
    startsAt: "2020-01-01",
    endsAt: "2020-02-01",
  });
  assert.equal(
    (
      await send(customer, "post", "customer/orders", {
        items: [{ id: manualId, quantity: 1 }],
        coupon: "EXPIRED",
        idempotencyKey: crypto.randomUUID(),
      })
    ).status,
    422,
  );
  await entity("coupons", {
    name: "Yalnız bir dəfə",
    code: "ONEONLY",
    type: "fixed",
    value: 1,
    usageLimit: 1,
    minimum: 0,
    active: true,
  });
  const responses = await Promise.all(
    [customer, otherCustomer].map((buyer) =>
      send(buyer, "post", "customer/orders", {
        items: [{ id: manualId, quantity: 1 }],
        coupon: "ONEONLY",
        idempotencyKey: crypto.randomUUID(),
      }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 422]);
  assert.equal(
    responses.find((r) => r.status === 201).body.order.total_cents,
    400,
  );
});
test("Review approval, verified purchases, XSS cleaning and upload content verification", async () => {
  const r = await send(customer, "post", "customer/reviews", {
    fullName: "Sınaq Müştərisi",
    productId: automaticId,
    rating: 5,
    text: "Server vasitəsilə həqiqi sifariş və çatdırılma sınağı aparıldı.",
  });
  assert.equal(r.status, 201);
  const row = (
    await owner.get("/api/admin/reviews?status=pending")
  ).body.items.find((r) => r.data.customerId === customerId);
  assert.ok(row);
  assert.equal(row.data.purchaseVerification.verified, true);
  assert.ok(
    !(await owner.get("/api/public")).body.community.reviews.some(
      (r) => r.id === row.id,
    ),
  );
  assert.equal(
    (await update("reviews", row.id, { status: "published" })).status,
    200,
  );
  assert.ok(
    (await owner.get("/api/public")).body.community.reviews.some(
      (r) => r.id === row.id,
    ),
  );
  const news = await entity("news", {
    title: "Təhlükəsiz məqalə",
    status: "published",
    active: true,
    bodyHtml:
      '<p>Salam <strong>dünya</strong></p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">Link</a>',
  });
  const sanitized = (await owner.get("/api/admin/news/" + news)).body.data
    .bodyHtml;
  assert.ok(sanitized.includes("<strong>"));
  assert.ok(!/script|onerror|javascript:/.test(sanitized));
  const svg = await owner
    .post("/api/admin/uploads")
    .set("X-CSRF-Token", tokens.get(owner))
    .set("Origin", config.origin)
    .attach(
      "image",
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      ),
      { filename: "fake.png", contentType: "image/png" },
    );
  assert.equal(svg.status, 422);
  const png = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#000000" },
  })
    .png()
    .toBuffer();
  const upload = await owner
    .post("/api/admin/uploads")
    .set("X-CSRF-Token", tokens.get(owner))
    .set("Origin", config.origin)
    .attach("image", png, { filename: "image.png", contentType: "image/png" });
  assert.equal(upload.status, 201);
  assert.ok(upload.body.url.endsWith(".webp"));
  assert.equal(
    (
      await send(owner, "put", "admin/footer/main", {
        data: {
          ...(await owner.get("/api/admin/footer/main")).body.data,
          columns: [
            {
              title: "Pis keçid",
              links: [{ label: "Link", href: "javascript:alert(1)" }],
            },
          ],
        },
        version: (await owner.get("/api/admin/footer/main")).body.version,
      })
    ).status,
    422,
  );
});
test("TOTP, recovery codes and replay protection work without exposing password hashes", async () => {
  const setup = await send(owner, "post", "auth/admin/mfa/setup", { password });
  assert.equal(setup.status, 200);
  const secret = setup.body.secret;
  const enabled = await send(owner, "post", "auth/admin/mfa/enable", {
    code: totp(secret),
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.recoveryCodes.length, 8);
  await send(owner, "post", "auth/admin/logout", {});
  const first = await send(owner, "post", "auth/admin/login", {
    email: "owner@test.example",
    password,
  });
  assert.equal(first.body.mfaRequired, true);
  const step = Math.floor(Date.now() / 30000) + 1;
  assert.equal(
    (
      await send(owner, "post", "auth/admin/mfa-login", {
        challenge: first.body.challenge,
        code: totp(secret, step),
      })
    ).status,
    200,
  );
  await send(owner, "post", "auth/admin/logout", {});
  const second = await send(owner, "post", "auth/admin/login", {
    email: "owner@test.example",
    password,
  });
  assert.equal(
    (
      await send(owner, "post", "auth/admin/mfa-login", {
        challenge: second.body.challenge,
        code: totp(secret, step),
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await send(owner, "post", "auth/admin/mfa-login", {
        challenge: second.body.challenge,
        code: enabled.body.recoveryCodes[0],
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(owner, "post", "auth/admin/mfa/disable", {
        password,
        code: enabled.body.recoveryCodes[1],
      })
    ).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/auth/admin/session")).body.admin.mfa_enabled,
    false,
  );
});

test("Scheduled content, campaign expiry and unpaid stock release run in the worker", async () => {
  const { runJobs } = await import("../src/jobs.js");
  const expiry = await entity("banners", {
    title: "Bitmiş kampaniya",
    active: true,
    endsAt: "2020-01-02",
  });
  const scheduled = await entity("news", {
    title: "Planlaşdırılmış məqalə",
    status: "scheduled",
    publishAt: "2020-01-02",
    active: true,
  });
  const invalid = await send(owner, "post", "admin/news", {
    data: { title: "Tarixsiz plan", status: "scheduled", active: true },
  });
  assert.equal(invalid.status, 422);
  const beforeStock = (await owner.get("/api/admin/products/" + manualId)).body
    .data.stock;
  const placed = await send(customer, "post", "customer/orders", {
    items: [{ id: manualId, quantity: 1 }],
    idempotencyKey: crypto.randomUUID(),
  });
  assert.equal(placed.status, 201);
  await pool.query(
    "UPDATE orders SET created_at=now()-interval '31 minutes' WHERE id=$1",
    [placed.body.order.id],
  );
  await runJobs();
  assert.equal(
    (await owner.get("/api/admin/banners/" + expiry)).body.data.active,
    false,
  );
  assert.equal(
    (await owner.get("/api/admin/news/" + scheduled)).body.data.status,
    "published",
  );
  assert.equal(
    (await owner.get("/api/admin/orders/" + placed.body.order.id)).body.status,
    "cancelled",
  );
  // Other timed-out test orders can also release stock; this order must never release twice.
  assert.ok(
    (await owner.get("/api/admin/products/" + manualId)).body.data.stock >=
      beforeStock,
  );
  const stock = (await owner.get("/api/admin/products/" + manualId)).body.data
    .stock;
  await runJobs();
  assert.equal(
    (await owner.get("/api/admin/products/" + manualId)).body.data.stock,
    stock,
  );
});
test("Refunds do not recycle delivered codes or credit bonuses twice", async () => {
  const first = await send(owner, "post", "admin/payments/refund", {
    orderId: paidOrder.id,
    reference: "REFUND-TEST-ONLY-001",
    confirmed: true,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const details = (await owner.get("/api/admin/orders/" + paidOrder.id)).body;
  assert.equal(details.payment_status, "refunded");
  assert.equal(details.status, "refunded");
  const code = (
    await pool.query(
      "SELECT state,order_id FROM inventory_codes WHERE order_id=$1",
      [paidOrder.id],
    )
  ).rows[0];
  assert.equal(code.state, "delivered");
  const ledger = (
    await pool.query(
      "SELECT sum(amount)::int AS amount FROM bonus_ledger WHERE order_id=$1",
      [paidOrder.id],
    )
  ).rows[0];
  assert.equal(ledger.amount, 0);
  assert.equal(
    (
      await send(owner, "post", "admin/payments/refund", {
        orderId: paidOrder.id,
        reference: "REFUND-TEST-ONLY-002",
        confirmed: true,
      })
    ).status,
    409,
  );
  const invalid = await send(owner, "post", "admin/inventory/import", {
    productId: automaticId,
    codes: "ACTIVATION-PRIVATE-ONE",
  });
  assert.equal(invalid.body.inserted, 0);
});
test("Branding stays in sync; maintenance and notification switches take effect", async () => {
  assert.equal(
    (
      await update("settings", "main", {
        name: "Sınaq Digione.az",
        logo: "assets/brands/digione-logo.png",
        notificationsEnabled: false,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(owner, "put", "admin/developer-access", {
        enabled: true,
        message: "Texniki yoxlama",
        version: 0,
        entries: [],
      })
    ).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/admin/header/main")).body.data.name,
    "Sınaq Digione.az",
  );
  const anonymous = await agent();
  assert.equal((await anonymous.get("/")).status, 503);
  assert.equal((await owner.get("/")).status, 503);
  assert.equal(
    (
      await send(owner, "post", "admin/orders/" + paidOrder.id + "/notify", {
        message: "Sınaq bildirişi",
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await send(customer, "post", "customer/orders", {
        items: [{ id: manualId, quantity: 1 }],
        idempotencyKey: crypto.randomUUID(),
      })
    ).status,
    503,
  );
  assert.equal(
    (await update("header", "main", { name: "Digione.az" })).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/admin/settings/main")).body.data.name,
    "Digione.az",
  );
  assert.equal(
    (
      await update("settings", "main", {
        notificationsEnabled: true,
        emailEnabled: false,
      })
    ).status,
    200,
  );
  const maintenanceVersion = (await owner.get("/api/admin/developer-access"))
    .body.version;
  assert.equal(
    (
      await send(owner, "put", "admin/developer-access", {
        enabled: false,
        message: "Texniki yoxlama",
        version: maintenanceVersion,
        entries: [],
      })
    ).status,
    200,
  );
  const subscribed = await send(anonymous, "post", "subscribe", {
    email: "notstored@test.example",
  });
  assert.equal(subscribed.status, 503);
  assert.equal(
    Number(
      (
        await pool.query("SELECT count(*) FROM subscriptions WHERE email=$1", [
          "notstored@test.example",
        ])
      ).rows[0].count,
    ),
    0,
  );
  const invalid = await update("products", manualId, {
    variants: [{ name: "Variant", sku: "same", price: -1, stock: 2 }],
  });
  assert.equal(invalid.status, 422);
});

test("Manual delivery requires a recorded handover and notes can be edited without changing status", async () => {
  const before = (await owner.get("/api/admin/products/" + manualId)).body.data
    .stock;
  const r = await send(customer, "post", "customer/orders", {
    items: [{ id: manualId, quantity: 1 }],
    idempotencyKey: crypto.randomUUID(),
  });
  assert.equal(r.status, 201);
  const id = r.body.order.id;
  const noted = await send(owner, "patch", "admin/orders/" + id, {
    status: "pending",
    note: "Müştərinin təlimatı yoxlanılır — sınaq qeydi",
  });
  assert.equal(noted.status, 200);
  assert.ok(
    (await owner.get("/api/admin/orders/" + id)).body.note.includes(
      "sınaq qeydi",
    ),
  );
  assert.ok(!(await customer.get("/api/customer/orders/" + id)).body.note);
  const payment = await send(owner, "post", "admin/payments/confirm", {
    orderId: id,
    reference: "TEST-MANUAL-PAYMENT-ONLY",
    confirmed: true,
  });
  assert.equal(payment.status, 200, JSON.stringify(payment.body));
  assert.equal(
    (await owner.get("/api/admin/orders/" + id)).body.status,
    "payment_confirmed",
  );
  assert.equal(
    (await send(owner, "post", "admin/orders/" + id + "/fulfill", {})).status,
    422,
  );
  const done = await send(owner, "patch", "admin/orders/" + id, {
    status: "completed",
    note: "Sınaq: manual məhsul çatdırılması qeydə alındı.",
  });
  assert.equal(done.status, 200);
  assert.equal(
    (await owner.get("/api/admin/orders/" + id)).body.note,
    "Sınaq: manual məhsul çatdırılması qeydə alındı.",
  );
  assert.equal(
    (
      await send(owner, "post", "admin/payments/refund", {
        orderId: id,
        reference: "TEST-MANUAL-REFUND-ONLY",
        confirmed: true,
      })
    ).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/admin/products/" + manualId)).body.data.stock,
    before - 1,
  );
});

test("Special tables search and paginate against actual records", async () => {
  for (const resource of [
    "payments",
    "inventory",
    "notifications",
    "administrators",
    "customers",
    "products",
    "support",
    "coupons",
    "audit",
  ]) {
    const r = await owner.get(
      `/api/admin/${resource}?q=UNMATCHABLE_QUERY_93b10x&limit=1&page=1`,
    );
    assert.equal(r.status, 200, resource + JSON.stringify(r.body));
    assert.equal(r.body.items.length, 0, resource);
    assert.equal(r.body.total, 0, resource);
  }
  const payment = await owner.get(
    "/api/admin/payments?q=TEST-MANUAL-PAYMENT-ONLY",
  );
  assert.equal(payment.body.items.length, 1);
  const coupon = await owner.get("/api/admin/coupons?q=ONEONLY");
  assert.equal(coupon.body.items.length, 1);
  const administrators = await owner.get(
    "/api/admin/administrators?limit=1&page=2",
  );
  assert.equal(administrators.body.items.length, 1);
  assert.equal(administrators.body.total, 2);
});

test("Late payment on a cancelled order never delivers or restores the same stock twice", async () => {
  const before = (await owner.get("/api/admin/products/" + manualId)).body.data
    .stock;
  const created = await send(customer, "post", "customer/orders", {
    items: [{ id: manualId, quantity: 1 }],
    idempotencyKey: crypto.randomUUID(),
  });
  assert.equal(created.status, 201);
  const id = created.body.order.id;
  assert.equal(
    (
      await send(owner, "patch", "admin/orders/" + id, {
        status: "cancelled",
        note: "Sınaq: ödənişdən əvvəl ləğv",
      })
    ).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/admin/products/" + manualId)).body.data.stock,
    before,
  );
  const late = await send(owner, "post", "admin/payments/confirm", {
    orderId: id,
    reference: "TEST-LATE-PAYMENT-ONLY",
    confirmed: true,
  });
  assert.equal(late.status, 200);
  assert.equal(
    (await owner.get("/api/admin/orders/" + id)).body.status,
    "cancelled",
  );
  assert.equal(
    (
      await send(owner, "post", "admin/orders/" + id + "/fulfill", {
        note: "Gecikmiş ödəniş çatdırılmamalıdır.",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await send(owner, "post", "admin/payments/refund", {
        orderId: id,
        reference: "TEST-LATE-PAYMENT-REFUND-ONLY",
        confirmed: true,
      })
    ).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/admin/products/" + manualId)).body.data.stock,
    before,
  );
});

test("Customer header balance, payment history and avatar uploads are private and persisted", async () => {
  const otherId = (await otherCustomer.get("/api/auth/customer/session")).body
    .customer.id;
  await pool.query(
    "INSERT INTO customer_wallet_ledger(customer_id,amount_cents,reason,source_key) VALUES($1,1250,'Sınaq balans qeydi',$2),($3,400,'Digər sınaq balansı',$4)",
    [customerId, crypto.randomUUID(), otherId, crypto.randomUUID()],
  );
  assert.equal(
    (await customer.get("/api/customer/overview")).body.walletBalanceCents,
    1250,
  );
  assert.equal(
    (await otherCustomer.get("/api/customer/overview")).body.walletBalanceCents,
    400,
  );
  const summary = (await customer.get("/api/customer/summary")).body;
  assert.equal(summary.walletLedger.length, 1);
  assert.ok(summary.payments.length > 0);
  const ownOrders = new Set(
    (
      await pool.query("SELECT id FROM orders WHERE customer_id=$1", [
        customerId,
      ])
    ).rows.map((o) => o.id),
  );
  assert.ok(summary.payments.every((p) => ownOrders.has(p.order_id)));
  const png = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#e4b42d" },
  })
    .png()
    .toBuffer();
  const avatar = await customer
    .post("/api/customer/avatar")
    .set("Origin", config.origin)
    .set("X-CSRF-Token", tokens.get(customer))
    .field("customerId", otherId)
    .attach("image", png, { filename: "avatar.png", contentType: "image/png" });
  assert.equal(avatar.status, 200, JSON.stringify(avatar.body));
  assert.match(avatar.body.avatar, /^\/uploads\/[-a-f0-9]+\.webp$/);
  assert.equal(
    (await customer.get("/api/auth/customer/session")).body.customer.avatar,
    avatar.body.avatar,
  );
  assert.equal(
    (await otherCustomer.get("/api/auth/customer/session")).body.customer
      .avatar,
    null,
  );
  const bad = await customer
    .post("/api/customer/avatar")
    .set("Origin", config.origin)
    .set("X-CSRF-Token", tokens.get(customer))
    .attach(
      "image",
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      ),
      { filename: "fake.png", contentType: "image/png" },
    );
  assert.equal(bad.status, 422);
  const anonymous = await agent();
  assert.equal((await anonymous.get("/api/customer/overview")).status, 401);
});

test("Cabinet routes, profile editing, filters and notification actions enforce customer ownership", async () => {
  const anonymous = await agent();
  assert.equal((await anonymous.get("/profile")).status, 302);
  assert.equal((await anonymous.get("/balance")).status, 302);
  const own = (await customer.get("/api/auth/customer/session")).body.customer,
    other = (await otherCustomer.get("/api/auth/customer/session")).body
      .customer;
  const changed = await send(customer, "patch", "customer/profile", {
    name: "Yenilənmiş Müştəri",
    email: own.email,
    phone: "+994501234567",
    id: other.id,
  });
  assert.equal(changed.status, 200);
  assert.equal(
    (await customer.get("/api/auth/customer/session")).body.customer.name,
    "Yenilənmiş Müştəri",
  );
  assert.equal(
    (await otherCustomer.get("/api/auth/customer/session")).body.customer.name,
    other.name,
  );
  assert.equal(
    (
      await send(customer, "patch", "customer/profile", {
        name: own.name,
        email: "newmail@test.example",
        phone: "+994501234567",
        currentPassword: "wrong",
      })
    ).status,
    422,
  );
  const orders = await customer.get(
    "/api/customer/orders?q=DGN-" + paidOrder.number,
  );
  assert.equal(orders.status, 200);
  assert.equal(orders.body.items.length, 1);
  assert.equal(orders.body.items[0].id, paidOrder.id);
  assert.ok(orders.body.items[0].items.length);
  const filtered = await customer.get("/api/customer/payments?status=refunded");
  assert.equal(filtered.status, 200);
  assert.ok(filtered.body.items.length);
  assert.ok(filtered.body.items.every((p) => p.status === "refunded"));
  assert.equal(
    (await customer.get("/api/customer/orders?from=wrong")).status,
    422,
  );
  const ids = (
    await pool.query(
      "INSERT INTO notifications(customer_id,title,message,kind) VALUES($1,'Kampaniya sınağı','Yalnız öz bildirişi','campaign'),($2,'Başqa hesab','Özəl bildiriş','system') RETURNING id,customer_id",
      [own.id, other.id],
    )
  ).rows;
  const ownNotice = ids.find((n) => n.customer_id === own.id).id,
    otherNotice = ids.find((n) => n.customer_id === other.id).id;
  const list = (await customer.get("/api/customer/notifications?type=campaign"))
    .body;
  assert.ok(list.items.some((n) => n.id === ownNotice));
  assert.ok(!list.items.some((n) => n.id === otherNotice));
  assert.equal(
    (await send(customer, "delete", "customer/notifications/" + otherNotice))
      .status,
    404,
  );
  await send(customer, "patch", "customer/notifications/read", {
    ids: [otherNotice],
  });
  assert.equal(
    (
      await pool.query("SELECT read_at FROM notifications WHERE id=$1", [
        otherNotice,
      ])
    ).rows[0].read_at,
    null,
  );
  assert.equal(
    (
      await send(customer, "patch", "customer/notifications/read", {
        all: true,
      })
    ).status,
    200,
  );
  assert.equal(
    (await customer.get("/api/customer/overview")).body.unreadNotifications,
    0,
  );
  assert.equal(
    (await send(customer, "delete", "customer/notifications/" + ownNotice))
      .status,
    200,
  );
  await pool.query(
    "INSERT INTO notifications(customer_id,title,message,kind) SELECT $1,'Sayğac sınağı','Sınaq bildirişi','system' FROM generate_series(1,61)",
    [own.id],
  );
  assert.equal(
    (await customer.get("/api/customer/summary")).body.unreadNotifications,
    61,
  );
  assert.equal(
    (await customer.get("/api/customer/overview")).body.unreadNotifications,
    61,
  );
});
test("Customer password changes verify the current password and revoke other sessions", async () => {
  assert.equal(
    (
      await send(customer, "post", "customer/password", {
        currentPassword: "wrong",
        newPassword: password + "New",
        confirmPassword: password + "New",
      })
    ).status,
    422,
  );
  await pool.query(
    "INSERT INTO sessions(token_hash,customer_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [crypto.randomBytes(32).toString("hex"), customerId],
  );
  assert.equal(
    (
      await send(customer, "post", "customer/password", {
        currentPassword: password,
        newPassword: password + "New",
        confirmPassword: password + "New",
      })
    ).status,
    200,
  );
  assert.ok((await customer.get("/api/auth/customer/session")).body.customer);
  assert.equal(
    Number(
      (
        await pool.query("SELECT count(*) FROM sessions WHERE customer_id=$1", [
          customerId,
        ])
      ).rows[0].count,
    ),
    1,
  );
  const stored = (
    await pool.query("SELECT password_hash FROM customers WHERE id=$1", [
      customerId,
    ])
  ).rows[0].password_hash;
  assert.ok(await verifyPassword(password + "New", stored));
  assert.ok(!(await verifyPassword(password, stored)));
});

test("Mood music CMS validates tracks, uploads actual MP3 and exposes only configured songs", async () => {
  const meta = (await owner.get("/api/admin/meta")).body;
  assert.ok(
    meta.modules.some((module) => module.id === "mood" && module.singleton),
  );
  const file = await fs.readFile(
    new URL(
      "../../frontend/assets/audio/notification-chime.mp3",
      import.meta.url,
    ),
  );
  const upload = await send(owner, "post", "admin/audio").attach(
    "audio",
    file,
    "fixture.mp3",
  );
  assert.equal(upload.status, 201, JSON.stringify(upload.body));
  assert.match(upload.body.url, /^\/uploads\/audio\/[a-f0-9-]+\.mp3$/);
  const served = await owner.get(upload.body.url);
  assert.equal(served.status, 200);
  assert.match(served.headers["content-type"], /audio\/mpeg/);
  assert.equal(served.body.length, file.length);
  const fake = await send(owner, "post", "admin/audio").attach(
    "audio",
    Buffer.from("ID3<script>alert(1)</script>"),
    "fake.mp3",
  );
  assert.equal(fake.status, 422);
  assert.equal(
    (
      await send(customer, "post", "admin/audio").attach(
        "audio",
        file,
        "fixture.mp3",
      )
    ).status,
    401,
  );
  for (const superTrack of [
    "javascript:alert(1)",
    "//evil.test/a.mp3",
    "http://example.com/a.mp3",
    "https://youtube.com/watch?v=test",
  ]) {
    assert.equal((await update("mood", "main", { superTrack })).status, 422);
  }
  assert.equal((await update("mood", "main", { volume: 101 })).status, 422);
  assert.equal(
    (
      await update("mood", "main", {
        enabled: true,
        volume: 25,
        superTitle: "Test mahnısı",
        superTrack: upload.body.url,
      })
    ).status,
    200,
  );
  const data = await owner.get("/api/storefront-data.js");
  assert.ok(data.text.includes(upload.body.url));
  assert.ok(data.text.includes('"superTitle":"Test mahnısı"'));
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) FROM audit_logs WHERE action='audio_uploaded' AND resource='mood'",
      )
    ).rows[0].count,
    "1",
  );
});

test("Dedicated bonuses route uses the customer session, own ledger and real admin rules", async () => {
  const anonymous = await agent();
  const guest = await anonymous.get("/bonuses");
  assert.equal(guest.status, 302);
  assert.equal(guest.headers.location, "/login?next=%2Fbonuses");
  assert.equal((await anonymous.get("/api/customer/bonuses")).status, 401);
  assert.equal((await customer.get("/bonuses")).status, 200);
  const firstVisit = await customer.get("/api/customer/bonuses");
  assert.equal(firstVisit.body.terms.acceptedAt, null);
  assert.equal(firstVisit.body.balance, undefined);
  assert.equal((await send(customer, "post", "rewards/terms", {
    version: firstVisit.body.terms.version, accepted: true,
  })).status, 200);
  const html = await customer.get("/");
  assert.match(
    html.text,
    /<a\b(?=[^>]*href="\/bonuses")(?=[^>]*dg-action--bonus)[^>]*>/,
  );
  assert.ok(!html.text.includes('id="dg-bonus-panel"'));
  const otherId = (await otherCustomer.get("/api/auth/customer/session")).body
    .customer.id;
  for (let index = 0; index < 14; index++)
    await pool.query(
      "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,10,$2,$3)",
      [customerId, "Bonus səhifə sınağı " + index, crypto.randomUUID()],
    );
  await pool.query(
    "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,-20,'Bonus çıxarışı sınağı',$2),($3,9000,'Başqa müştərinin gizli bonusu',$4)",
    [customerId, crypto.randomUUID(), otherId, crypto.randomUUID()],
  );
  const totals = (
    await pool.query(
      "SELECT sum(amount) AS balance,sum(amount) FILTER(WHERE amount>0) AS credited,-sum(amount) FILTER(WHERE amount<0) AS debited,count(*) AS count FROM bonus_ledger WHERE customer_id=$1",
      [customerId],
    )
  ).rows[0];
  const all = await customer.get("/api/customer/bonuses?customerId=" + otherId);
  assert.equal(all.status, 200);
  assert.equal(all.headers["cache-control"], "no-store");
  assert.equal(all.body.balance, Number(totals.balance));
  assert.equal(all.body.creditedPoints, Number(totals.credited));
  assert.equal(all.body.debitedPoints, Number(totals.debited));
  assert.equal(all.body.total, Number(totals.count));
  assert.equal(all.body.items.length, 12);
  assert.ok(
    all.body.items.every(
      (item) =>
        !item.customer_id &&
        !item.admin_id &&
        !item.reason.includes("Başqa müştərinin"),
    ),
  );
  const second = await customer.get("/api/customer/bonuses?page=2");
  assert.ok(second.body.items.length > 0);
  assert.ok(
    second.body.items.every(
      (item) => !all.body.items.some((first) => first.id === item.id),
    ),
  );
  for (const type of ["earned", "spent"]) {
    const response = await customer.get("/api/customer/bonuses?type=" + type);
    assert.equal(response.status, 200);
    assert.ok(response.body.items.length > 0);
    assert.ok(
      response.body.items.every((item) =>
        type === "earned" ? item.amount > 0 : item.amount < 0,
      ),
    );
  }
  assert.equal(
    (await customer.get("/api/customer/bonuses?type=invalid")).status,
    422,
  );
  const previous = (await owner.get("/api/admin/bonus/main")).body.data;
  assert.equal((await update("bonus", "main", { active: false })).status, 200);
  const inactive = await customer.get("/api/customer/bonuses");
  assert.equal(inactive.body.rules.active, false);
  assert.equal(inactive.body.balance, all.body.balance);
  assert.equal((await update("bonus", "main", previous)).status, 200);
});

test("PUBG subcategories preserve root shelves and verified player identity is stored with the order", async (context) => {
  const root = (
    await pool.query(
      "SELECT id FROM entities WHERE collection='categories' AND data->>'game'='pubg-mobile' AND coalesce(data->>'parentId','')='' AND deleted_at IS NULL LIMIT 1",
    )
  ).rows[0];
  assert.ok(root);
  const children = (
    await pool.query(
      "SELECT id,data FROM entities WHERE collection='categories' AND data->>'parentId'=$1 ORDER BY position",
      [root.id],
    )
  ).rows;
  assert.deepEqual(
    children.map((c) => c.data.name),
    ["ID YÜKLƏMƏ", "ABUNƏLİKLƏR", "EPIN", "WOW COIN"],
  );
  const product = await entity("products", {
    name: "PUBG oyunçu ID sınağı",
    categoryId: root.id,
    price: 10,
    oldPrice: 10,
    stock: 10,
    delivery: "manual",
    active: true,
  });
  const publicResponse = await owner.get("/api/storefront-data.js");
  assert.ok(
    publicResponse.text.includes(
      '"categoryPath":["' + children[0].id + '","' + root.id + '"]',
    ),
  );
  const { pubgAccount } = await import("../src/pubg.js"),
    { hmac } = await import("../src/security.js");
  process.env.PUBG_LOOKUP_PROVIDER = "volsever";
  process.env.PUBG_LOOKUP_API_KEY = "pk_live_fixture_key_for_isolated_tests";
  let mode = "valid";
  const fetchMock = context.mock.method(
    globalThis,
    "fetch",
    async (url, options) => {
      assert.ok(
        String(url).startsWith(
          "https://gate.volsever.com/proxy/api/game/pubg-mobile-global?id=",
        ),
      );
      assert.equal(
        options.headers["X-API-Key"],
        process.env.PUBG_LOOKUP_API_KEY,
      );
      if (mode === "timeout") throw new Error("Timeout");
      if (mode === "invalid") return new Response("Not found", { status: 404 });
      const id = new URL(url).searchParams.get("id");
      return Response.json({
        status: true,
        code: 200,
        data: {
          username: "Sınaq Oyunçusu",
          user_id: mode === "mismatch" ? "9999999999" : id,
        },
      });
    },
  );
  try {
    const lookup = await send(customer, "post", "games/pubg/player", {
      playerId: "5123456789",
    });
    assert.equal(lookup.status, 200, JSON.stringify(lookup.body));
    assert.equal(lookup.body.nickname, "Sınaq Oyunçusu");
    assert.equal(lookup.body.verified, true);
    const identity = {
      playerId: "5123456789",
      verificationToken: lookup.body.verificationToken,
      nickname: "Saxta ad",
    };
    assert.equal(pubgAccount(identity, customerId).nickname, "Sınaq Oyunçusu");
    assert.throws(
      () => pubgAccount({ ...identity, playerId: "5123456788" }, customerId),
      /yenidən/i,
    );
    assert.throws(() => pubgAccount(identity, crypto.randomUUID()), /yenidən/i);
    assert.throws(
      () =>
        pubgAccount(
          { ...identity, verificationToken: identity.verificationToken + "x" },
          customerId,
        ),
      /yenidən/i,
    );
    const expired = JSON.parse(
      Buffer.from(
        identity.verificationToken.split(".")[0],
        "base64url",
      ).toString(),
    );
    expired.expires = Date.now() - 1;
    const payload = Buffer.from(JSON.stringify(expired)).toString("base64url");
    assert.throws(
      () =>
        pubgAccount(
          {
            ...identity,
            verificationToken: payload + "." + hmac("pubg-player:" + payload),
          },
          customerId,
        ),
      /vaxtı bitib/,
    );
    assert.equal(
      (
        await send(customer, "post", "customer/orders", {
          items: [{ id: product, quantity: 1 }],
          idempotencyKey: crypto.randomUUID(),
        })
      ).status,
      422,
    );
    const created = await send(customer, "post", "customer/orders", {
      items: [{ id: product, quantity: 1 }],
      gameAccount: identity,
      idempotencyKey: crypto.randomUUID(),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    for (const request of [
      () => customer.get("/api/customer/orders/" + created.body.order.id),
      () => owner.get("/api/admin/orders/" + created.body.order.id),
    ]) {
      const result = await request();
      assert.equal(result.status, 200);
      const account = result.body.items[0].game_account;
      assert.equal(account.playerId, "5123456789");
      assert.equal(account.nickname, "Sınaq Oyunçusu");
      assert.equal(account.verified, true);
    }
    mode = "invalid";
    assert.equal(
      (
        await send(customer, "post", "games/pubg/player", {
          playerId: "5123456789",
        })
      ).status,
      422,
    );
    mode = "mismatch";
    assert.equal(
      (
        await send(customer, "post", "games/pubg/player", {
          playerId: "5123456789",
        })
      ).status,
      502,
    );
    mode = "timeout";
    assert.equal(
      (
        await send(customer, "post", "games/pubg/player", {
          playerId: "5123456789",
        })
      ).status,
      502,
    );
    assert.equal(
      (await send(customer, "post", "games/pubg/player", { playerId: "abc" }))
        .status,
      422,
    );
    process.env.PUBG_LOOKUP_API_KEY = "";
    assert.throws(
      () =>
        pubgAccount(
          { playerId: "5123456789", nickname: "Saxta ad" },
          customerId,
        ),
      /Sifarişdən əvvəl/,
    );
    assert.equal(
      (
        await send(customer, "post", "customer/orders", {
          items: [{ id: product, quantity: 1 }],
          gameAccount: { playerId: "5123456789" },
          idempotencyKey: crypto.randomUUID(),
        })
      ).status,
      422,
    );
  } finally {
    fetchMock.mock.restore();
    process.env.PUBG_LOOKUP_PROVIDER = "";
    process.env.PUBG_LOOKUP_API_KEY = "";
  }
});

test("Legacy account URLs redirect to canonical pages without checkout/tab conflicts", async () => {
  for (const [old, target] of [
    ["/hesab?checkout=1&tab=profile", "/profile"],
    ["/hesab?checkout=1", "/checkout"],
    ["/hesab?tab=checkout", "/checkout"],
    ["/hesab?tab=orders", "/profile?tab=orders"],
    ["/hesab?tab=balance", "/balance"],
    ["/hesab?tab=bonus", "/bonuses"],
    ["/hesab?tab=support", "/support"],
    ["/hesab.html", "/profile"],
    ["/sebet", "/cart"],
    ["/sebet.html", "/cart"],
    ["/qeydiyyat", "/register"],
    ["/daxil-ol", "/login"],
  ]) {
    const r = await customer.get(old);
    assert.equal(r.status, 301, old);
    assert.equal(r.headers.location, target, old);
  }
  const anonymous = await agent();
  assert.equal((await anonymous.get("/cart")).status, 200);
  for (const target of ["/checkout", "/support"]) {
    const r = await anonymous.get(target);
    assert.equal(r.status, 302);
    assert.ok(r.headers.location.startsWith("/login?next="));
    assert.equal((await customer.get(target)).status, 200);
  }
  assert.equal((await anonymous.get("/customer.html")).status, 404);
});

test("Subcategories have exclusive scoped CRUD, parent filters, search routes and permissions", async () => {
  const parent = await entity("categories", {
    name: "Ayrı əsas kateqoriya",
    active: true,
  });
  const child = await entity("subcategories", {
    name: "Ayrı alt kateqoriya",
    parentId: parent,
    active: true,
  });
  const meta = (await owner.get("/api/admin/meta")).body;
  assert.ok(meta.modules.some((module) => module.id === "subcategories"));
  assert.ok(
    !meta.modules
      .find((module) => module.id === "categories")
      .fields.some((field) => field.key === "parentId"),
  );
  assert.equal(
    meta.categories.find((category) => category.id === child).parentId,
    parent,
  );
  assert.ok(
    (await owner.get("/api/admin/categories?limit=100")).body.items.every(
      (row) => !row.data.parentId,
    ),
  );
  assert.ok(
    (await owner.get("/api/admin/subcategories?limit=100")).body.items.every(
      (row) => row.data.parentId,
    ),
  );
  assert.deepEqual(
    (
      await owner.get("/api/admin/subcategories?categoryId=" + parent)
    ).body.items.map((row) => row.id),
    [child],
  );
  assert.equal((await owner.get("/api/admin/categories/" + child)).status, 404);
  assert.equal(
    (await owner.get("/api/admin/subcategories/" + parent)).status,
    404,
  );
  assert.equal(
    (
      await send(owner, "post", "admin/categories", {
        data: { name: "Yanlış bölmə", parentId: parent },
      })
    ).status,
    422,
  );
  for (const data of [
    { name: "Valideynsiz" },
    { name: "Yanlış valideyn", parentId: "missing" },
    { name: "İç-içə", parentId: child },
  ])
    assert.equal(
      (await send(owner, "post", "admin/subcategories", { data })).status,
      422,
    );
  assert.equal(
    (await update("subcategories", child, { name: "Dəyişmiş alt kateqoriya" }))
      .status,
    200,
  );
  const search = (
    await owner.get(
      "/api/admin/search?q=" + encodeURIComponent("Dəyişmiş alt kateqoriya"),
    )
  ).body.items;
  assert.equal(
    search.find((row) => row.id === child).collection,
    "subcategories",
  );
  // Other section routes cannot mutate, duplicate or delete this child.
  const row = (await owner.get("/api/admin/subcategories/" + child)).body;
  assert.equal(
    (
      await send(owner, "put", "admin/categories/" + child, {
        data: row.data,
        version: row.version,
      })
    ).status,
    404,
  );
  assert.equal(
    (await send(owner, "post", "admin/categories/" + child + "/duplicate", {}))
      .status,
    404,
  );
  assert.equal(
    (await send(owner, "delete", "admin/categories/" + child)).status,
    404,
  );
  assert.equal(
    (
      await send(owner, "post", "admin/categories/bulk", {
        ids: [child],
        action: "hide",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await send(owner, "post", "admin/categories/reorder", {
        ids: [child],
        versions: { [child]: row.version },
      })
    ).status,
    422,
  );
  const copy = await send(
    owner,
    "post",
    "admin/subcategories/" + child + "/duplicate",
    {},
  );
  assert.equal(copy.status, 201);
  assert.equal(
    (await owner.get("/api/admin/subcategories/" + copy.body.id)).body.data
      .parentId,
    parent,
  );
  assert.equal(
    (await send(owner, "delete", "admin/subcategories/" + copy.body.id)).status,
    200,
  );
  const product = await entity("products", {
    name: "Alt kateqoriya məhsulu",
    categoryId: child,
    price: 5,
    oldPrice: 5,
    active: true,
  });
  assert.equal(
    (await send(owner, "delete", "admin/subcategories/" + child)).status,
    409,
  );
  const published = (await owner.get("/api/public")).body;
  assert.ok(
    published.products
      .find((item) => item.id === product)
      .categoryPath.includes(parent),
  );
  assert.equal(
    (await send(owner, "delete", "admin/products/" + product)).status,
    200,
  );
  assert.equal(
    (await send(owner, "delete", "admin/subcategories/" + child)).status,
    200,
  );
  assert.equal(
    (await owner.get("/api/admin/subcategories/" + child)).status,
    404,
  );
  assert.equal(
    (await send(owner, "delete", "admin/categories/" + parent)).status,
    200,
  );
});

test("Product sorting preserves filtered and other-page slots and rejects stale or invalid orders", async () => {
  const parent = await entity("categories", {
    name: "Sıralama sınağı",
    active: true,
  });
  const prefix = "sort-fixture-" + crypto.randomUUID();
  await pool.query(
    `INSERT INTO entities(collection,id,data,position)
    SELECT 'products',$1||'-'||i,jsonb_build_object('name',$1||'-'||i,'categoryId',$2::text,'price',5,'oldPrice',5,'active',true,'order',i,'stock',10,'delivery','manual'),i
    FROM generate_series(1,105) AS i`,
    [prefix, parent],
  );
  const all = async () =>
    (
      await pool.query(
        "SELECT id,position,version,data FROM entities WHERE collection='products' AND deleted_at IS NULL ORDER BY position,created_at,id",
      )
    ).rows;
  const before = await all();
  const page = (
    await owner.get("/api/admin/products?limit=100&page=2&categoryId=" + parent)
  ).body;
  assert.equal(page.total, 105);
  assert.equal(page.items.length, 5);
  const ids = page.items.map((row) => row.id).reverse();
  const versions = Object.fromEntries(
    page.items.map((row) => [row.id, row.version]),
  );
  const chosen = new Set(ids);
  let cursor = 0;
  const expected = before.map((row) =>
    chosen.has(row.id) ? ids[cursor++] : row.id,
  );
  const result = await send(owner, "post", "admin/products/reorder", {
    ids,
    versions,
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const after = await all();
  assert.deepEqual(
    after.map((row) => row.id),
    expected,
  );
  assert.ok(after.every((row) => row.position === row.data.order));
  const publicIds = (await owner.get("/api/public")).body.products
    .filter((product) => product.categoryId === parent)
    .map((product) => product.id);
  assert.deepEqual(
    publicIds,
    expected.filter((id) => id.startsWith(prefix)),
  );
  assert.equal(
    (await send(owner, "post", "admin/products/reorder", { ids, versions }))
      .status,
    409,
  );
  const validVersions = Object.fromEntries(
    after.map((row) => [row.id, row.version]),
  );
  for (const payload of [
    { ids: [], versions: {} },
    { ids: [ids[0], ids[0]], versions: validVersions },
    { ids: ["missing-product"], versions: { "missing-product": 1 } },
    { ids: [parent], versions: { [parent]: 1 } },
    { ids: [ids[0]] },
  ])
    assert.equal(
      (await send(owner, "post", "admin/products/reorder", payload)).status,
      422,
    );
  assert.deepEqual(
    (await all()).map((row) => row.id),
    expected,
  );
  // A sparse filtered selection swaps only its own global positions.
  const sparse = [expected[0], expected[5], expected[12]].reverse();
  const sparseSet = new Set(sparse);
  cursor = 0;
  const sparseExpected = expected.map((id) =>
    sparseSet.has(id) ? sparse[cursor++] : id,
  );
  assert.equal(
    (
      await send(owner, "post", "admin/products/reorder", {
        ids: sparse,
        versions: validVersions,
      })
    ).status,
    200,
  );
  assert.deepEqual(
    (await all()).map((row) => row.id),
    sparseExpected,
  );
});

test("Guest quick buy verifies demo code, ID and terms on the server without real payment or stock effects", async () => {
  const parent = await entity("categories", {
    name: "Demo alış kateqoriyası",
    game: "pubg-mobile",
    active: true,
  });
  const product = await entity("products", {
    name: "Demo UC sınağı",
    categoryId: parent,
    price: 3,
    oldPrice: 3,
    stock: 0,
    active: true,
    delivery: "manual",
  });
  const guest = await agent();
  const quote = await guest.get("/api/demo/checkout/" + product);
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  assert.equal(quote.body.requiresPlayerId, true);
  assert.equal(quote.body.unitCents, 300);
  assert.ok(
    quote.headers["set-cookie"].some(
      (cookie) =>
        cookie.startsWith("dg_demo_checkout=") && cookie.includes("HttpOnly"),
    ),
  );
  const snapshot = async () =>
    (
      await pool.query(
        `SELECT
    (SELECT count(*) FROM orders) AS orders,
    (SELECT count(*) FROM payments) AS payments,
    (SELECT count(*) FROM bonus_ledger) AS bonuses,
    (SELECT jsonb_agg(jsonb_build_array(id,state,order_id) ORDER BY id) FROM inventory_codes) AS inventory,
    (SELECT data->>'stock' FROM entities WHERE collection='products' AND id=$1) AS stock`,
        [product],
      )
    ).rows[0];
  const before = await snapshot();
  const { hmac } = await import("../src/security.js");
  const payload = Buffer.from(
    JSON.stringify({
      game: "pubg-mobile",
      playerId: "5123456789",
      nickname: "İzolə edilmiş sınaq oyunçusu",
      customerId: null,
      issued: Date.now(),
      expires: Date.now() + 600000,
      provider: "volsever",
    }),
  ).toString("base64url");
  const body = {
    productId: product,
    quantity: 1,
    playerId: "5123456789",
    verificationToken: payload + "." + hmac("pubg-player:" + payload),
    termsAccepted: true,
    termsVersion: quote.body.termsVersion,
    expectedUnitCents: quote.body.unitCents,
    idempotencyKey: crypto.randomUUID(),
    code: "demo2026digione",
  };
  const rejected = [
    { ...body, verificationToken: "" },
    { ...body, termsAccepted: false },
    { ...body, termsVersion: "old" },
    { ...body, code: "wrong" },
    { ...body, code: "" },
    { ...body, playerId: "abc" },
    { ...body, quantity: 0 },
    { ...body, expectedUnitCents: 1 },
    { ...body, idempotencyKey: "invalid" },
  ];
  for (const input of rejected) {
    const response = await send(guest, "post", "demo/orders", input);
    assert.ok(
      [422, 409].includes(response.status),
      JSON.stringify(response.body),
    );
  }
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM demo_orders WHERE product_id=$1",
          [product],
        )
      ).rows[0].count,
    ),
    0,
  );
  const results = await Promise.all([
    send(guest, "post", "demo/orders", body),
    send(guest, "post", "demo/orders", body),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 201]);
  assert.equal(results[0].body.order.id, results[1].body.order.id);
  const receipt = results[0].body.order;
  assert.match(receipt.number, /^DMO-\d+$/);
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.demo, true);
  assert.equal(receipt.totalCents, 300);
  assert.equal(receipt.gameAccount.playerId, "5123456789");
  assert.equal(receipt.gameAccount.verified, true);
  assert.ok(!JSON.stringify(receipt).includes("demo2026digione"));
  assert.ok(!Object.hasOwn(receipt, "owner_hash"));
  assert.equal(
    (await send(guest, "post", "demo/orders", { ...body, quantity: 2 })).status,
    409,
  );
  assert.deepEqual(await snapshot(), before);
  const row = (
    await pool.query("SELECT * FROM demo_orders WHERE id=$1", [receipt.id])
  ).rows[0];
  assert.equal(row.customer_id, null);
  assert.ok(row.terms_accepted_at);
  assert.equal(row.terms_version, quote.body.termsVersion);
  assert.ok(!JSON.stringify(row).includes("demo2026digione"));
  const anonymous = await agent();
  assert.equal((await anonymous.get("/api/admin/demo-orders")).status, 401);
  assert.equal((await guest.get("/api/demo/orders/" + receipt.id)).status, 404);
  const list = await owner.get("/api/admin/demo-orders?q=" + receipt.number);
  assert.equal(list.status, 200);
  assert.equal(list.body.items[0].id, receipt.id);
  assert.ok(!JSON.stringify(list.body).includes("owner_hash"));
  const details = await owner.get("/api/admin/demo-orders/" + receipt.id);
  assert.equal(details.body.game_account.playerId, "5123456789");
  assert.ok(!JSON.stringify(details.body).includes("idempotency_key"));
  const content = contentManager;
  assert.equal((await content.get("/api/admin/demo-orders")).status, 403);
  assert.equal(
    (await content.get("/api/admin/demo-orders/" + receipt.id)).status,
    403,
  );
});

test("Demo purchases work for regular products and signed-in customers and respect availability switches", async () => {
  const parent = await entity("categories", {
    name: "Demo adi kateqoriya",
    active: true,
  });
  const product = await entity("products", {
    name: "Demo adi məhsul",
    categoryId: parent,
    price: 2,
    oldPrice: 2,
    active: true,
    stock: 0,
    delivery: "automatic",
  });
  const quote = await customer.get("/api/demo/checkout/" + product);
  assert.equal(quote.status, 200);
  assert.equal(quote.body.requiresPlayerId, false);
  const input = {
    productId: product,
    quantity: 2,
    termsAccepted: true,
    termsVersion: quote.body.termsVersion,
    expectedUnitCents: quote.body.unitCents,
    idempotencyKey: crypto.randomUUID(),
    code: "demo2026digione",
  };
  const result = await send(customer, "post", "demo/orders", input);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.order.totalCents, 400);
  assert.deepEqual(result.body.order.gameAccount, {});
  assert.equal(
    (
      await pool.query("SELECT customer_id FROM demo_orders WHERE id=$1", [
        result.body.order.id,
      ])
    ).rows[0].customer_id,
    customerId,
  );
  assert.equal(
    (await update("products", product, { active: false })).status,
    200,
  );
  assert.equal(
    (await customer.get("/api/demo/checkout/" + product)).status,
    422,
  );
  assert.equal(
    (
      await send(customer, "post", "demo/orders", {
        ...input,
        idempotencyKey: crypto.randomUUID(),
      })
    ).status,
    422,
  );
  assert.equal(
    (await update("products", product, { active: true })).status,
    200,
  );
  assert.equal(
    (await update("categories", parent, { active: false })).status,
    200,
  );
  assert.equal(
    (await customer.get("/api/demo/checkout/" + product)).status,
    422,
  );
  assert.equal(
    (await update("categories", parent, { active: true })).status,
    200,
  );
  const settings = (await owner.get("/api/admin/settings/main")).body.data;
  try {
    assert.equal(
      (await update("settings", "main", { demoCheckoutActive: false })).status,
      200,
    );
    assert.equal(
      (await customer.get("/api/demo/checkout/" + product)).status,
      503,
    );
    assert.equal(
      (
        await send(customer, "post", "demo/orders", {
          ...input,
          idempotencyKey: crypto.randomUUID(),
        })
      ).status,
      503,
    );
  } finally {
    assert.equal(
      (
        await update("settings", "main", {
          demoCheckoutActive: settings.demoCheckoutActive ?? true,
        })
      ).status,
      200,
    );
  }
});

async function qualifyWheel(id) {
  await pool.query(
    "INSERT INTO orders(customer_id,status,payment_status,subtotal_cents,total_cents,idempotency_key,paid_at,completed_at) VALUES($1,'completed','paid',500,500,$2,now(),now())",
    [id, crypto.randomUUID()],
  );
}
async function wheelCustomer() {
  const buyer = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) SELECT 'Wheel Test',$1,password_hash FROM customers WHERE id=$2 RETURNING *",
      [crypto.randomUUID() + "@wheel.test", customerId],
    )
  ).rows[0];
  await qualifyWheel(buyer.id);
  return buyer;
}

test("Wheel probabilities exactly match all 100 draws and never select inactive hardware", async () => {
  const { wheelPrizes, selectWheelPrize } =
    await import("../src/lucky-wheel.js");
  const counts = {};
  for (let value = 0; value < 100; value++) {
    const prize = selectWheelPrize(value);
    counts[prize.key] = (counts[prize.key] || 0) + 1;
    assert.equal(prize.active, true);
  }
  for (const prize of wheelPrizes)
    assert.equal(counts[prize.key] || 0, prize.weight);
  assert.equal(
    wheelPrizes.reduce((sum, prize) => sum + prize.weight, 0),
    100,
  );
  assert.equal(counts.iphone, undefined);
  assert.equal(counts.watch, undefined);
  assert.throws(() => selectWheelPrize(100));
  assert.throws(() => selectWheelPrize(-1));
});
test("Wheel API requires login, prevents concurrent and refreshed daily spins, and ignores client prizes", async () => {
  const guest = await agent();
  assert.equal(
    (
      await send(guest, "post", "wheel/spin", {
        requestId: crypto.randomUUID(),
      })
    ).status,
    401,
  );
  assert.equal((await guest.get("/api/wheel/state")).status, 401);
  const catalog = await guest.get("/api/wheel/catalog");
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.prizes.length, 7);
  assert.ok(catalog.body.prizes.every((p) => p.active));
  await qualifyWheel(customerId);
  const initial = await customer.get("/api/wheel/state");
  assert.equal(initial.body.canSpin, true);
  const requestId = crypto.randomUUID();
  const response = await Promise.all([
    send(customer, "post", "wheel/spin", {
      requestId,
      prize: "iphone",
      amount: 999999,
    }),
    send(customer, "post", "wheel/spin", {
      requestId,
      prize: "iphone",
      amount: 999999,
    }),
  ]);
  assert.deepEqual(response.map((item) => item.status).sort(), [200, 201]);
  assert.equal(response[0].body.spin.id, response[1].body.spin.id);
  assert.ok(!["iphone", "watch"].includes(response[0].body.spin.prize.key));
  const id = response[0].body.spin.id;
  assert.equal(
    (
      await send(customer, "post", "wheel/spin", {
        requestId: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  const reloaded = await customer.get("/api/wheel/state");
  assert.equal(reloaded.body.canSpin, false);
  assert.equal(reloaded.body.currentSpin.id, id);
  assert.equal(reloaded.body.history.filter((row) => row.id === id).length, 1);
  assert.ok(
    Date.parse(reloaded.body.nextAvailableAt) >
      Date.parse(reloaded.body.serverNow),
  );
  assert.equal(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Baku",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(reloaded.body.nextAvailableAt)),
    "00:00",
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM lucky_spins WHERE customer_id=$1 AND request_id=$2",
          [customerId, requestId],
        )
      ).rows[0].count,
    ),
    1,
  );
  assert.ok(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM bonus_ledger WHERE source_key=$1",
          ["wheel:" + id],
        )
      ).rows[0].count,
    ) <= 1,
  );
  assert.equal(
    (
      await send(otherCustomer, "post", `wheel/spins/${id}/claim`, {
        playerId: "5123456789",
      })
    ).status,
    404,
  );
  assert.ok(
    !(await otherCustomer.get("/api/wheel/state")).body.history.some(
      (row) => row.id === id,
    ),
  );
  assert.equal(
    (
      await customer
        .post("/api/wheel/spin")
        .send({ requestId: crypto.randomUUID() })
    ).status,
    403,
  );
});
test("Wheel bonus awards are automatic and idempotent; coupons are personal and redeem exactly once", async () => {
  const { spinWheel } = await import("../src/lucky-wheel.js");
  const { balance, createOrder } = await import("../src/commerce.js");
  for (const [draw, points] of [
    [0, 2000],
    [5, 1000],
  ]) {
    const buyer = await wheelCustomer(),
      requestId = crypto.randomUUID();
    const result = await spinWheel(buyer, { requestId }, { draw: () => draw });
    assert.equal(result.spin.bonusPoints, points);
    assert.equal(await balance(buyer.id), points);
    const repeated = await spinWheel(
      buyer,
      { requestId },
      {
        draw: () => {
          throw new Error("Must not draw twice");
        },
      },
    );
    assert.equal(repeated.spin.id, result.spin.id);
    assert.equal(await balance(buyer.id), points);
  }
  const category = await entity("categories", {
    name: "Wheel coupon category",
    active: true,
  });
  const product = await entity("products", {
    name: "Wheel coupon product",
    categoryId: category,
    price: 20,
    oldPrice: 20,
    active: true,
    stock: 10,
    delivery: "manual",
  });
  for (const [draw, percent] of [
    [10, 5],
    [20, 15],
  ]) {
    const buyer = await wheelCustomer(),
      requestId = crypto.randomUUID();
    const prize = await spinWheel(buyer, { requestId }, { draw: () => draw });
    assert.ok(prize.spin.couponCode.startsWith("WHEEL-"));
    const coupon = (
      await pool.query(
        "SELECT data FROM entities WHERE collection='coupons' AND data->>'code'=$1",
        [prize.spin.couponCode],
      )
    ).rows[0].data;
    assert.equal(coupon.customerId, buyer.id);
    assert.equal(coupon.value, percent);
    assert.equal(coupon.usageLimit, 1);
    await assert.rejects(
      () =>
        createOrder(
          { id: customerId },
          {
            items: [{ id: product, quantity: 1 }],
            coupon: prize.spin.couponCode,
            idempotencyKey: crypto.randomUUID(),
          },
        ),
      (error) => error.status === 422,
    );
    const order = await createOrder(buyer, {
      items: [{ id: product, quantity: 1 }],
      coupon: prize.spin.couponCode,
      idempotencyKey: crypto.randomUUID(),
    });
    assert.equal(order.discount_cents, 20 * percent);
    await assert.rejects(
      () =>
        createOrder(buyer, {
          items: [{ id: product, quantity: 1 }],
          coupon: prize.spin.couponCode,
          idempotencyKey: crypto.randomUUID(),
        }),
      (error) => error.status === 422,
    );
    const retry = await spinWheel(buyer, { requestId }, { draw: () => draw });
    assert.equal(retry.spin.couponCode, prize.spin.couponCode);
    assert.equal(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM entities WHERE collection='coupons' AND data->>'code'=$1",
            [prize.spin.couponCode],
          )
        ).rows[0].count,
      ),
      1,
    );
  }
});
test("Wheel UC claims are private, durable and cannot be claimed twice or redirected to another ID", async () => {
  const { spinWheel, claimWheelUc, wheelState } =
    await import("../src/lucky-wheel.js");
  for (const [draw, amount] of [
    [30, 60],
    [50, 10],
  ]) {
    const buyer = await wheelCustomer();
    const result = await spinWheel(
      buyer,
      { requestId: crypto.randomUUID() },
      { draw: () => draw },
    );
    assert.equal(result.spin.prize.amount, amount);
    assert.equal(result.spin.claimStatus, "unclaimed");
    await assert.rejects(
      () => claimWheelUc(customerId, result.spin.id, "5123456789"),
      (error) => error.status === 404,
    );
    await assert.rejects(
      () => claimWheelUc(buyer.id, result.spin.id, "bad-id"),
      (error) => error.status === 422,
    );
    const claims = await Promise.all([
      claimWheelUc(buyer.id, result.spin.id, "5123456789"),
      claimWheelUc(buyer.id, result.spin.id, "5123456789"),
    ]);
    assert.deepEqual(claims.map((row) => row.replayed).sort(), [false, true]);
    assert.ok(claims[0].spin.claimedAt);
    await assert.rejects(
      () => claimWheelUc(buyer.id, result.spin.id, "5123456788"),
      (error) => error.status === 409,
    );
    const state = await wheelState(buyer.id);
    assert.equal(state.history[0].claimStatus, "requested");
    assert.equal(state.history[0].playerId, "5123456789");
  }
  const buyer = await wheelCustomer();
  const empty = await spinWheel(
    buyer,
    { requestId: crypto.randomUUID() },
    { draw: () => 70 },
  );
  assert.equal(empty.spin.prize.kind, "empty");
  assert.equal(empty.spin.bonusPoints, 0);
  assert.equal(empty.spin.couponCode, "");
  await assert.rejects(
    () => claimWheelUc(buyer.id, empty.spin.id, "5123456789"),
    (error) => error.status === 422,
  );
});
test("Wheel resets on the next Baku calendar day and rolls back a failed credit atomically", async () => {
  const { spinWheel, wheelState } = await import("../src/lucky-wheel.js");
  const buyer = await wheelCustomer();
  const first = await spinWheel(
    buyer,
    { requestId: crypto.randomUUID() },
    { draw: () => 0 },
  );
  await pool.query("UPDATE lucky_spins SET spin_day=spin_day-1 WHERE id=$1", [
    first.spin.id,
  ]);
  assert.equal((await wheelState(buyer.id)).canSpin, true);
  const second = await spinWheel(
    buyer,
    { requestId: crypto.randomUUID() },
    { draw: () => 5 },
  );
  assert.notEqual(second.spin.id, first.spin.id);
  assert.equal((await wheelState(buyer.id)).bonusBalance, 3000);
  const failure = await wheelCustomer();
  await pool.query(
    `CREATE FUNCTION test_wheel_credit_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.customer_id='${failure.id}'::uuid THEN RAISE EXCEPTION 'isolated credit failure'; END IF; RETURN NEW; END$$`,
  );
  await pool.query(
    "CREATE TRIGGER test_wheel_credit_failure BEFORE INSERT ON bonus_ledger FOR EACH ROW EXECUTE FUNCTION test_wheel_credit_failure()",
  );
  try {
    await assert.rejects(
      () =>
        spinWheel(
          failure,
          { requestId: crypto.randomUUID() },
          { draw: () => 0 },
        ),
      /isolated credit failure/,
    );
    assert.equal((await wheelState(failure.id)).canSpin, true);
    assert.equal((await wheelState(failure.id)).bonusBalance, 0);
  } finally {
    await pool.query("DROP TRIGGER test_wheel_credit_failure ON bonus_ledger");
    await pool.query("DROP FUNCTION test_wheel_credit_failure()");
  }
});

test("Product details keep each SKU name, exact subcategory siblings and real product reviews", async () => {
  const parent = await entity("categories", {
    name: "Detal sınaq",
    active: true,
  });
  const sub = await entity("subcategories", {
    name: "ID yükləmə sınaq",
    parentId: parent,
    game: "pubg-mobile",
    pubgSection: "id-yukleme",
    active: true,
  });
  const other = await entity("subcategories", {
    name: "Abunəlik sınaq",
    parentId: parent,
    game: "pubg-mobile",
    pubgSection: "abunelikler",
    active: true,
  });
  await pool.query(
    "UPDATE entities SET data=data||jsonb_build_object('pubgSection',CASE WHEN id=$1 THEN 'id-yukleme' ELSE 'abunelikler' END) WHERE collection='categories' AND id IN ($1,$2)",
    [sub, other],
  );
  const base = {
    categoryId: sub,
    price: 10,
    oldPrice: 12,
    stock: 3,
    delivery: "manual",
    active: true,
    familySlug: "isolated-detail-family",
    familyName: "Ortaq ailə",
  };
  const first = await entity("products", {
    ...base,
    name: "Tam məhsul adı · 60 UC",
  });
  const sibling = await entity("products", {
    ...base,
    name: "Tam məhsul adı · 325 UC",
  });
  const excluded = await entity("products", {
    ...base,
    categoryId: other,
    name: "Digər alt kateqoriya",
  });
  const result = await customer.get("/api/products/" + first);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.product.name, "Tam məhsul adı · 60 UC");
  assert.equal(result.body.product.requiresPlayerId, true);
  assert.ok(result.body.related.some((p) => p.id === sibling));
  assert.ok(
    !result.body.related.some((p) => p.id === first || p.id === excluded),
  );
  assert.equal(result.body.rating, null);
  assert.equal(result.body.reviews.length, 0);
  const subscription = await customer.get("/api/products/" + excluded);
  assert.equal(subscription.body.product.requiresPlayerId, false);
  const quote = await customer.get("/api/demo/checkout/" + excluded);
  assert.equal(quote.body.requiresPlayerId, false);
  const order = await send(customer, "post", "customer/orders", {
    items: [{ id: excluded, quantity: 1 }],
    idempotencyKey: crypto.randomUUID(),
  });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  assert.deepEqual(
    (await customer.get("/api/customer/orders/" + order.body.order.id)).body
      .items[0].game_account,
    {},
  );
});

test("Admin command search finds customers and orders only with their read permissions", async () => {
  const c = (
    await pool.query("SELECT id,name,email FROM customers WHERE id=$1", [
      customerId,
    ])
  ).rows[0];
  assert.ok(c);
  const found = await owner.get(
    "/api/admin/search?q=" + encodeURIComponent(c.email),
  );
  assert.equal(found.status, 200);
  assert.ok(
    found.body.items.some((r) => r.collection === "customers" && r.id === c.id),
  );
  const limited = await contentManager.get(
    "/api/admin/search?q=" + encodeURIComponent(c.email),
  );
  assert.equal(limited.status, 200);
  assert.ok(
    !limited.body.items.some((r) =>
      ["customers", "orders"].includes(r.collection),
    ),
  );
  const order = (
    await pool.query(
      "SELECT id,number FROM orders ORDER BY created_at DESC LIMIT 1",
    )
  ).rows[0];
  if (order) {
    const result = await owner.get(
      "/api/admin/search?q=" + encodeURIComponent("DGN-" + order.number),
    );
    assert.equal(result.status, 200);
    assert.ok(
      result.body.items.some(
        (r) => r.collection === "orders" && r.id === order.id,
      ),
    );
  }
  assert.deepEqual((await owner.get("/api/admin/search?q=a")).body.items, []);
  assert.equal((await customer.get("/api/admin/search?q=Steam")).status, 401);
});
