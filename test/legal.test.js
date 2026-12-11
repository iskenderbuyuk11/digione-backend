import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import "../env.js";
import supertest from "supertest";
import nodemailer from "nodemailer";
const testUrl = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  testUrl.pathname.endsWith("_test") &&
    ["localhost", "127.0.0.1"].includes(testUrl.hostname),
);
process.env.DATABASE_URL = testUrl.href;
process.env.NODE_ENV = "test";
process.env.SMTP_HOST = "mail.spacemail.com";
process.env.SMTP_FROM = "legal@example.invalid";
process.env.GOOGLE_CLIENT_ID = "legal-test.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "not-a-real-secret";
const { pool, transaction } = await import("../src/db.js");
assert.ok(
  new URL(pool.options.connectionString).href === testUrl.href,
  "Test pool must be isolated before any query",
);
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { config } = await import("../src/config.js");
const { passwordHash, hash } = await import("../src/security.js");
const {
  currentVersions,
  recordLegal,
  legalRequirements,
  digest,
  campaignSnapshot,
} = await import("../src/legal-core.js");
const { spinWheel } = await import("../src/lucky-wheel.js");
const { legalMail } = await import("../src/legal-notifications.js");
const app = createApp(),
  csrf = new WeakMap(),
  password = "Legal Test Password! 2026";
let admin, reader, buyer, customer, streamerId, streamer, product, category;
async function agent(kind, id) {
  const a = supertest.agent(app),
    r = await a.get("/api/auth/csrf");
  csrf.set(a, r.body.csrf);
  if (kind) {
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      kind === "streamer"
        ? "INSERT INTO streamer_sessions(token_hash,streamer_id,expires_at) VALUES($1,$2,now()+interval '1 day')"
        : `INSERT INTO sessions(token_hash,${kind === "admin" ? "admin_id" : "customer_id"},expires_at) VALUES($1,$2,now()+interval '1 day')`,
      [hash(token), id],
    );
    a.set("Cookie", `dg_${kind}=${token}`);
  }
  return a;
}
const send = (a, method, path, body) =>
  a[method]("/api/" + path)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf.get(a))
    .send(body);
