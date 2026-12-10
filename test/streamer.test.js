import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../env.js";
import supertest from "supertest";
import nodemailer from "nodemailer";
const testUrl = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  testUrl.pathname.endsWith("_test") &&
    ["127.0.0.1", "localhost"].includes(testUrl.hostname),
);
process.env.DATABASE_URL = testUrl.href;
process.env.NODE_ENV = "test";
process.env.SMTP_HOST = "mail.spacemail.com";
process.env.SMTP_FROM = "streamer@test.example";
const { pool } = await import("../src/db.js");
assert.ok(
  new URL(pool.options.connectionString).href ===
    new URL(process.env.TEST_DATABASE_URL).href,
  "Test pool must use the isolated test URL before any query",
);
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { config } = await import("../src/config.js");
const { hash, passwordHash, verifyPassword } =
  await import("../src/security.js");
const { events } = await import("../src/events.js");
const app = createApp(),
  csrf = new WeakMap(),
  sent = [],
  password = "Streamer Test Password 2026!";
let buyer,
  other,
  customerAgent,
  otherAgent,
  anonymous,
  streamerAgent,
  adminAgent,
  streamerId,
  widgetId,
  token,
  verifyToken,
  server;
async function agent(kind, id) {
  const a = supertest.agent(app),
    r = await a.get("/api/auth/csrf");
  csrf.set(a, r.body.csrf);
  if (kind) {
    const value = crypto.randomBytes(32).toString("hex");
    if (kind === "streamer")
      await pool.query(
        "INSERT INTO streamer_sessions(token_hash,streamer_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
        [hash(value), id],
      );
    else
      await pool.query(
        `INSERT INTO sessions(token_hash,${kind === "admin" ? "admin_id" : "customer_id"},expires_at) VALUES($1,$2,now()+interval '1 day')`,
        [hash(value), id],
      );
    a.set("Cookie", `dg_${kind}=${value}`);
  }
  return a;
}
const send = (a, method, path, body) =>
  a[method]("/api/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf.get(a))
    .send(body);
const registration = {
  firstName: "Aysel",
  lastName: "Əliyeva",
  email: "streamer@test.example",
  phone: "+994501234567",
  platform: "kick",
  username: "aysel_live",
  password,
  confirmPassword: password,
  terms: true,
};
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await migrate();
  await seed();
  mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (message) => {
      sent.push(message);
      return { messageId: "test" };
    },
  }));
  const encrypted = await passwordHash(password);
  [buyer, other] = (
    await pool.query(
      "INSERT INTO customers(name,email,phone,password_hash) VALUES('Aysel Əliyeva','buyer@streamer.test','+994501234567',$1),('Other Buyer','other@streamer.test','+994501234568',$1) RETURNING *",
      [encrypted],
    )
  ).rows;
  const admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Owner','owner@streamer.test',$1,'super_admin') RETURNING id",
      [encrypted],
    )
  ).rows[0];
  customerAgent = await agent("customer", buyer.id);
  otherAgent = await agent("customer", other.id);
  anonymous = await agent();
  adminAgent = await agent("admin", admin.id);
});
after(async () => {
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  mock.restoreAll();
  await pool.end();
});

