import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../env.js";
import supertest from "supertest";
const target = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  ["127.0.0.1", "localhost"].includes(target.hostname) &&
    target.pathname.endsWith("_test"),
);
process.env.DATABASE_URL = target.href;
process.env.NODE_ENV = "test";
const { pool } = await import("../src/db.js"),
  { migrate } = await import("../scripts/migrate.js"),
  { seed } = await import("../scripts/seed.js"),
  { hash } = await import("../src/security.js"),
  { createApp } = await import("../src/app.js"),
  { config } = await import("../src/config.js"),
  { csvCell } = await import("../src/csv.js");
const app = createApp();
let buyer, other, owner, csrf, order;
const product = "system-product",
  category = "system-category";
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('categories',$1,$2),('products',$3,$4)",
    [
      category,
      { name: "Sistem kateqoriyası", active: true },
      product,
      {
        name: "Təhlükəsiz kart",
        slug: "system-card",
        description: 'Kart <script>alert("xss")</script>',
        active: true,
        categoryId: category,
        price: 10,
        oldPrice: 12,
        costPrice: 8,
        stock: 5,
        delivery: "manual",
        image: "/assets/images/products/steam-800.webp",
      },
    ],
  );
  buyer = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Sistem Alıcı','system@example.test','unused') RETURNING id",
    )
  ).rows[0].id;
  const otherId = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Digər Alıcı','other-system@example.test','unused') RETURNING id",
    )
  ).rows[0].id;
  const admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id,support_only) VALUES('Sistem Admin','system-admin@example.test','unused','super_admin',false) RETURNING id",
    )
  ).rows[0].id;
  async function agent(kind, id) {
    const a = supertest.agent(app),
      token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      `INSERT INTO sessions(token_hash,${kind === "admin" ? "admin_id" : "customer_id"},expires_at) VALUES($1,$2,now()+interval '1 day')`,
      [hash(token), id],
    );
    a.set("Cookie", `dg_${kind}=${token}`);
    return a;
  }
  owner = await agent("admin", admin);
  buyer = { id: buyer, agent: await agent("customer", buyer) };
  other = await agent("customer", otherId);
  csrf = (await buyer.agent.get("/api/auth/csrf")).body.csrf;
  order = (
    await pool.query(
      "INSERT INTO orders(customer_id,subtotal_cents,total_cents,status,payment_status,idempotency_key,completed_at) VALUES($1,1000,1000,'completed','paid',$2,now()) RETURNING id",
      [buyer.id, crypto.randomUUID()],
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO order_items(order_id,product_id,name,category_id,quantity,unit_cents,delivery,cost_cents,cost_recorded) VALUES($1,$2,'Təhlükəsiz kart',$3,1,1000,'manual',800,true)",
    [order, product, category],
  );
  await pool.query(
    "INSERT INTO payments(order_id,provider,reference,amount_cents,status) VALUES($1,'test','system-test',1000,'paid')",
    [order],
  );
});
after(() => pool.end());
const review = () =>
  buyer.agent
    .post("/api/customer/reviews")
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf);
test("System: product HTML contains crawlable content, safe structured data and canonical metadata", async () => {
  const path=(await supertest(app).get('/api/public')).body.products.find(p=>p.id===product).url;
  assert.equal((await supertest(app).get('/product/system-card')).status,301);
  const r = await supertest(app).get(path+"?utm_source=test");
  assert.equal(r.status, 200);
  assert.ok(r.text.includes("data-server-product"));
  assert.ok(r.text.includes("Təhlükəsiz kart"));
  assert.ok(!r.text.includes('<script>alert("xss")</script>'));
  const schema = JSON.parse(
    r.text.match(
      /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/,
    )[1],
  );
  const p = schema["@graph"].find((n) => n["@type"] === "Product");
  assert.equal(p.offers.price, "10.00");
  assert.equal(p.aggregateRating, undefined);
  assert.ok(r.text.includes('name="twitter:card"'));
  assert.ok(!r.text.match(/rel="canonical"[^>]*utm_source/));
  assert.ok(r.headers["content-security-policy"].includes("nonce-"));
  const missing = await supertest(app).get("/product/missing-product");
  assert.equal(missing.status, 404);
  assert.ok(missing.text.includes("Səhifə tapılmadı"));
  assert.ok(!missing.text.includes('"@type":"Offer"'));
});
test("System: category pages, sitemap and robots use public canonical URLs only", async () => {
  const d = (await supertest(app).get("/api/public")).body,
    c = d.categories.find((c) => c.id === category);
  const page = await supertest(app).get(c.url);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('data-category-id="' + category + '"'));
  assert.ok(page.text.includes("data-server-category"));
  assert.ok(page.text.includes('<base href="/">'));
  const map = await supertest(app).get("/sitemap.xml");
  assert.ok(map.text.includes(d.products.find(p=>p.id===product).url));
  assert.ok(!map.text.includes("/product/pubg-60"));
  assert.ok(!map.text.includes("/checkout"));
  const robots = await supertest(app).get("/robots.txt");
  assert.ok(robots.text.includes("Disallow: /admin"));
});
test("System: private routes have noindex, public data compresses and auth remains private", async () => {
  const privatePage = await supertest(app).get("/cart");
  assert.match(privatePage.headers["x-robots-tag"], /noindex/);
  assert.match(privatePage.text, /name="robots" content="noindex,nofollow"/);
  const pub = await supertest(app)
    .get("/api/public")
    .set("Accept-Encoding", "gzip");
  assert.equal(pub.headers["content-encoding"], "gzip");
  const auth = await buyer.agent
    .get("/api/auth/csrf")
    .set("Accept-Encoding", "gzip");
  assert.equal(auth.headers["content-encoding"], undefined);
  assert.match(auth.headers["cache-control"], /no-store/);
});
test("System: review eligibility contains only this customer's completed purchases", async () => {
  const owned = await buyer.agent.get("/api/customer/review-products"),
    notOwned = await other.get("/api/customer/review-products");
  assert.equal(owned.body.items[0].id, product);
  assert.deepEqual(notOwned.body.items, []);
  const otherCsrf = (await other.get("/api/auth/csrf")).body.csrf;
  assert.equal(
    (
      await other
        .post("/api/customer/reviews")
        .set("Origin", config.origin)
        .set("X-CSRF-Token", otherCsrf)
        .send({
          fullName: "Başqa istifadəçi",
          rating: 5,
          text: "Bu məhsulu almadığım halda rəy göndərmək istəyirəm.",
          productId: product,
        })
    ).status,
    403,
  );
});
test("System: negative purchased reviews stay eligible and public payload strips private verification", async () => {
  const r = await review().send({
    fullName: "Sistem Alıcı",
    rating: 1,
    text: "Məhsul barədə mənfi təcrübəmi açıq şəkildə bölüşürəm.",
    productId: product,
  });
  assert.equal(r.status, 201);
  await pool.query(
    "UPDATE entities SET data=data||'{\"status\":\"published\"}'::jsonb WHERE collection='reviews' AND data->>'customerId'=$1",
    [buyer.id],
  );
  const d = (await supertest(app).get("/api/public")).body,
    entry = d.community.reviews.find((r) => r.productId === product);
  assert.equal(entry.rating, 1);
  assert.equal(entry.productName, "Təhlükəsiz kart");
  assert.equal(entry.purchaseVerification.verified, true);
  assert.equal(entry.customerId, undefined);
  assert.equal(entry.purchaseVerification.orderId, undefined);
  const page = await supertest(app).get(d.products.find(p=>p.id===product).url),
    schema = JSON.parse(
      page.text.match(
        /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/,
      )[1],
    );
  assert.equal(
    schema["@graph"].find((n) => n["@type"] === "Product").aggregateRating
      .ratingValue,
    1,
  );
});
test("System: concurrent review submissions cannot bypass the daily limit", async () => {
  await pool.query(
    "DELETE FROM entities WHERE collection='reviews' AND data->>'customerId'=$1",
    [buyer.id],
  );
  const body = {
    fullName: "Sistem Alıcı",
    rating: 3,
    text: "Paralel sorğuların gündəlik rəy limitini yoxlayıram.",
  };
  const results = await Promise.all([review().send(body), review().send(body)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 429]);
  const entry = (
    await pool.query(
      "SELECT data FROM entities WHERE collection='reviews' AND data->>'customerId'=$1",
      [buyer.id],
    )
  ).rows[0].data;
  assert.equal(entry.purchaseVerification.verified, false);
});
test("System: customer order payload never exposes margin or cost snapshots", async () => {
  const r = await buyer.agent.get("/api/customer/orders/" + order);
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes("cost_cents"));
  assert.ok(!JSON.stringify(r.body).includes("cost_recorded"));
  assert.ok(!JSON.stringify(r.body).includes("request_hash"));
});
test("System: dashboard marks unknown commissions and net profit instead of inventing zero", async () => {
  const r = await owner.get("/api/admin/dashboard");
  assert.equal(r.status, 200);
  assert.equal(r.body.finance.costCents, 800);
  assert.equal(r.body.finance.missingPaymentFees, 1);
  assert.equal(r.body.finance.netProfitCents, null);
});
test("System: CSV exports enforce permission and neutralize spreadsheet formulas", async () => {
  assert.equal(csvCell("=HYPERLINK(1)"), '"\'=HYPERLINK(1)"');
  assert.equal(csvCell(" +cmd"), '"\' +cmd"');
  assert.equal(
    (await supertest(app).get("/api/admin/export/products")).status,
    401,
  );
  const r = await owner.get("/api/admin/export/products?q=Təhlükəsiz");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-disposition"], /attachment/);
  assert.ok(r.text.includes("Təhlükəsiz kart"));
  assert.ok(!r.text.includes("password_hash"));
});
test("System: export scopes, typed Excel columns and scoped filter parity", async () => {
  const { default: ExcelJS } = await import("exceljs");
  const selected = await owner
    .get("/api/admin/export/orders")
    .query({ format: "xlsx", scope: "selected", id: order, q: "no-such-name" })
    .buffer(true)
    .parse((response, done) => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => done(null, Buffer.concat(chunks)));
    });
  assert.equal(selected.status, 200);
  assert.match(selected.headers["content-type"], /spreadsheetml/);
  assert.match(selected.headers["content-disposition"], /orders\.xlsx/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(selected.body);
  const sheet = book.worksheets[0];
  assert.equal(sheet.views[0].ySplit, 1);
  assert.equal(sheet.autoFilter, "A1:N2");
  assert.equal(sheet.getCell("N2").value, order);
  assert.equal(sheet.getCell("N2").numFmt, "@");
  assert.equal(sheet.getCell("M2").value, 10);
  assert.match(sheet.getCell("M2").numFmt, /AZN/);
  assert.match(sheet.getCell("M3").formula, /SUBTOTAL/);
  assert.ok(sheet.getCell("C2").value instanceof Date);
  assert.ok(sheet.getCell("B2").fill.fgColor.argb);
  const filtered = await owner.get("/api/admin/export/orders?scope=filtered&status=cancelled");
  assert.equal(filtered.status, 200);
  assert.equal(filtered.text.charCodeAt(0), 0xfeff);
  assert.ok(!filtered.text.includes(order));
  assert.ok((await owner.get("/api/admin/export/orders?scope=all&status=cancelled")).text.includes(order));
  assert.equal((await owner.get("/api/admin/export/orders?scope=selected")).status, 422);
  assert.equal((await owner.get("/api/admin/export/orders?format=html")).status, 422);
  assert.equal(csvCell("\t=2+2"), '"\'\t=2+2"');
  assert.equal(csvCell("12345678901234567890"), '"\'12345678901234567890"');
});
test("System: CSV reports expose only the requested resource", async () => {
  for(const key of ["products", "categories", "subcategories", "reviews", "payments", "customers",
    "notifications", "audit", "demo-orders", "sandbox-payments", "gifts", "product-subscriptions"]) {
    const r = await owner.get("/api/admin/export/" + key).query({format:"csv"});
    assert.equal(r.status, 200, key + " " + r.text.slice(0,100));
    assert.match(r.headers["content-type"], /text\/csv/);
    assert.doesNotMatch(r.text,/password_hash|token_ciphertext|token_hash/);
  }
});
test("System: admin sorting uses a strict allowlist and operations data is admin only", async () => {
  assert.equal((await owner.get("/api/admin/products?sort=name")).status, 200);
  assert.equal(
    (
      await owner.get(
        "/api/admin/products?sort=created_at;DROP%20TABLE%20orders",
      )
    ).status,
    422,
  );
  assert.equal((await buyer.agent.get("/api/admin/operations")).status, 401);
  const r = await owner.get("/api/admin/operations");
  assert.equal(r.status, 200);
  assert.ok(r.body.database);
  assert.ok(!JSON.stringify(r.body).includes("DATABASE_URL"));
});
test("System: readiness and liveness are separate, unknown hosts are refused", async () => {
  assert.equal((await supertest(app).get("/api/health/live")).status, 200);
  assert.equal((await supertest(app).get("/api/health/ready")).status, 200);
  assert.equal(
    (await supertest(app).get("/api/public").set("Host", "evil.example"))
      .status,
    421,
  );
});
test("System: production admin access requires both MFA enrollment and proof in the current session", async () => {
  const previous = config.production;
  config.production = true;
  try {
    let r = await owner.get("/api/admin/dashboard");
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "MFA_ENROLL_REQUIRED");
    assert.equal(
      (await owner.get("/api/admin/integrations")).body.code,
      "MFA_ENROLL_REQUIRED",
    );
    assert.equal(
      (await owner.get("/admin")).headers.location,
      "/admin/mfa-enroll",
    );
    await pool.query(
      "UPDATE administrators SET mfa_secret='test-only-enrolled-marker' WHERE email='system-admin@example.test'",
    );
    r = await owner.get("/api/admin/dashboard");
    assert.equal(r.body.code, "MFA_LOGIN_REQUIRED");
    await pool.query(
      "UPDATE sessions SET mfa_verified=true WHERE admin_id=(SELECT id FROM administrators WHERE email='system-admin@example.test')",
    );
    assert.equal((await owner.get("/api/admin/dashboard")).status, 200);
  } finally {
    config.production = previous;
    await pool.query(
      "UPDATE administrators SET mfa_secret=NULL WHERE email='system-admin@example.test'",
    );
  }
});