async function proof(context, a = buyer) {
  const r = await a.get("/api/legal/requirements?context=" + context);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return {
    items: r.body.items
      .filter((i) => !i.accepted)
      .map((i) => ({
        versionId: i.version_id,
        hash: i.content_hash,
        accepted: true,
      })),
    page: "/test/" + context,
  };
}
const company = {
  legalName: "YALNIZ TEST operatoru",
  status: "Test hüquqi status",
  taxId: "0000000000",
  address: "YALNIZ TEST ünvanı",
  email: "legal@example.invalid",
  phone: "TEST",
  rightsEmail: "rights@example.invalid",
  retentionSchedule:
    "TEST: hesab, sifariş, ödəniş, hüquqi sübut, çat, cookie və təhlükəsizlik üzrə yoxlama meyarları. Real rekvizit deyil.",
  processingRegistry:
    "TEST: yerli izolyasiya edilmiş test bazası; xarici ötürmə və AI təlimi yoxdur.",
  legalNoticeBasis: "Yalnız test ssenarisi; real hüquqi rəy deyil.",
  reviewer: "TEST hüquqşünas fixture",
  noticeDays: 0,
  confirmed: true,
};
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await migrate();
  await seed();
  mock.method(nodemailer, "createTransport", () => ({
    sendMail: async () => ({ messageId: "test" }),
  }));
  const pass = await passwordHash(password);
  const owner = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Test publisher','publisher@example.invalid',$1,'super_admin') RETURNING id",
      [pass],
    )
  ).rows[0];
  await pool.query(
    "INSERT INTO roles(id,name,permissions) VALUES('legal_reader','Test legal reader',$1)",
    [
      JSON.stringify({
        "legal-documents": ["read"],
        "legal-company": ["read"],
      }),
    ],
  );
  const limited = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Test reader','reader@example.invalid',$1,'legal_reader') RETURNING id",
      [pass],
    )
  ).rows[0];
  customer = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Test buyer','buyer@example.invalid',$1) RETURNING *",
      [pass],
    )
  ).rows[0];
  streamerId = (
    await pool.query(
      "INSERT INTO streamers(customer_id,first_name,last_name,email,phone,platform,username,password_hash,email_verified_at) VALUES($1,'Test','Streamer','streamer@example.invalid','+994501234567','kick','legal_fixture',$2,now()) RETURNING id",
      [customer.id, pass],
    )
  ).rows[0].id;
  admin = await agent("admin", owner.id);
  reader = await agent("admin", limited.id);
  buyer = await agent("customer", customer.id);
  streamer = await agent("streamer", streamerId);
  category = crypto.randomUUID();
  product = crypto.randomUUID();
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('categories',$1,$2),('products',$3,$4)",
    [
      category,
      JSON.stringify({ name: "TEST category", active: true }),
      product,
      JSON.stringify({
        name: "TEST digital",
        categoryId: category,
        active: true,
        price: 5,
        oldPrice: 5,
        delivery: "manual",
        stock: 20,
      }),
    ],
  );
  await pool.query(
    "UPDATE entities SET data=data||'{\"manualPayments\":true,\"paymentInstructions\":\"Test bank transfer\"}'::jsonb WHERE collection='settings' AND id='main'",
  );
});
after(async () => {
  mock.restoreAll();
  await pool.end();
});
test("Legal: individual trader drafts stay private while approved seller details are public", async () => {
  const rows = (await pool.query("SELECT * FROM legal_document_versions")).rows;
  assert.equal(rows.filter((v) => v.version === "1.0").length, 43);
  const revisions = rows.filter((v) => v.version === "2026.12.11");
  assert.equal(revisions.length, 16);
  assert.ok(rows.every((v) => v.status === "draft"));
  assert.ok(revisions.every((v) => v.content_hash === digest(v.body_html) && !v.effective_at && v.sources.every((s) => s.url.startsWith("https://"))));
  const trader = (await buyer.get("/api/legal/company")).body;
  assert.equal(trader.company.legalName, "Isgandar Pashayev");
  assert.equal(trader.company.status, "Fərdi sahibkar");
  assert.match(trader.company.taxId, /^\d{10}$/);
  assert.ok(!Object.hasOwn(trader.company, "processingRegistry"));
  assert.equal(trader.enforcementEnabled, false);
  assert.deepEqual(trader.documentSlugs, []);
  const profile = (await admin.get("/api/admin/legal/company")).body.settings.data;
  assert.equal((await send(admin, "put", "admin/legal/company", { data: { ...profile, taxId: "000", publicDetailsConfirmed: true } })).status, 422);
  assert.equal((await send(admin, "put", "admin/legal/company", { data: { ...profile, publicDetailsConfirmed: false } })).status, 200);
  assert.equal((await buyer.get("/api/legal/company")).body.company, null);
  assert.equal((await send(admin, "put", "admin/legal/company", { data: profile })).status, 200);
  assert.equal((await buyer.get("/api/legal/documents")).body.items.length, 0);
  assert.equal((await buyer.get("/api/legal/documents/terms")).status, 404);
  assert.equal((await buyer.get("/api/legal/documents/terms/pdf")).status, 404);
  for (const [topic, title] of [["terms", "İstifadə şərtləri"], ["privacy", "Məxfilik siyasəti"]]) {
    const path = `/melumat/topic=${topic}`;
    const page = await buyer.get(path);
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(`<h1>${title}</h1>`));
    assert.ok(page.text.includes(`rel="canonical" href="${new URL(path, config.origin).href}"`));
    assert.ok(page.text.includes("Isgandar Pashayev"));
    for (const legacy of ["/melumat.html", "/melumat"]) {
      const redirect = await buyer.get(`${legacy}?topic=${topic}`);
      assert.equal(redirect.status, 301);
      assert.equal(redirect.headers.location, path);
    }
  }
  assert.equal((await buyer.get("/melumat?topic=contact")).status, 200);
  const version = revisions[0];
  assert.equal(
    (
      await send(
        reader,
        "post",
        "admin/legal/versions/" + version.id + "/publish",
        {},
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await send(
        admin,
        "post",
        "admin/legal/versions/" + version.id + "/review",
        {},
      )
    ).status,
    404,
  );
  assert.equal(
    (await send(admin, "post", "admin/legal/enforcement", { enabled: true }))
      .status,
    422,
  );
});
test("Legal: direct publication needs no lawyer review, preserves immutable versions and activates current requirements", async () => {
  const initial = (await pool.query("SELECT id FROM legal_document_versions WHERE status='draft' AND version='1.0' LIMIT 1")).rows[0];
  const direct = await send(admin,"post","admin/legal/versions/"+initial.id+"/publish",{});
  assert.equal(direct.status,200,JSON.stringify(direct.body));
  const saved = (await pool.query("SELECT reviewed_at,effective_at,body_html FROM legal_document_versions WHERE id=$1",[initial.id])).rows[0];
  assert.equal(saved.reviewed_at,null);
  assert.ok(saved.effective_at);
  assert.ok(!saved.body_html.includes("İlkin hüquqi layihə"));
  assert.equal(
    (await send(admin, "put", "admin/legal/company", { data: company })).status,
    200,
  );
  assert.equal(
    (await send(admin, "post", "admin/legal/enforcement", { enabled: true }))
      .status,
    409,
  );
  const startsAt = new Date(Date.now() - 86400000).toISOString(),
    endsAt = new Date(Date.now() + 86400000).toISOString();
  assert.equal(
    (
      await send(admin, "post", "admin/legal/wheel-review", {
        approved: true,
        reviewer: "TEST lawyer",
        reference: "TEST ONLY classification and procedure fixture",
        startsAt,
        endsAt,
        validity: "TEST prize delivery rules",
        mechanism:
          "TEST ONLY deterministic test mechanism; not a live campaign approval",
      })
    ).status,
    200,
  );
  await pool.query(
    "UPDATE legal_document_versions SET effective_at=now(),change_summary='TEST initial review fixture' WHERE status='draft'",
  );
  for (const v of (await pool.query(`SELECT v.id FROM legal_document_versions v WHERE v.status='draft' AND (v.version='1.0' OR NOT EXISTS (SELECT 1 FROM legal_document_versions initial WHERE initial.document_id=v.document_id AND initial.version='1.0'))`))
    .rows) {
    const published = await send(
      admin,
      "post",
      "admin/legal/versions/" + v.id + "/publish",
      {},
    );
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const after = (
      await pool.query(
        "SELECT content_hash,body_html FROM legal_document_versions WHERE id=$1",
        [v.id],
      )
    ).rows[0];
    assert.equal(digest(after.body_html), after.content_hash);
  }
  assert.equal(
    (await send(admin, "post", "admin/legal/enforcement", { enabled: true }))
      .status,
    200,
  );
  assert.equal((await buyer.get("/api/legal/documents")).body.items.length, 46);
  assert.ok((await buyer.get("/api/legal/company")).body.documentSlugs.includes("terms"));
  const pub = (await buyer.get("/api/legal/documents/terms")).body.document;
  assert.ok(!Object.hasOwn(pub, "review_reference"));
  assert.ok(!Object.hasOwn(pub, "published_by"));
});
test("Legal: missing/forged checkbox proofs reject registration and OAuth before creating account or state", async () => {
  const anonymous = await agent(),
    input = {
      name: "Legal New User",
      email: "new@example.invalid",
      password,
      terms: true,
    };
  assert.equal(
    (await send(anonymous, "post", "auth/customer/register", input)).status,
    428,
  );
  const p = await proof("registration", anonymous);
  p.items[0].hash = "0".repeat(64);
  assert.equal(
    (
      await send(anonymous, "post", "auth/customer/register", {
        ...input,
        legal: p,
      })
    ).status,
    428,
  );
  assert.equal(
    (
      await send(anonymous, "post", "auth/google/start", {
        mode: "register",
        terms: true,
      })
    ).status,
    428,
  );
  const valid = await proof("registration", anonymous);
  const oauth = await send(anonymous, "post", "auth/google/start", {
    mode: "register",
    terms: true,
    legal: valid,
  });
  assert.equal(oauth.status, 200, JSON.stringify(oauth.body));
  const state = (
    await pool.query(
      "SELECT legal_proof FROM google_login_states ORDER BY expires_at DESC LIMIT 1",
    )
  ).rows[0];
  assert.equal(state.legal_proof.items.length, 4);
  assert.equal(
    (
      await send(anonymous, "post", "auth/customer/register", {
        ...input,
        legal: valid,
      })
    ).status,
    201,
  );
  const created = (
    await pool.query(
      "SELECT id FROM customers WHERE email='new@example.invalid'",
    )
  ).rows[0];
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM legal_acceptances WHERE actor_id=$1",
          [created.id],
        )
      ).rows[0].count,
    ),
    4,
  );
});
test("Legal: restricted login retains legal/rights/logout access, acceptance lifts gate once, newer versions re-gate", async () => {
  const login = await agent();
  const r = await send(login, "post", "auth/customer/login", {
    email: customer.email,
    password,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.legalOnly, true);
  assert.equal((await login.get("/api/customer/summary")).status, 428);
  assert.equal((await login.get("/api/legal/me")).status, 200);
  assert.equal(
    (
      await send(login, "post", "legal/topups", {
        amountCents: 500,
        mode: "demo",
        requestId: crypto.randomUUID(),
        legal: await proof("topup", login),
      })
    ).status,
    428,
  );
  const privacyRequest = await send(login, "post", "legal/me/requests", {
    kind: "access",
    message: "TEST request for a copy of my data.",
  });
  assert.equal(privacyRequest.status, 201);
  assert.equal(
    (
      await send(buyer, "post", "legal/accept", {
        context: "login",
        legal: await proof("login"),
      })
    ).status,
    200,
  );
  assert.equal((await buyer.get("/api/customer/summary")).status, 200);
  assert.equal(
    (await buyer.get("/api/legal/requirements?context=login")).body.groups
      .length,
    0,
  );
  const old = (await buyer.get("/api/legal/documents/terms")).body.document;
  const next = await send(
    admin,
    "post",
    "admin/legal/documents/" +
      (await pool.query("SELECT id FROM legal_documents WHERE slug='terms'"))
        .rows[0].id +
      "/versions",
    {
      version: "2.0",
      title: old.title,
      summary: old.summary,
      body_html: old.body_html + "<p>TEST material amendment only.</p>",
      change_summary: "TEST material amendment",
      requires_reaccept: true,
      effective_at: new Date().toISOString(),
    },
  );
  assert.equal(next.status, 201);
  assert.equal(
    (
      await send(
        admin,
        "post",
        "admin/legal/versions/" + next.body.id + "/publish",
        {},
      )
    ).status,
    200,
  );
  assert.equal((await buyer.get("/api/customer/summary")).status, 428);
  assert.equal(
    (await buyer.get("/api/legal/documents/terms?version=" + old.id)).body
      .document.content_hash,
    old.content_hash,
  );
  assert.equal(
    (
      await send(buyer, "post", "legal/accept", {
        context: "login",
        legal: await proof("login"),
      })
    ).status,
    200,
  );
});
test("Legal: checkout and topup cannot bypass version checks; receipts link immutable proofs to operation", async () => {
  const body = {
    items: [{ id: product, quantity: 1 }],
    idempotencyKey: crypto.randomUUID(),
  };
  assert.equal(
    (await send(buyer, "post", "customer/orders", body)).status,
    428,
  );
  const order = await send(buyer, "post", "customer/orders", {
    ...body,
    legal: await proof("checkout"),
  });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  const records = (
    await pool.query("SELECT * FROM legal_acceptances WHERE operation_id=$1", [
      order.body.order.id,
    ])
  ).rows;
  assert.equal(records.length, 4);
  assert.ok(
    records.every(
      (r) => r.actor_id === customer.id && r.content_hash.length === 64,
    ),
  );
  assert.equal(
    (
      await send(buyer, "post", "legal/accept", {
        context: "checkout",
        legal: await proof("checkout"),
      })
    ).status,
    422,
  );
  const topup = {
    amountCents: 500,
    mode: "demo",
    requestId: crypto.randomUUID(),
  };
  assert.equal((await send(buyer, "post", "legal/topups", topup)).status, 428);
  const added = await send(buyer, "post", "legal/topups", {
    ...topup,
    legal: await proof("topup"),
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.realPayment, false);
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM legal_acceptances WHERE operation_id=$1",
          [added.body.operation.id],
        )
      ).rows[0].count,
    ),
    3,
  );
  await assert.rejects(
    pool.query("UPDATE legal_acceptances SET context='forged' WHERE id=$1", [
      records[0].id,
    ]),
    /append-only/,
  );
  await assert.rejects(
    pool.query("DELETE FROM legal_acceptances WHERE id=$1", [records[0].id]),
    /append-only/,
  );
  const version = records[0].version_id;
  await assert.rejects(
    pool.query(
      "UPDATE legal_document_versions SET body_html='forged' WHERE id=$1",
      [version],
    ),
    /immutable/,
  );
});
test("Legal: cookies support rejection, grant and withdrawal without altering historical evidence; marketing withdrawal is independent", async () => {
  const a = await agent();
  let c = await a.get("/api/legal/cookies");
  assert.equal(c.body.choices, null);
  for (const flag of [false, true, false]) {
    assert.equal(
      (
        await send(a, "post", "legal/cookies", {
          version: c.body.version,
          functional: flag,
          analytics: flag,
          marketing: flag,
        })
      ).status,
      200,
    );
    c = await a.get("/api/legal/cookies");
    assert.equal(c.body.choices.marketing, flag);
    assert.equal(c.body.choices.necessary, true);
  }
  const notice = (
    await buyer.get("/api/legal/documents/email-notification-policy")
  ).body.document;
  assert.equal(
    (
      await send(buyer, "post", "legal/me/marketing", {
        allowed: true,
        versionId: notice.id,
        hash: notice.content_hash,
      })
    ).status,
    200,
  );
  assert.equal(
    (await send(buyer, "post", "legal/me/marketing", { allowed: false }))
      .status,
    200,
  );
  assert.equal(
    (await buyer.get("/api/legal/me")).body.preferences.allowed,
    false,
  );
});
test("Legal: streamer registration, widget creation and support core respect independent document groups", async () => {
  const freshCustomer = (
    await pool.query(
      "SELECT id FROM customers WHERE email='new@example.invalid'",
    )
  ).rows[0];
  const fresh = await agent("customer", freshCustomer.id);
  await send(fresh, "post", "legal/accept", {
    context: "login",
    legal: await proof("login", fresh),
  });
  const registration = {
    firstName: "Test",
    lastName: "Streamer",
    email: "new-streamer@example.invalid",
    phone: "+994501234567",
    platform: "kick",
    username: "legal_new_streamer",
    password,
    confirmPassword: password,
    terms: true,
  };
  assert.equal(
    (await send(fresh, "post", "streamer/register", registration)).status,
    428,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM streamers WHERE customer_id=$1",
          [freshCustomer.id],
        )
      ).rows[0].count,
    ),
    0,
  );
  assert.equal(
    (
      await send(fresh, "post", "streamer/register", {
        ...registration,
        legal: await proof("streamer-registration", fresh),
      })
    ).status,
    201,
  );
  assert.equal((await streamer.get("/api/streamer/types")).status, 428);
  assert.equal(
    (
      await send(streamer, "post", "legal/accept", {
        context: "streamer-login",
        legal: await proof("streamer-login", streamer),
      })
    ).status,
    200,
  );
  assert.equal((await streamer.get("/api/streamer/types")).status, 200);
  const anonymous = await agent();
  await anonymous.get("/api/chat/session");
  assert.equal(
    (await send(anonymous, "post", "chat/conversations", {})).status,
    428,
  );
  const accepted = await send(anonymous, "post", "legal/accept", {
    context: "support",
    legal: await proof("support", anonymous),
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const chat = await send(anonymous, "post", "chat/conversations", {});
  assert.equal(chat.status, 201, JSON.stringify(chat.body));
  const { sendMessage } = await import("../src/support-core.js");
  const visitor = (
    await pool.query("SELECT visitor_id FROM chat_conversations WHERE id=$1", [
      chat.body.conversation.id,
    ])
  ).rows[0];
  assert.ok(visitor.visitor_id);
  const other = (
    await pool.query(
      "INSERT INTO chat_visitors(token_hash) VALUES($1) RETURNING id",
      [hash(crypto.randomUUID())],
    )
  ).rows[0];
  await assert.rejects(
    sendMessage({ kind: "visitor", id: other.id }, chat.body.conversation.id, {
      nonce: crypto.randomUUID(),
      text: "test",
    }),
    (e) => e.status === 428,
  );
});
test("Legal: wheel remains blocked when configuration differs from reviewed snapshot", async () => {
  const actual = await campaignSnapshot();
  await pool.query(
    "UPDATE company_legal_settings SET wheel_review=jsonb_set(wheel_review,'{configHash}','\"changed\"')",
  );
  await assert.rejects(
    spinWheel(customer, { requestId: crypto.randomUUID() }),
    (e) => e.status === 403,
  );
  assert.equal((await buyer.get("/api/wheel/catalog")).body.enabled, false);
  assert.equal(
    (await buyer.get("/api/wheel/catalog")).body.legalReviewPending,
    true,
  );
});
test("Legal: purpose-specific consent cannot reuse a privacy acknowledgement; digital performance has separate evidence", async () => {
  const purpose = {
    context: "login",
    document_slug: "privacy",
    kind: "consent",
    group_key: "test-purpose",
    label: "TEST ONLY ayrıca məqsəd üzrə razılıq verirəm.",
    reviewReference: "TEST ONLY purpose review reference",
  };
  assert.equal(
    (await send(admin, "put", "admin/legal/requirements", purpose)).status,
    200,
  );
  const required = (
    await buyer.get("/api/legal/requirements?context=login")
  ).body.items.filter((i) => !i.accepted);
  assert.equal(required.length, 1);
  assert.equal(required[0].kind, "consent");
  assert.equal(
    (
      await send(buyer, "post", "legal/accept", {
        context: "login",
        legal: { items: [] },
      })
    ).status,
    428,
  );
  assert.equal(
    (
      await send(buyer, "post", "legal/accept", {
        context: "login",
        legal: await proof("login"),
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(admin, "put", "admin/legal/requirements", {
        ...purpose,
        kind: "acknowledgement",
        group_key: "privacy",
        label: "Məxfilik məlumatı ilə tanış oldum.",
      })
    ).status,
    200,
  );
  const earlyText =
    "TEST ONLY rəqəmsal icraya ayrıca seçim; qanuni hüquqlar saxlanılır.";
  assert.equal(
    (
      await send(admin, "put", "admin/legal/company", {
        data: {
          ...company,
          earlyPerformanceRequired: true,
          earlyPerformanceText: earlyText,
          earlyPerformanceLegalBasis: "TEST ONLY conditional legal basis",
        },
      })
    ).status,
    200,
  );
  const p = await proof("checkout"),
    body = {
      items: [{ id: product, quantity: 1 }],
      idempotencyKey: crypto.randomUUID(),
      legal: p,
    };
  assert.equal(
    (await send(buyer, "post", "customer/orders", body)).status,
    428,
  );
  const r = await send(buyer, "post", "customer/orders", {
    ...body,
    legal: {
      ...p,
      earlyPerformance: true,
      earlyPerformanceHash: digest(earlyText),
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const separate = (
    await pool.query(
      "SELECT evidence FROM legal_acceptances WHERE operation_id=$1 AND kind='consent'",
      [r.body.order.id],
    )
  ).rows;
  assert.equal(separate.length, 1);
  assert.equal(separate[0].evidence.noticeHash, digest(earlyText));
  assert.equal(
    (await send(admin, "put", "admin/legal/company", { data: company })).status,
    200,
  );
});
test("Legal: future published versions are readable by explicit link but never required before effectiveness", async () => {
  const old = (await buyer.get("/api/legal/documents/privacy")).body.document;
  const doc = (
    await pool.query("SELECT id FROM legal_documents WHERE slug='privacy'")
  ).rows[0];
  const future = await send(
    admin,
    "post",
    "admin/legal/documents/" + doc.id + "/versions",
    {
      version: "2.0",
      title: old.title,
      summary: old.summary,
      body_html: old.body_html,
      change_summary: "TEST future privacy notice",
      requires_reaccept: true,
      effective_at: new Date(Date.now() + 86400000).toISOString(),
    },
  );
  assert.equal(future.status, 201);
  assert.equal(
    (
      await send(
        admin,
        "post",
        "admin/legal/versions/" + future.body.id + "/publish",
        {},
      )
    ).status,
    200,
  );
  assert.equal(
    (await buyer.get("/api/legal/documents/privacy")).body.document.id,
    old.id,
  );
  assert.equal(
    (await buyer.get("/api/legal/documents/privacy?version=" + future.body.id))
      .body.document.id,
    future.body.id,
  );
  assert.equal(
    (await buyer.get("/api/legal/requirements?context=login")).body.groups
      .length,
    0,
  );
});
test("Legal: Unicode PDFs and CSV export are real downloads, immutable archive and transactional legal templates", async () => {
  const pdf = await buyer
    .get("/api/legal/documents/terms/pdf")
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(pdf.status, 200, JSON.stringify(pdf.body));
  assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");
  assert.ok(pdf.body.length > 10000);
  await fs.mkdir(new URL("../tmp/pdfs/", import.meta.url), { recursive: true });
  await fs.writeFile(
    new URL("../tmp/pdfs/legal-terms-qa.pdf", import.meta.url),
    pdf.body,
  );
  const csv = await admin.get("/api/admin/legal/acceptances?format=csv");
  assert.equal(csv.status, 200);
  assert.match(csv.headers["content-type"], /csv/);
  assert.match(csv.text, /content_hash/);
  const mail = legalMail({
    kind: "material-update",
    slug: "privacy",
    title: "Məxfilik siyasəti",
    version: "2.0",
    version_id: crypto.randomUUID(),
    effective_at: new Date(),
    change_summary: "TEST change",
  });
  assert.match(mail.subject, /Məxfilik/);
  assert.match(mail.html, /reklam məktubu deyil/);
  assert.ok(
    Number(
      (await pool.query("SELECT count(*) FROM legal_notification_jobs")).rows[0]
        .count,
    ) > 0,
  );
});