test("Streamers: panel, transparent widget page, explicit CORS and guarded management", async () => {
  assert.equal((await anonymous.get("/streamer/login")).status, 200);
  const publicPage = await anonymous.get("/streamer/widget/" + "a".repeat(64));
  assert.equal(publicPage.status, 200);
  assert.ok(publicPage.text.includes('class="widget-page"'));
  assert.ok(!publicPage.text.includes("sidebar"));
  assert.equal((await anonymous.get("/api/streamer/dashboard")).status, 401);
  assert.equal(
    (await anonymous.get("/api/streamer/public/" + "a".repeat(64))).status,
    404,
  );
  assert.equal(
    (await send(anonymous, "post", "streamer/register", registration)).status,
    401,
  );
  assert.equal(
    (await anonymous.post("/api/streamer/login").send(registration)).status,
    403,
  );
  const old = config.streamerOrigin;
  config.streamerOrigin = "https://streamer.buykon.com";
  const contractsPage = await anonymous
    .get("/contracts")
    .set("Host", "streamer.buykon.com");
  assert.equal(contractsPage.status, 200);
  assert.ok(contractsPage.text.includes('id="app"'));
  for (const path of [
    "/login",
    "/register",
    "/resend-verification",
    "/verify-email",
    "/widgets/banner/new",
    "/widget/" + "b".repeat(64),
  ]) {
    const page = await anonymous.get(path).set("Host", "streamer.buykon.com");
    assert.equal(page.status, 200, path);
    assert.ok(
      page.text.includes(
        path.startsWith("/widget/") ? 'class="widget-page"' : 'id="app"',
      ),
    );
  }
  const preflight = await anonymous
    .options("/api/streamer/session")
    .set("Origin", config.streamerOrigin);
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers["access-control-allow-origin"],
    config.streamerOrigin,
  );
  assert.equal(
    (
      await anonymous
        .options("/api/streamer/session")
        .set("Origin", "https://evil.example")
    ).status,
    403,
  );
  config.streamerOrigin = old;
});
test("Streamers: one-time customer handoff, prefill, validated registration and hashed password", async () => {
  const launch = await customerAgent.get("/api/streamer/launch");
  assert.equal(launch.status, 302);
  assert.match(launch.headers.location, /register#handoff=/);
  const handoff = new URLSearchParams(
    new URL(launch.headers.location).hash.slice(1),
  ).get("handoff");
  const context = await send(anonymous, "post", "streamer/context", {
    handoff,
  });
  assert.equal(context.body.customer.email, buyer.email);
  assert.ok(!JSON.stringify(context.body).includes("password"));
  const r = await send(anonymous, "post", "streamer/register", {
    ...registration,
    handoff,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const s = (
    await pool.query("SELECT * FROM streamers WHERE username=$1", [
      registration.username,
    ])
  ).rows[0];
  streamerId = s.id;
  assert.equal(s.customer_id, buyer.id);
  assert.ok(await verifyPassword(password, s.password_hash));
  assert.notEqual(s.password_hash, password);
  assert.equal(s.email_verified_at, null);
  assert.equal(
    (
      await pool.query("SELECT 1 FROM streamer_handoffs WHERE token_hash=$1", [
        hash(handoff),
      ])
    ).rowCount,
    0,
  );
  assert.equal(
    (await send(anonymous, "post", "streamer/context", { handoff })).body
      .customer,
    null,
  );
  assert.equal(
    (await anonymous.get("/api/streamer/username?value=AYSEL_LIVE")).body
      .available,
    false,
  );
  assert.equal(
    (await anonymous.get("/api/streamer/username?value=free_name")).body
      .available,
    true,
  );
  assert.equal(
    (
      await send(otherAgent, "post", "streamer/register", {
        ...registration,
        email: "second@streamer.test",
      })
    ).status,
    409,
  );
  const message = sent.find((m) =>
    m.subject.includes("E-poçtunuzu təsdiqləyin"),
  );
  assert.ok(sent.some((m) => m.subject.includes("Qeydiyyatınız tamamlandı")));
  assert.ok(message.html.includes("STREAMER"));
  verifyToken = message.text.match(/token=([a-f0-9]{64})/)[1];
  const outbox = (
    await pool.query("SELECT body FROM email_outbox WHERE recipient=$1", [
      s.email,
    ])
  ).rows;
  assert.ok(!JSON.stringify(outbox).includes(verifyToken));
});
test("Streamers: verification gates login, one-time tokens, isolated HttpOnly session", async () => {
  assert.equal(
    (
      await send(anonymous, "post", "streamer/login", {
        ...registration,
        remember: true,
      })
    ).status,
    403,
  );
  const verified = await send(anonymous, "post", "streamer/verify-email", {
    token: verifyToken,
  });
  assert.equal(verified.status, 200);
  assert.equal(
    (
      await send(anonymous, "post", "streamer/verify-email", {
        token: verifyToken,
      })
    ).status,
    400,
  );
  assert.ok(sent.some((m) => m.subject.includes("Xoş gəlmisiniz")));
  const r = await send(anonymous, "post", "streamer/login", {
    email: registration.email,
    username: registration.username,
    password,
    remember: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const cookie = r.headers["set-cookie"].find((c) =>
    c.startsWith("dg_streamer="),
  );
  assert.ok(cookie.includes("HttpOnly"));
  assert.ok(cookie.includes("SameSite=Lax"));
  assert.ok(cookie.includes("Max-Age=1209600"));
  assert.ok(!r.headers["set-cookie"].some((c) => c.startsWith("dg_customer=")));
  streamerAgent = anonymous;
  assert.equal(
    (await streamerAgent.get("/api/streamer/session")).body.streamer.id,
    streamerId,
  );
  const next = await customerAgent.get("/api/streamer/launch");
  assert.match(next.headers.location, /login#handoff=/);
});
test("Streamers: all widget types, strict config, unique URLs and cross-account ownership", async () => {
  const types = (await streamerAgent.get("/api/streamer/types")).body.types;
  assert.equal(types.length, 8);
  const otherId = (
    await pool.query(
      "INSERT INTO streamers(customer_id,first_name,last_name,email,phone,platform,username,password_hash,email_verified_at) VALUES($1,'Other','Buyer','other-streamer@test.example','+994501234568','youtube','other_live',$2,now()) RETURNING id",
      [other.id, await passwordHash(password)],
    )
  ).rows[0].id;
  const foreign = await agent("streamer", otherId);
  for (const t of types) {
    const r = await send(streamerAgent, "post", "streamer/widgets", {
      type: t.id,
      name: t.name,
      config: { width: t.width, height: t.height },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.widget.token, /^[a-f0-9]{64}$/);
  }
  const widgets = (await streamerAgent.get("/api/streamer/dashboard")).body;
  assert.equal(widgets.stats.total, 8);
  assert.equal(widgets.stats.active, 8);
  const w = widgets.widgets.find((w) => w.type_id === "banner");
  widgetId = w.id;
  token = w.token;
  assert.equal(
    (
      await send(streamerAgent, "patch", "streamer/widgets/" + widgetId, {
        name: "Unsafe",
        config: { hideBrand: true },
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await send(foreign, "patch", "streamer/widgets/" + widgetId, {
        name: "Stolen",
        config: {},
      })
    ).status,
    404,
  );
  assert.equal(
    (await send(foreign, "delete", "streamer/widgets/" + widgetId)).status,
    404,
  );
  assert.equal(
    (
      await send(
        foreign,
        "post",
        "streamer/widgets/" + widgetId + "/rotate",
        {},
      )
    ).status,
    404,
  );
  const pub = await supertest(app).get("/api/streamer/public/" + token);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.site, config.origin);
  for (const key of [
    "streamer_id",
    "customer_id",
    "email",
    "username",
    "password_hash",
    "token",
    "id",
  ])
    assert.ok(!(key in pub.body));
  assert.equal(
    (
      await send(await agent(), "patch", "streamer/widgets/" + widgetId, {
        name: "No",
        config: {},
      })
    ).status,
    401,
  );
  const dup = await send(
    streamerAgent,
    "post",
    "streamer/widgets/" + widgetId + "/duplicate",
    {},
  );
  assert.equal(dup.status, 200);
  assert.notEqual(dup.body.widget.token, token);
  assert.equal(
    (
      await send(
        streamerAgent,
        "delete",
        "streamer/widgets/" + dup.body.widget.id,
      )
    ).status,
    200,
  );
});
test("Streamers: sponsor settings persist, publish and remain isolated from other widget types", async () => {
  const config = {
    width: 600,
    height: 180,
    theme: "light",
    speed: 1.25,
    opacity: 0,
    sponsor: {
      imageSize: 128,
      textSize: 72,
      imageDuration: 2,
      textDuration: 3,
      lightIntensity: 0.65,
    },
  };
  const created = await send(streamerAgent, "post", "streamer/widgets", {
    type: "sponsor",
    name: "Premium Sponsor",
    config,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const w = created.body.widget;
  assert.match(w.token, /^[a-f0-9]{64}$/);
  let pub = (await supertest(app).get("/api/streamer/public/" + w.token)).body;
  assert.equal(pub.type, "sponsor");
  assert.equal(pub.config.sound, false);
  assert.equal(pub.config.opacity, 0);
  assert.deepEqual(pub.config.sponsor, config.sponsor);
  const updated = await send(
    streamerAgent,
    "patch",
    "streamer/widgets/" + w.id,
    {
      name: w.name,
      config: {
        ...config,
        theme: "dark",
        sponsor: { ...config.sponsor, textDuration: 4 },
      },
    },
  );
  assert.equal(updated.status, 200);
  pub = (await supertest(app).get("/api/streamer/public/" + w.token)).body;
  assert.equal(pub.config.theme, "dark");
  assert.equal(pub.config.sponsor.textDuration, 4);
  assert.equal(
    (
      await send(streamerAgent, "patch", "streamer/widgets/" + w.id, {
        name: w.name,
        config: { sound: true },
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await send(streamerAgent, "post", "streamer/widgets", {
        type: "banner",
        name: "Legacy",
        config,
      })
    ).status,
    422,
  );
  assert.equal(
    (await send(streamerAgent, "delete", "streamer/widgets/" + w.id)).status,
    200,
  );
});

test("Streamers: real product prices, expired campaigns, hidden categories, no sample products", async () => {
  await pool.query(
    'INSERT INTO entities(collection,id,data) VALUES(\'categories\',\'stream-test-cat\',\'{"name":"Live","active":true}\'),(\'products\',\'stream-test-product\',\'{"name":"Live product","categoryId":"stream-test-cat","price":20,"oldPrice":20,"active":true,"image":"/assets/brands/steam.svg"}\'),(\'products\',\'stream-test-sample\',\'{"name":"Sample","categoryId":"stream-test-cat","price":1,"active":true,"isSample":true}\'),(\'discounts\',\'stream-test-discount\',\'{"active":true,"productIds":["stream-test-product"],"type":"percent","value":25}\')',
  );
  events.emit("content", {});
  const offers = (
    await pool.query(
      "SELECT token FROM streamer_widgets WHERE streamer_id=$1 AND type_id='offers'",
      [streamerId],
    )
  ).rows[0].token;
  let r = await supertest(app).get("/api/streamer/public/" + offers),
    p = r.body.products.find((p) => p.id === "stream-test-product");
  assert.equal(p.price, 1500);
  assert.equal(p.oldPrice, 2000);
  assert.equal(p.discount, 25);
  assert.ok(!r.body.products.some((p) => p.id === "stream-test-sample"));
  assert.ok(!JSON.stringify(r.body).includes("costPrice"));
  await pool.query(
    "UPDATE entities SET data=data||'{\"endsAt\":\"2000-01-01T00:00:00Z\"}' WHERE collection='discounts' AND id='stream-test-discount'",
  );
  events.emit("content", {});
  r = await supertest(app).get("/api/streamer/public/" + offers);
  assert.ok(!r.body.products.some((p) => p.id === "stream-test-product"));
  await pool.query(
    "UPDATE entities SET data=data||'{\"active\":false}' WHERE collection='categories' AND id='stream-test-cat'",
  );
  events.emit("content", {});
  assert.ok(
    !(await streamerAgent.get("/api/streamer/catalog")).body.products.some(
      (p) => p.id === "stream-test-product",
    ),
  );
});
test("Streamers: admin central content, permission boundaries, approved partnership only", async () => {
  assert.equal(
    (await streamerAgent.get("/api/admin/streamer-widgets")).status,
    401,
  );
  const studio = await adminAgent.get("/api/admin/streamer-widgets");
  assert.equal(studio.status, 200);
  assert.equal(studio.body.types.length, 8);
  assert.equal(
    studio.body.types.find((t) => t.id === "sponsor").name,
    "Digione Animated Sponsor",
  );
  assert.equal(studio.body.types.find((t) => t.id === "sponsor").width, 600);
  assert.ok(Array.isArray(studio.body.catalog));
  assert.ok(studio.body.catalog.every((p) => Number.isInteger(p.price)));
  assert.ok(!JSON.stringify(studio.body.catalog).includes("costPrice"));
  assert.ok(Array.isArray(studio.body.defaultTexts));
  assert.equal(studio.body.site, config.origin);
  assert.equal((await streamerAgent.get("/api/admin/streamers")).status, 401);
  const list = await adminAgent.get("/api/admin/streamers");
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 2);
  assert.ok(!JSON.stringify(list.body).includes("password_hash"));
  assert.equal(
    (await adminAgent.get("/api/admin/streamers/" + streamerId)).body.streamer
      .widgets.length,
    8,
  );
  const content = await send(
    adminAgent,
    "put",
    "admin/streamer-widgets/banner",
    {
      enabled: true,
      content: { texts: ["Yeni kampaniya"], defaults: { animation: "fade" } },
    },
  );
  assert.equal(content.status, 200);
  assert.deepEqual(
    (await supertest(app).get("/api/streamer/public/" + token)).body.texts,
    ["Yeni kampaniya"],
  );
  const badge = (
    await pool.query(
      "SELECT token FROM streamer_widgets WHERE streamer_id=$1 AND type_id='badge'",
      [streamerId],
    )
  ).rows[0].token;
  assert.equal(
    (await supertest(app).get("/api/streamer/public/" + badge)).body
      .partnershipApproved,
    false,
  );
  assert.equal(
    (
      await send(adminAgent, "patch", "admin/streamers/" + streamerId, {
        active: true,
        partnershipApproved: true,
      })
    ).status,
    200,
  );
  assert.equal(
    (await supertest(app).get("/api/streamer/public/" + badge)).body
      .partnershipApproved,
    true,
  );
  await send(adminAgent, "put", "admin/streamer-widgets/banner", {
    enabled: false,
    content: {},
  });
  assert.equal(
    (await supertest(app).get("/api/streamer/public/" + token)).status,
    404,
  );
  await send(adminAgent, "put", "admin/streamer-widgets/banner", {
    enabled: true,
    content: {},
  });
});
test("Streamers: SSE pushes edits and revokes an already-open old token without reload", async () => {
  server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const controller = new AbortController(),
    response = await fetch(
      "http://127.0.0.1:" +
        server.address().port +
        "/api/streamer/public/" +
        token +
        "/events",
      { signal: controller.signal },
    );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-accel-buffering"), "no");
  const reader = response.body.getReader();
  let buffer = "";
  async function next() {
    const timeout = AbortSignal.timeout(5000);
    while (!timeout.aborted) {
      const split = buffer.indexOf("\n\n");
      if (split >= 0) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        if (frame.startsWith("data: ")) return JSON.parse(frame.slice(6));
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) throw new Error("SSE closed");
      buffer += new TextDecoder().decode(chunk.value);
    }
    throw new Error("SSE timeout");
  }
  try {
    assert.equal((await next()).type, "banner");
    await send(streamerAgent, "patch", "streamer/widgets/" + widgetId, {
      name: "Live edit",
      config: { fontSize: 32 },
    });
    assert.equal((await next()).config.fontSize, 32);
    const rotate = await send(
      streamerAgent,
      "post",
      "streamer/widgets/" + widgetId + "/rotate",
      {},
    );
    assert.equal((await next()).active, false);
    assert.equal(
      (await supertest(app).get("/api/streamer/public/" + token)).status,
      404,
    );
    token = rotate.body.widget.token;
    assert.equal(
      (await supertest(app).get("/api/streamer/public/" + token)).status,
      200,
    );
  } finally {
    controller.abort();
    await reader.cancel().catch(() => {});
  }
});
test("Streamers: QR, deactivate/reactivate, delete and blocked account revoke public access", async () => {
  const qr = await supertest(app).get("/api/streamer/qr");
  assert.equal(qr.status, 200);
  assert.match(qr.headers["content-type"], /svg/);
  assert.match(qr.text || qr.body.toString("utf8"), /<svg/);
  await send(
    streamerAgent,
    "post",
    "streamer/widgets/" + widgetId + "/toggle",
    {},
  );
  assert.equal(
    (await supertest(app).get("/api/streamer/public/" + token)).status,
    404,
  );
  await send(
    streamerAgent,
    "post",
    "streamer/widgets/" + widgetId + "/toggle",
    {},
  );
  assert.equal(
    (await supertest(app).get("/api/streamer/public/" + token)).status,
    200,
  );
  await send(adminAgent, "patch", "admin/streamers/" + streamerId, {
    active: false,
    partnershipApproved: false,
  });
  assert.equal(
    (await supertest(app).get("/api/streamer/public/" + token)).status,
    404,
  );
  assert.equal(
    (await streamerAgent.get("/api/streamer/dashboard")).status,
    401,
  );
  await send(adminAgent, "patch", "admin/streamers/" + streamerId, {
    active: true,
    partnershipApproved: false,
  });
  streamerAgent = await agent("streamer", streamerId);
  await send(streamerAgent, "delete", "streamer/widgets/" + widgetId);
  assert.equal(
    (await supertest(app).get("/api/streamer/public/" + token)).status,
    404,
  );
});
test("Streamers: password reset revokes sessions, consumes tokens and notifies email", async () => {
  const r = await send(await agent(), "post", "streamer/forgot-password", {
    email: registration.email,
  });
  assert.equal(r.status, 200);
  const reset = sent.findLast((m) => m.subject.includes("Şifrənizi yeniləyin")),
    resetToken = reset.text.match(/token=([a-f0-9]{64})/)[1],
    nextPassword = "Another Streamer Password 2026!";
  const a = await agent();
  assert.equal(
    (
      await send(a, "post", "streamer/reset-password", {
        token: resetToken,
        password: nextPassword,
        confirmPassword: nextPassword,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(a, "post", "streamer/reset-password", {
        token: resetToken,
        password: nextPassword,
        confirmPassword: nextPassword,
      })
    ).status,
    400,
  );
  assert.equal(
    (await streamerAgent.get("/api/streamer/dashboard")).status,
    401,
  );
  assert.equal(
    (
      await pool.query("SELECT 1 FROM streamer_sessions WHERE streamer_id=$1", [
        streamerId,
      ])
    ).rowCount,
    0,
  );
  assert.ok(sent.some((m) => m.subject.includes("Şifrəniz dəyişdirildi")));
  assert.equal(
    (
      await send(a, "post", "streamer/login", {
        email: registration.email,
        username: registration.username,
        password: nextPassword,
      })
    ).status,
    200,
  );
});
