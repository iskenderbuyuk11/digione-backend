import "../env.js";
import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import supertest from "supertest";
import nodemailer from "nodemailer";
import sharp from "sharp";
const url = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  ["localhost", "127.0.0.1"].includes(url.hostname) &&
    url.pathname.endsWith("_test"),
);
Object.assign(process.env, {
  DATABASE_URL: url.href,
  NODE_ENV: "test",
  SMTP_HOST: "smtp.invalid",
  SMTP_FROM: "mail@example.test",
  SMTP_USER: "",
  SMTP_PASS: "",
});
const { pool, transaction } = await import("../src/db.js");
assert.equal(pool.options.connectionString, url.href);
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { config } = await import("../src/config.js");
const { hash } = await import("../src/security.js");
const { createApp } = await import("../src/app.js");
const { processMail, runMailQueue } = await import("../src/mail-worker.js");
const app = createApp();
const mimeTransport = nodemailer.createTransport({
  streamTransport: true,
  buffer: true,
});
const admin = supertest.agent(app),
  mail = [],
  request = supertest(app);
const content = {
  subject: "Salam {{customer_name}}",
  html: "<p>Xəbər</p><script>bad()</script>",
};
let csrf,
  customer,
  other,
  aid,
  order,
  broken = false;
const post = (path, body, method = "post") => {
  const r = admin[method]("/api/admin/mail/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf);
  return body ? r.send(body) : r;
};
const one = async (sql, params) => (await pool.query(sql, params)).rows[0];
before(async () => {
  mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (m) => {
      if (broken)
        throw Object.assign(new Error("sensitive"), { code: "EAUTH" });
      mail.push(m);
    },
  }));
  await pool.query("DROP SCHEMA public CASCADE;CREATE SCHEMA public");
  await migrate();
  await seed();
  aid = (
    await one(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Owner','admin@example.test','na','super_admin') RETURNING id",
    )
  ).id;
  const key = hash(randomUUID());
  await pool.query(
    "INSERT INTO sessions(token_hash,admin_id,expires_at) VALUES($1,$2,now()+interval '10 minutes')",
    [hash(key), aid],
  );
  admin.set("Cookie", "dg_admin=" + key);
  csrf = (await admin.get("/api/auth/csrf")).body.csrf;
  const { rows } = await pool.query(
    "INSERT INTO customers(name,email,active,email_verified_at) VALUES('Anar','anar@example.test',true,now()),('Nərmin','n@example.test',false,NULL) RETURNING id",
  );
  customer = rows[0].id;
  other = rows[1].id;
  await pool.query(
    "INSERT INTO legal_marketing_preferences(customer_id,allowed) VALUES($1,true)",
    [customer],
  );
});
after(async () => {
  mock.restoreAll();
  await pool.end();
});

