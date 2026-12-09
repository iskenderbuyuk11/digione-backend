import {approveTestWheel} from './legal-fixtures.js';
import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../env.js";
import supertest from "supertest";
import nodemailer from "nodemailer";
const url = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  url.pathname.endsWith("_test") &&
    ["127.0.0.1", "localhost"].includes(url.hostname),
);
process.env.DATABASE_URL = url.href;
process.env.NODE_ENV = "test";
const { pool } = await import("../src/db.js");
assert.ok(new URL(pool.options.connectionString).href===new URL(process.env.TEST_DATABASE_URL).href,"Test pool must use the isolated test URL before any query");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { config } = await import("../src/config.js");
const { createApp } = await import("../src/app.js");
const { hash, passwordHash, verifyPassword } =
  await import("../src/security.js");
const { supportSettings } = await import("../src/support-settings.js");
const { getWheelSettings, wheelEligibility, validateWheel } =
  await import("../src/wheel-settings.js");
const { spinWheel, wheelState } = await import("../src/lucky-wheel.js");
const app = createApp(),
  csrf = new WeakMap(),
  password = crypto.randomBytes(24).toString("hex"),
  sent = [];
let owner, buyer, other, operatorId, productId, secondProductId;
async function agent(kind, id) {
  const a = supertest.agent(app),
    r = await a.get("/api/auth/csrf");
  csrf.set(a, r.body.csrf);
  if (kind) {
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      `INSERT INTO sessions(token_hash,${kind === "admin" ? "admin_id" : "customer_id"},expires_at) VALUES($1,$2,now()+interval '1 day')`,
      [hash(token), id],
    );
    a.set("Cookie", `dg_${kind}=${token}`);
  }
  return a;
}
function send(a, method, path, body) {
  return a[method]("/api/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf.get(a))
    .send(body);
}
async function customer() {
  return (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash,phone) VALUES('Test Müştəri',$1,$2,'+994501234567') RETURNING *",
      [crypto.randomUUID() + "@gmail.com", await passwordHash(password)],
    )
  ).rows[0];
}
async function loginOperator(a, passwordValue = password) {
  const r = await send(a, "post", "support/login", {
    email: "support.test@gmail.com",
    password: passwordValue,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true });
  const cookie = (r.headers["set-cookie"] || []).find((c) =>
    c.startsWith("dg_support="),
  );
  assert.ok(cookie?.includes("HttpOnly"));
  assert.ok(cookie?.includes("SameSite=Lax"));
  assert.ok(cookie?.includes("Max-Age=28800"));
  return r;
}
async function setSupport(patch) {
  await pool.query(
    "UPDATE entities SET data=data||$1::jsonb WHERE collection='live-support' AND id='main'",
    [JSON.stringify(patch)],
  );
}
async function purchase(
  id,
  cents,
  { status = "completed", payment = "paid", at = new Date() } = {},
) {
  return (
    await pool.query(
      "INSERT INTO orders(customer_id,status,payment_status,subtotal_cents,total_cents,idempotency_key,paid_at,completed_at,created_at) VALUES($1,$2,$3,$4,$4,$5,$6,$6,$6) RETURNING *",
      [id, status, payment, cents, crypto.randomUUID(), at],
    )
  ).rows[0];
}
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  await approveTestWheel();
  config.googleClientId = "";
  config.googleClientSecret = "";
  const admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Owner','owner@batch.test',$1,'super_admin') RETURNING id",
      [await passwordHash(password)],
    )
  ).rows[0];
  owner = await agent("admin", admin.id);
  buyer = await customer();
  other = await customer();
  [productId, secondProductId] = (
    await pool.query(
      "SELECT id FROM entities WHERE collection='products' AND deleted_at IS NULL ORDER BY id LIMIT 2",
    )
  ).rows.map((x) => x.id);
  mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (mail) => {
      sent.push(mail);
      return { messageId: "test" };
    },
  }));
});
after(async () => {
  mock.restoreAll();
  await pool.end();
});
test("Support settings enforce disabling, AI/operator independence and Baku opening hours", async () => {
  const a = await agent("customer", buyer.id);
  let r = await send(a, "post", "chat/conversations", {});
  assert.equal(r.status, 201);
  const id = r.body.conversation.id;
  await setSupport({ enabled: false });
  assert.equal((await a.get("/api/chat/settings")).body.enabled, false);
  assert.equal((await send(a, "post", "chat/conversations", {})).status, 503);
  assert.equal(
    (
      await send(a, "post", `chat/conversations/${id}/messages`, {
        text: "Hello",
        nonce: crypto.randomUUID(),
      })
    ).status,
    503,
  );
  await setSupport({ enabled: true, operatorsEnabled: false });
  assert.equal(
    (await send(a, "post", `chat/conversations/${id}/handoff`, {})).status,
    503,
  );
  await setSupport({
    operatorsEnabled: true,
    hoursEnabled: true,
    opensAt: "22:00",
    closesAt: "06:00",
  });
  assert.equal(
    (await supportSettings(pool, new Date("2026-12-03T19:00:00Z"))).withinHours,
    true,
  );
  assert.equal(
    (await supportSettings(pool, new Date("2026-12-03T08:00:00Z"))).withinHours,
    false,
  );
  await setSupport({ hoursEnabled: false });
  const row = (await owner.get("/api/admin/live-support/main")).body;
  r = await send(owner, "put", "admin/live-support/main", {
    version: row.version,
    data: { ...row.data, opensAt: "25:00" },
  });
  assert.equal(r.status, 422);
});
test("Password-only support login needs no Google credentials, isolates operators and revokes sessions", async () => {
  let r = await send(owner, "post", "admin/support-operators", {
    name: "Dəstək Operatoru",
    email: "support.test@gmail.com",
    password,
    active: true,
    avatar: "",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  operatorId = r.body.id;
  const denied = await agent("customer", buyer.id);
  assert.equal(
    (await send(denied, "post", "admin/support-operators", {})).status,
    401,
  );
  const a = await agent();
  assert.equal(
    (
      await send(a, "post", "auth/admin/login", {
        email: "support.test@gmail.com",
        password,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await send(a, "post", "support/login", {
        email: "support.test@gmail.com",
        password: "wrong-password",
      })
    ).status,
    401,
  );
  await loginOperator(a);
  assert.equal(
    (await a.get("/api/support/session")).body.operator.id,
    operatorId,
  );
  assert.equal((await a.get("/api/auth/admin/session")).body.admin, null);
  assert.equal((await a.get("/api/admin/payments")).status, 401);
  const stranger = await agent();
  const retired = await stranger
    .get("/api/support/google/callback")
    .query({ state: "a".repeat(64), code: "retired-code" });
  assert.equal(retired.status, 303);
  assert.equal(
    new URL(retired.headers.location).pathname,
    "/support-admin/login",
  );
  assert.equal(
    (await stranger.get("/api/support/session")).body.operator,
    null,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) FROM support_google_states WHERE admin_id=$1",
        [operatorId],
      )
    ).rows[0].count,
    "0",
  );
  await send(owner, "put", "admin/support-operators/" + operatorId, {
    name: "Dəstək Operatoru",
    email: "support.test@gmail.com",
    active: false,
    avatar: "",
  });
  assert.equal((await a.get("/api/support/overview")).status, 401);
  await send(owner, "put", "admin/support-operators/" + operatorId, {
    name: "Dəstək Operatoru",
    email: "support.test@gmail.com",
    active: true,
    avatar: "",
  });
  assert.equal(
    (await a.get("/api/support/overview")).status,
    401,
    "Re-enabling an account must not restore revoked sessions",
  );
  await loginOperator(a);
  await send(owner, "put", "admin/support-operators/" + operatorId, {
    name: "Dəstək Operatoru",
    email: "support.test@gmail.com",
    active: true,
    avatar: "",
    password: password + "new",
  });
  assert.equal((await a.get("/api/support/overview")).status, 401);
  assert.equal(
    (
      await send(a, "post", "support/login", {
        email: "support.test@gmail.com",
        password,
      })
    ).status,
    401,
  );
  await loginOperator(a, password + "new");
  await send(owner, "put", "admin/support-operators/" + operatorId, {
    name: "Dəstək Operatoru",
    email: "support.test@gmail.com",
    active: true,
    avatar: "",
    password,
  });
});
test("Support-only operator sees scoped real customer context and read-only order details without secrets", async () => {
  const a = await agent();
  await loginOperator(a);
  const c = await agent("customer", buyer.id),
    order = await purchase(buyer.id, 500);
  const thread = (await send(c, "post", "chat/conversations", {})).body
    .conversation.id;
  const d = await a.get(`/api/support/conversations/${thread}`);
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.customer.email, buyer.email);
  assert.equal(d.body.customer.orderCount, 1);
  assert.equal(d.body.customer.totalSpentCents, 500);
  assert.ok(Array.isArray(d.body.customer.payments));
  assert.ok(Array.isArray(d.body.customer.spins));
  assert.ok(!JSON.stringify(d.body).includes(buyer.password_hash));
  assert.equal(
    (await a.get(`/api/support/conversations/${thread}/orders/${order.id}`))
      .status,
    200,
  );
  const foreign = await purchase(other.id, 100);
  assert.equal(
    (await a.get(`/api/support/conversations/${thread}/orders/${foreign.id}`))
      .status,
    404,
  );
  assert.equal(
    (
      await send(a, "post", `support/conversations/${thread}/balance`, {
        amount: 1000,
      })
    ).status,
    404,
  );
});
test("Password reset uses private 15-minute hashed single-use tokens, generic replies and revokes sessions", async () => {
  process.env.SMTP_HOST = "mail.spacemail.com";
  process.env.SMTP_PORT = "465";
  process.env.SMTP_SECURE = "true";
  process.env.SMTP_FROM = "test@batch.test";
  const a = await agent(),
    existing = await send(a, "post", "auth/customer/forgot-password", {
      email: buyer.email,
    }),
    missing = await send(a, "post", "auth/customer/forgot-password", {
      email: "missing@batch.test",
    });
  assert.deepEqual(existing.body, missing.body);
  assert.equal(sent.length, 1);
  const token = sent[0].text.match(/token=([a-f0-9]{64})/)[1];
  assert.ok(sent[0].html.includes("Şifrəni yenilə"));
  const row = (
    await pool.query(
      "SELECT * FROM customer_password_resets WHERE customer_id=$1",
      [buyer.id],
    )
  ).rows[0];
  assert.equal(row.token_hash, hash(token));
  assert.ok(new Date(row.expires_at) - new Date(row.created_at) <= 900001);
  assert.equal(
    (
      await pool.query("SELECT count(*) FROM email_outbox WHERE body LIKE $1", [
        "%" + token + "%",
      ])
    ).rows[0].count,
    "0",
  );
  const session = await agent("customer", buyer.id),
    next = crypto.randomBytes(24).toString("hex");
  let r = await send(a, "post", "auth/customer/reset-password", {
    token,
    password: next,
    confirmPassword: next,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(
    (await session.get("/api/auth/customer/session")).body.customer,
    null,
  );
  assert.equal(
    await verifyPassword(
      next,
      (
        await pool.query("SELECT password_hash FROM customers WHERE id=$1", [
          buyer.id,
        ])
      ).rows[0].password_hash,
    ),
    true,
  );
  assert.equal(
    (
      await send(a, "post", "auth/customer/reset-password", {
        token,
        password,
        confirmPassword: password,
      })
    ).status,
    400,
  );
  const expired = crypto.randomBytes(32).toString("hex");
  await pool.query(
    "INSERT INTO customer_password_resets(token_hash,customer_id,expires_at) VALUES($1,$2,now()-interval '1 second')",
    [hash(expired), buyer.id],
  );
  assert.equal(
    (
      await send(a, "post", "auth/customer/reset-password", {
        token: expired,
        password,
        confirmPassword: password,
      })
    ).status,
    400,
  );
  for (let i = 0; i < 6; i++)
    await send(a, "post", "auth/customer/forgot-password", {
      email: buyer.email,
    });
  assert.equal(
    (
      await send(a, "post", "auth/customer/forgot-password", {
        email: buyer.email,
      })
    ).status,
    429,
  );
});
test("Favorites merge uniquely, stay private per account, reject unknown products and clear only owner data", async () => {
  const a = await agent("customer", buyer.id),
    b = await agent("customer", other.id),
    guest = await agent();
  assert.equal((await guest.get("/api/customer/favorites")).status, 401);
  let r = await send(a, "post", "customer/favorites/merge", {
    ids: [productId, productId, secondProductId, "missing"],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ids.length, 2);
  assert.equal((await b.get("/api/customer/favorites")).body.ids.length, 0);
  assert.equal(
    (await send(a, "put", "customer/favorites/missing", {})).status,
    404,
  );
  await send(b, "put", "customer/favorites/" + productId, {});
  await send(a, "delete", "customer/favorites/" + productId, {});
  assert.deepEqual((await a.get("/api/customer/favorites")).body.ids, [
    secondProductId,
  ]);
  await send(a, "delete", "customer/favorites", {});
  assert.equal((await a.get("/api/customer/favorites")).body.ids.length, 0);
  assert.deepEqual((await b.get("/api/customer/favorites")).body.ids, [
    productId,
  ]);
});
test("Wheel uses OR eligibility, excludes unpaid/refunded/pending orders and enforces configurable daily limits", async () => {
  const c = await customer(),
    settings = await getWheelSettings();
  await purchase(c.id, 5000, { status: "cancelled" });
  await purchase(c.id, 5000, { status: "refunded", payment: "refunded" });
  await purchase(c.id, 5000, { status: "pending", payment: "unpaid" });
  assert.equal((await wheelEligibility(c.id, settings)).eligible, false);
  await assert.rejects(
    spinWheel(c, { requestId: crypto.randomUUID() }),
    (e) => e.status === 403,
  );
  await purchase(c.id, 500);
  assert.equal((await wheelEligibility(c.id, settings)).eligible, true);
  const first = await spinWheel(
    c,
    { requestId: crypto.randomUUID() },
    { draw: () => 0 },
  );
  assert.equal(first.spin.prize.key, "bonus20");
  const value = validateWheel({
    ...settings,
    dailyLimit: 2,
    prizes: settings.prizes.map((p) => ({ ...p })),
  });
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('wheel','main',$1) ON CONFLICT(collection,id) DO UPDATE SET data=$1",
    [value],
  );
  await approveTestWheel();
  assert.equal((await wheelState(c.id)).canSpin, true);
  const results = await Promise.allSettled([
    spinWheel(c, { requestId: crypto.randomUUID() }, { draw: () => 99 }),
    spinWheel(c, { requestId: crypto.randomUUID() }, { draw: () => 99 }),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.throws(
    () =>
      validateWheel({
        ...value,
        prizes: value.prizes.map((p) => ({ ...p, weight: 1 })),
      }),
    (e) => e.status === 422,
  );
  const week = await customer(),
    start = (
      await pool.query(
        "SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku' AS t",
      )
    ).rows[0].t;
  await purchase(week.id, 2500, {
    at: new Date(new Date(start).getTime() + 3600000),
  });
  const progress = await wheelEligibility(week.id, settings);
  assert.equal(progress.eligible, true);
  assert.equal(progress.weeklyCents, 2500);
  const catalog = await (await agent()).get("/api/wheel/catalog");
  assert.ok(catalog.body.prizes.every((p) => !("weight" in p)));
  assert.ok(
    catalog.body.prizes
      .filter((p) => ["iphone", "watch"].includes(p.key))
      .every((p) => p.active === false),
  );
  assert.equal(
    catalog.body.rules.reduce((s, p) => s + p.probability, 0),
    100,
  );
});

test("Disabling AI suppresses in-flight replies and unavailable operators leave an honest saved queue", async () => {
  const { processAiJob } = await import("../src/support-ai.js");
  const old = Object.fromEntries(
      ["SUPPORT_AI_PROVIDER", "SUPPORT_AI_API_KEY", "SUPPORT_AI_MODEL"].map(
        (k) => [k, process.env[k]],
      ),
    ),
    oldFetch = globalThis.fetch;
  const c = await customer(),
    a = await agent("customer", c.id);
  await setSupport({ enabled: true, aiEnabled: true, operatorsEnabled: true });
  const thread = (await send(a, "post", "chat/conversations", {})).body
    .conversation.id;
  await send(a, "post", `chat/conversations/${thread}/messages`, {
    text: "Salam",
    nonce: crypto.randomUUID(),
  });
  let finish, started;
  const ready = new Promise((resolve) => (started = resolve));
  globalThis.fetch = () => {
    started();
    return new Promise(
      (resolve) =>
        (finish = () =>
          resolve(
            new Response(
              JSON.stringify({
                choices: [{ message: { content: "Must never be delivered" } }],
              }),
              { status: 200 },
            ),
          )),
    );
  };
  process.env.SUPPORT_AI_PROVIDER = "gemini";
  process.env.SUPPORT_AI_API_KEY = "test-key-only";
  process.env.SUPPORT_AI_MODEL = "gemini-3.5-flash-lite";
  try {
    const job = processAiJob();
    await ready;
    await setSupport({ aiEnabled: false, operatorsEnabled: false });
    finish();
    await job;
    assert.equal(
      (
        await pool.query(
          "SELECT count(*) FROM chat_messages WHERE conversation_id=$1 AND body='Must never be delivered'",
          [thread],
        )
      ).rows[0].count,
      "0",
    );
    const guest = await agent();
    await guest.get("/api/chat/session");
    const queued = await send(guest, "post", "chat/conversations", {});
    assert.equal(queued.status, 201, JSON.stringify(queued.body));
    const messages = await guest.get(
      "/api/chat/conversations/" + queued.body.conversation.id,
    );
    assert.equal(messages.body.conversation.status, "waiting");
    assert.ok(messages.body.messages.some((m) => m.body.includes("növbədə")));
  } finally {
    globalThis.fetch = oldFetch;
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await setSupport({ aiEnabled: true, operatorsEnabled: true });
  }
});