test("Authentication, templates, settings, safe preview and private assets", async () => {
  await request.get("/api/admin/mail").expect(401);
  const meta = (await admin.get("/api/admin/mail").expect(200)).body;
  assert.equal(meta.templates.length, 9);
  assert.ok(!JSON.stringify(meta).includes("smtp.invalid"));
  await post("settings", { ...meta.settings, per_minute: 60 }, "put").expect(
    200,
  );
  await post("templates", { name: "QA", content, enabled: true }).expect(200);
  for (const t of meta.templates) {
    const { body } = await post("preview", {
      content: t.content,
      example: t.id,
    }).expect(200);
    assert.match(body.html, /data:image\/gif/);
    if (t.id === "paid") assert.match(body.html, /PUBG Mobile/);
  }
  await post("assets")
    .attach("file", Buffer.from("bad"), "bad.exe")
    .expect(422);
  const f = (
    await post("assets")
      .attach("file", Buffer.from("ok"), "note.txt")
      .expect(200)
  ).body;
  const image = (
    await post("assets")
      .attach(
        "file",
        await sharp({
          create: { width: 10, height: 10, channels: 3, background: "red" },
        })
          .png()
          .toBuffer(),
        "a.png",
      )
      .expect(200)
  ).body;
  const testContent = { ...content, file: f.id, image: image.id };
  const draft = (
    await post("drafts", {
      content: testContent,
      category: "service",
      audience: { mode: "all" },
    }).expect(200)
  ).body;
  assert.ok(draft.id);
  await post("test", {
    requestId: randomUUID(),
    email: "qa@example.test",
    content: testContent,
    example: "paid",
  }).expect(200);
  await runMailQueue();
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /TEST/);
  assert.ok(!mail[0].html.includes("bad()"));
  assert.equal(mail[0].attachments.length, 6);
  assert.match(mail[0].html, /cid:product-0/);
  assert.equal(
    (await sharp(mail[0].attachments[1].content).metadata()).pages,
    7,
  );
  assert.equal(
    mail[0].attachments.at(-1).content.subarray(0, 4).toString(),
    "%PDF",
  );
  const raw = (await mimeTransport.sendMail(mail[0])).message.toString();
  assert.match(raw, /Content-Type: application\/pdf/i);
  assert.match(raw, /Content-ID: <product-0@digione.az>/i);
  assert.match(raw, /Content-Type: image\/gif/i);
  assert.match(raw, /multipart\/alternative/);
});
test("Order lifecycle, ledger events, deduplication, authenticated PDF and rollback", async () => {
  const insert =
    "INSERT INTO orders(customer_id,subtotal_cents,total_cents,idempotency_key) VALUES($1,1200,1200,$2) RETURNING id";
  await assert.rejects(
    transaction(async (db) => {
      await db.query(insert, [customer, randomUUID()]);
      throw Error("abort");
    }),
  );
  order = (await one(insert, [customer, randomUUID()])).id;
  await pool.query(
    "INSERT INTO order_items(order_id,product_id,name,category_id,unit_cents,quantity) VALUES($1,'sku','PUBG Mobile','games',600,2)",
    [order],
  );
  await pool.query(
    "INSERT INTO customer_wallet_ledger(customer_id,amount_cents,reason,source_key) VALUES($1,100,'QA','a'),($1,-50,'QA','b')",
    [customer],
  );
  await pool.query(
    "UPDATE orders SET status='payment_confirmed',payment_status='paid',paid_at=now() WHERE id=$1",
    [order],
  );
  for (const status of ["preparing", "preparing", "completed"])
    await pool.query("UPDATE orders SET status=$2 WHERE id=$1", [
      order,
      status,
    ]);
  await pool.query(
    "INSERT INTO bonus_ledger(customer_id,order_id,amount,reason,source_key) VALUES($1,$2,42,'QA','earned:'||$2::uuid::text)",
    [customer, order],
  );
  const path = "/api/customer/orders/" + order + "/receipt.pdf";
  await request.get(path).expect(401);
  await pool.query("UPDATE customers SET active=true WHERE id=$1", [other]);
  for (const id of [customer, other]) {
    const k = hash(randomUUID());
    await pool.query(
      "INSERT INTO sessions(token_hash,customer_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
      [hash(k), id],
    );
    const r = await request
      .get(path)
      .set("Cookie", "dg_customer=" + k)
      .expect(id === customer ? 200 : 404);
    if (id === customer)
      assert.equal(r.headers["content-type"], "application/pdf");
  }
  await pool.query(
    "UPDATE orders SET status='refunded',payment_status='refunded' WHERE id=$1",
    [order],
  );
  const cancel = (await one(insert, [customer, randomUUID()])).id;
  await pool.query("UPDATE orders SET status='cancelled' WHERE id=$1", [
    cancel,
  ]);
  await pool.query("UPDATE customers SET active=false WHERE id=$1", [other]);
  const jobs = (
    await pool.query("SELECT kind FROM email_outbox WHERE campaign_id IS NULL")
  ).rows.map((r) => r.kind);
  assert.deepEqual(
    jobs.sort(),
    "accepted accepted credit debit paid preparing completed bonus cancelled refunded"
      .split(" ")
      .sort(),
  );
  await Promise.all([processMail(), processMail(), processMail()]);
  await runMailQueue();
  assert.equal(mail.length, 11);
  assert.ok(
    mail.some(
      (m) => m.html.includes("42 xal") && m.html.includes("ELEKTRON QƏBZ"),
    ),
  );
  assert.equal(new Set(mail.map((m) => m.messageId)).size, 11);
});
test("Audience, consent, signed confirmation, scheduling, unsubscribe and campaign results", async () => {
  const v = {
    content,
    category: "service",
    requestId: randomUUID(),
    audience: { mode: "all" },
  };
  for (const [mode, extra, n] of [
    ["email", { email: "x@example.test" }, 1],
    ["ids", { ids: [customer, other] }, 2],
    ["all", {}, 2],
    ["active", {}, 1],
    ["inactive", {}, 1],
    ["verified", {}, 1],
    ["product", { product: "sku" }, 0],
    ["loyalty", { tier: "standard" }, 2],
  ]) {
    assert.equal(
      (await post("count", { ...v, audience: { mode, ...extra } }).expect(200))
        .body.count,
      n,
    );
  }
  v.category = "campaign";
  v.due = new Date(Date.now() + 60000).toISOString();
  const count = (await post("count", v).expect(200)).body;
  assert.equal(count.count, 1);
  await post("send", { ...v, ...count }).expect(409);
  await post("send", {
    ...v,
    ...count,
    confirmed: true,
    content: { ...content, subject: "changed" },
  }).expect(409);
  const send = { ...v, ...count, confirmed: true };
  await post("send", send).expect(200);
  await post("send", send).expect(409);
  assert.equal(await processMail(), false);
  await pool.query(
    "UPDATE email_outbox SET due_at=now() WHERE status='queued'",
  );
  await runMailQueue();
  const sent = mail.at(-1);
  assert.equal(sent.subject, "Salam Anar");
  const path = new URL(sent.headers["List-Unsubscribe"].slice(1, -1)).pathname;
  await request.get(path).expect(200);
  await request.post(path + "a").expect(404);
  await request.post(path).expect(200);
  assert.equal((await post("count", v)).body.count, 0);
  for (const unit of ["day", "week", "month"]) {
    const stats = (
      await admin.get("/api/admin/mail/stats?unit=" + unit).expect(200)
    ).body;
    assert.equal(stats.campaigns[0].sent, 1);
    assert.equal(stats.opened, null);
  }
});
test("Sandbox, demo, non-point prize and disabled or broken mail trigger", async () => {
  const initial = mail.length;
  await pool.query(
    `INSERT INTO sandbox_payments(customer_id,idempotency_key,request_hash,items,subtotal_cents,total_cents)
    VALUES($1,'qa','qa','[{"name":"UC","productId":"uc","quantity":1,"unitCents":100}]',100,100)`,
    [customer],
  );
  await pool.query(
    `INSERT INTO demo_orders(customer_id,owner_hash,idempotency_key,product_id,product_name,quantity,unit_cents,total_cents,terms_version)
    VALUES($1,'qa',gen_random_uuid(),'uc','UC',1,100,100,'1')`,
    [customer],
  );
  await pool.query(
    `INSERT INTO lucky_spins(customer_id,request_id,spin_day,prize_key,prize) VALUES($1,gen_random_uuid(),current_date,'uc','{"kind":"uc","name":"100 UC"}')`,
    [customer],
  );
  await runMailQueue();
  assert.equal(mail.length, initial + 3);
  assert.equal(
    mail.slice(initial).filter((m) => m.subject.startsWith("[TEST]")).length,
    2,
  );
  assert.match(mail.at(-1).html, /100 UC/);
  assert.ok(
    mail[initial].attachments.some((a) => a.filename.startsWith("TEST-TST-")),
  );
  await transaction(async (db) => {
    await db.query("UPDATE mail_settings SET automatic=false");
    await db.query(
      "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,1,'qa','muted')",
      [customer],
    );
    await db.query("UPDATE mail_settings SET automatic=true");
    await db.query(
      "ALTER TABLE mail_templates RENAME TO mail_templates_offline",
    );
    await db.query(
      "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,1,'qa','offline')",
      [customer],
    );
    await db.query(
      "ALTER TABLE mail_templates_offline RENAME TO mail_templates",
    );
  });
  assert.equal(await processMail(), false);
  assert.equal(
    (
      await one(
        "SELECT count(*)::int n FROM bonus_ledger WHERE source_key IN ('muted','offline')",
      )
    ).n,
    2,
  );
});
test("Public ID search, confirmed bulk service and last-minute consent change", async () => {
  const { public_id } = await one(
    "SELECT public_id FROM customers WHERE id=$1",
    [customer],
  );
  const found = await admin
    .get("/api/admin/mail/options?q=" + public_id)
    .expect(200);
  assert.equal(found.body.items[0].id, customer);
  const initial = mail.length;
  const v = {
    content: { ...content, subject: "Hesab {{customer_id}}" },
    category: "service",
    audience: { mode: "ids", ids: [other, customer, customer] },
    requestId: randomUUID(),
  };
  const count = (await post("count", v).expect(200)).body;
  assert.equal(count.count, 2);
  await post("send", { ...v, ...count, confirmed: true }).expect(200);
  await runMailQueue();
  assert.equal(mail.length, initial + 2);
  assert.ok(
    mail.slice(initial).some((m) => m.subject === "Hesab " + public_id),
  );
  await pool.query(
    "INSERT INTO legal_marketing_preferences(customer_id,allowed) VALUES($1,true)",
    [customer],
  );
  v.category = "campaign";
  v.requestId = randomUUID();
  const approved = (await post("count", v).expect(200)).body;
  assert.equal(approved.count, 1);
  await post("send", { ...v, ...approved, confirmed: true }).expect(200);
  await pool.query(
    "INSERT INTO legal_marketing_preferences(customer_id,allowed) VALUES($1,false)",
    [customer],
  );
  await runMailQueue();
  assert.equal(mail.length, initial + 2);
});
test("Manual order context is limited to the matching customer", async () => {
  const { number } = await one("SELECT number FROM orders WHERE id=$1", [
    order,
  ]);
  const v = {
    content: {
      subject: "Sifariş {{order_id}}",
      html: '<p>{{product_name}} · {{payment_amount}}</p><a href="{{order_url}}">Bax</a>',
    },
    category: "service",
    audience: { mode: "ids", ids: [other] },
    orderNumber: "DGN-" + number,
    requestId: randomUUID(),
  };
  await post("count", v).expect(422);
  v.audience.ids = [customer];
  const count = (await post("count", v).expect(200)).body;
  await post("send", { ...v, ...count, confirmed: true }).expect(200);
  await runMailQueue();
  assert.ok(mail.at(-1).html.includes("PUBG Mobile · 12,00 AZN"));
  assert.ok(mail.at(-1).subject.includes("DGN-" + number));
  assert.ok(mail.at(-1).html.includes("/checkout?order=" + order));
});
test("Retry, limits, audit and permissions", async () => {
  broken = true;
  await post("test", {
    email: "qa@example.test",
    content,
    requestId: randomUUID(),
  }).expect(200);
  for (let i = 0; i < 5; i++) {
    await pool.query(
      "UPDATE email_outbox SET due_at=now() WHERE status='queued'",
    );
    assert.equal(await processMail(), true);
    assert.equal(await processMail(), false);
  }
  const failed = (await admin.get("/api/admin/mail/history").expect(200)).body
    .items[0];
  assert.equal(failed.status, "failed");
  assert.ok(!failed.last_error.includes("sensitive"));
  broken = false;
  const retry = { requestId: randomUUID() };
  await post("retry/" + failed.id, retry).expect(200);
  await post("retry/" + failed.id, retry).expect(409);
  await pool.query("UPDATE mail_settings SET per_day=1");
  assert.equal(await processMail(), false);
  await pool.query("UPDATE mail_settings SET per_day=1000");
  assert.equal(await processMail(), true);
  assert.ok(
    (
      await one(
        "SELECT count(*) n FROM audit_logs WHERE resource='mail' AND actor_id=$1",
        [aid],
      )
    ).n > 5,
  );
  await pool.query(
    "INSERT INTO roles(id,name,permissions) VALUES('mail_viewer','QA','{\"mail\":[\"read\"]}')",
  );
  await pool.query(
    "UPDATE administrators SET role_id='mail_viewer' WHERE id=$1",
    [aid],
  );
  await admin.get("/api/admin/mail").expect(200);
  await post("test", {}).expect(403);
  await post("settings", {}, "put").expect(403);
});
