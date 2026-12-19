import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../env.js";
import supertest from "supertest";
import { OAuth2Client } from "google-auth-library";
const testUrl = process.env.TEST_DATABASE_URL;
assert.ok(
  testUrl &&
    new URL(testUrl).pathname.endsWith("_test") &&
    ["127.0.0.1", "localhost"].includes(new URL(testUrl).hostname),
  "Google tests require an isolated local *_test database",
);
process.env.DATABASE_URL = testUrl;
process.env.NODE_ENV = "test";
process.env.GOOGLE_CLIENT_ID = "12345-test.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "only-a-test-client-secret";
const { config } = await import("../src/config.js");
const { pool } = await import("../src/db.js");
assert.ok(
  new URL(pool.options.connectionString).href ===
    new URL(process.env.TEST_DATABASE_URL).href,
  "Test pool must use the isolated test URL before any query",
);
const { createApp } = await import("../src/app.js");
const { passwordHash, hash, decrypt } = await import("../src/security.js");
const { googleNext, googleCallbackUrl } = await import("../src/google-auth.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const app = createApp(),
  csrf = new WeakMap(),
  codeFixtures = new Map();
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const wrongKey = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
}).privateKey;
const namespace = crypto.randomUUID().replaceAll("-", "");
const password = crypto.randomBytes(24).toString("hex");
let settings,
  bonus,
  tokenCalls = 0;
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
function jwt(payload, key = privateKey) {
  const data =
    encode({ alg: "RS256", kid: "test-certificate" }) + "." + encode(payload);
  return (
    data +
    "." +
    crypto.sign("RSA-SHA256", Buffer.from(data), key).toString("base64url")
  );
}
async function agent() {
  const a = supertest.agent(app),
    response = await a.get("/api/auth/csrf");
  csrf.set(a, response.body.csrf);
  return a;
}
function send(a, route, body) {
  return a
    .post("/api/" + route)
    .set("Origin", config.origin)
    .set("X-CSRF-Token", csrf.get(a))
    .send(body);
}
async function start(a, body = {}) {
  const response = await send(a, "auth/google/start", {
    next: "/cart",
    mode: "login",
    terms: true,
    ...body,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return new URL(response.body.url);
}
function fixture(url, overrides = {}, key = privateKey) {
  const code = crypto.randomUUID(),
    now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: "https://accounts.google.com",
    aud: config.googleClientId,
    iat: now,
    exp: now + 3600,
    sub: "google-" + crypto.randomUUID(),
    email: "google-" + crypto.randomUUID() + "@gmail.com",
    email_verified: true,
    name: "Google Test",
    nonce: url.searchParams.get("nonce"),
    ...overrides,
  };
  codeFixtures.set(code, {
    payload,
    key,
    challenge: url.searchParams.get("code_challenge"),
  });
  return { code, payload };
}
function callback(a, url, code) {
  return a
    .get("/api/auth/google/callback")
    .query({ state: url.searchParams.get("state"), code });
}
const resultCode = (response) =>
  new URL(response.headers.location).searchParams.get("google");
async function setting(collection, value) {
  await pool.query(
    "UPDATE entities SET data=$2 WHERE collection=$1 AND id='main'",
    [collection, JSON.stringify(value)],
  );
}
before(async () => {
  await migrate();
  await seed();
  settings = (
    await pool.query(
      "SELECT data FROM entities WHERE collection='settings' AND id='main'",
    )
  ).rows[0].data;
  bonus = (
    await pool.query(
      "SELECT data FROM entities WHERE collection='bonus' AND id='main'",
    )
  ).rows[0].data;
  await setting("settings", { ...settings, registrationActive: true });
  await setting("bonus", { ...bonus, active: true, registrationBonus: 123 });
  mock.method(
    OAuth2Client.prototype,
    "getFederatedSignonCertsAsync",
    async () => ({
      certs: {
        "test-certificate": publicKey.export({ type: "spki", format: "pem" }),
      },
      format: "PEM",
    }),
  );
  mock.method(OAuth2Client.prototype, "getToken", async function (options) {
    tokenCalls++;
    const f = codeFixtures.get(options.code);
    assert.ok(f, "An unexpected token exchange was attempted");
    assert.equal(options.redirect_uri, googleCallbackUrl());
    assert.equal(
      crypto
        .createHash("sha256")
        .update(options.codeVerifier)
        .digest("base64url"),
      f.challenge,
    );
    return { tokens: { id_token: jwt(f.payload, f.key) } };
  });
});
after(async () => {
  await setting("settings", settings);
  await setting("bonus", bonus);
  mock.restoreAll();
  await pool.end();
});

test("Google availability, CSRF, safe return paths and server-side PKCE are enforced", async () => {
  const a = await agent();
  const status = await a.get("/api/auth/google/status");
  assert.deepEqual(status.body, { available: true });
  assert.equal((await a.post("/api/auth/google/start").send({})).status, 403);
  for (const value of [
    "https://evil.example",
    "//evil.example/cart",
    "/admin",
    "/pages/customer.html",
    "javascript:alert(1)",
    "\\evil.example",
  ])
    assert.equal(googleNext(value), "/");
  assert.equal(googleNext("/profile?tab=orders"), "/profile?tab=orders");
  assert.equal(
    googleNext(
      "/category/pubg-mobile/id-yukleme/pubg-mobile-60-uc?variant=legacy",
    ),
    "/category/pubg-mobile/id-yukleme/pubg-mobile-60-uc?variant=legacy",
  );
  assert.equal(
    googleNext("/product/legacy-product?variant=sku"),
    "/product/legacy-product?variant=sku",
  );
  assert.equal(
    googleNext("https://evil.example/category/pubg-mobile/item"),
    "/",
  );
  assert.equal(googleNext("/category/%2f%2fevil.example"), "/");
  const url = await start(a, { next: "https://evil.example" });
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("redirect_uri"), googleCallbackUrl());
  assert.equal(url.searchParams.get("scope"), "openid email profile");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.has("client_secret"), false);
  const flow = (
    await pool.query("SELECT * FROM google_login_states WHERE state_hash=$1", [
      hash(url.searchParams.get("state")),
    ])
  ).rows[0];
  assert.equal(flow.next_path, "/");
  assert.equal(
    crypto
      .createHash("sha256")
      .update(decrypt(flow.verifier_encrypted))
      .digest("base64url"),
    url.searchParams.get("code_challenge"),
  );
  const before = tokenCalls;
  const other = await agent();
  assert.equal(
    resultCode(await callback(other, url, "not-exchanged")),
    "expired",
  );
  assert.equal(tokenCalls, before);
  const invalid = await a
    .get("/api/auth/google/callback")
    .query({ state: "a".repeat(64), code: "not-exchanged" });
  assert.equal(resultCode(invalid), "expired");
  assert.equal(tokenCalls, before);
  const cancelled = await a
    .get("/api/auth/google/callback")
    .query({ state: url.searchParams.get("state"), error: "access_denied" });
  assert.equal(resultCode(cancelled), "cancelled");
  assert.equal(tokenCalls, before);
});

test("Verified Google signup creates one customer, a normal private session and one registration bonus", async () => {
  const a = await agent(),
    url = await start(a, { next: "/balance" });
  const f = fixture(url, {
    email: namespace + "@gmail.com",
    sub: "primary-" + namespace,
    picture: "https://lh3.googleusercontent.com/test-avatar",
  });
  const response = await callback(a, url, f.code);
  assert.equal(response.status, 303);
  assert.equal(resultCode(response), "success");
  const location = new URL(response.headers.location);
  assert.equal(location.searchParams.get("next"), "/balance");
  assert.equal(location.searchParams.get("registered"), "1");
  assert.ok(
    response.headers["set-cookie"].some(
      (c) =>
        c.startsWith("dg_customer=") &&
        c.includes("HttpOnly") &&
        c.includes("SameSite=Lax"),
    ),
  );
  const session = await a.get("/api/auth/customer/session");
  assert.equal(session.body.customer.email, f.payload.email);
  assert.ok(session.body.customer.email_verified_at);
  assert.equal(session.body.customer.avatar, f.payload.picture);
  assert.equal((await a.get("/api/auth/admin/session")).body.admin, null);
  const id = session.body.customer.id;
  assert.equal(
    (await pool.query("SELECT password_hash FROM customers WHERE id=$1", [id]))
      .rows[0].password_hash,
    null,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT sum(amount) AS n FROM bonus_ledger WHERE customer_id=$1 AND source_key=$2",
          [id, "registration:" + id],
        )
      ).rows[0].n,
    ),
    123,
  );
  assert.equal(resultCode(await callback(a, url, f.code)), "expired");
  const second = await start(a),
    again = fixture(second, {
      sub: f.payload.sub,
      email: "changed-" + namespace + "@gmail.com",
    });
  assert.equal(resultCode(await callback(a, second, again.code)), "success");
  assert.equal(
    (await a.get("/api/auth/customer/session")).body.customer.id,
    id,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM bonus_ledger WHERE customer_id=$1 AND source_key=$2",
          [id, "registration:" + id],
        )
      ).rows[0].count,
    ),
    1,
  );
  await pool.query("UPDATE customers SET active=false WHERE id=$1", [id]);
  const blocked = await start(a),
    bf = fixture(blocked, { sub: f.payload.sub, email: f.payload.email });
  assert.equal(resultCode(await callback(a, blocked, bf.code)), "blocked");
  assert.equal((await a.get("/api/auth/customer/session")).body.customer, null);
});

test("Google referral survives the OAuth state and is attributed only on new verified signup", async () => {
  const inviter = (await pool.query("INSERT INTO customers(name,email,password_hash) VALUES('Google Inviter',$1,'unused') RETURNING id", ["inviter-" + namespace + "@test.invalid"])).rows[0].id;
  const code = (await pool.query("INSERT INTO reward_invite_codes(customer_id) VALUES($1) RETURNING code", [inviter])).rows[0].code;
  const a = await agent();
  const url = await start(a, { referral: code.toUpperCase(), next: "/rewards" });
  const state = (await pool.query("SELECT reward_invite FROM google_login_states WHERE state_hash=$1", [hash(url.searchParams.get("state"))])).rows[0];
  assert.equal(state.reward_invite, code);
  const f = fixture(url);
  const response = await callback(a, url, f.code);
  assert.equal(resultCode(response), "success");
  const customer = (await a.get("/api/auth/customer/session")).body.customer;
  assert.ok(customer.email_verified_at);
  const referral = (await pool.query("SELECT inviter_id,verified_at FROM reward_referrals WHERE invitee_id=$1", [customer.id])).rows[0];
  assert.equal(referral.inviter_id, inviter);
  assert.ok(referral.verified_at);
  const { processRewardQueue } = await import("../src/reward-program.js");
  await Promise.all([processRewardQueue(), processRewardQueue()]);
  const claims = () => pool.query("SELECT * FROM reward_claims WHERE customer_id=$1 AND scope=$2 AND group_key='referrals'", [inviter, customer.id]);
  assert.equal((await claims()).rowCount, 1);
  const again = await start(a, { referral: code });
  const known = fixture(again, { sub: f.payload.sub, email: f.payload.email });
  assert.equal(resultCode(await callback(a, again, known.code)), "success");
  await processRewardQueue();
  assert.equal((await claims()).rowCount, 1);
});

test("Official Google verifier rejects forged, expired, wrong-audience/issuer and nonce-mismatched tokens", async () => {
  const variants = [
    [{}, wrongKey],
    [{ aud: "wrong.apps.googleusercontent.com" }],
    [{ iss: "https://evil.example" }],
    [{ exp: Math.floor(Date.now() / 1000) - 3600 }],
    [{ nonce: "wrong-nonce" }],
    [{ email_verified: false }],
    [{ email: "invalid-email" }],
  ];
  for (const [overrides, key] of variants) {
    const a = await agent(),
      url = await start(a),
      f = fixture(url, overrides, key);
    assert.equal(resultCode(await callback(a, url, f.code)), "failed");
    assert.equal(
      (await a.get("/api/auth/customer/session")).body.customer,
      null,
    );
    assert.equal(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM customer_google_accounts WHERE google_subject=$1",
            [f.payload.sub],
          )
        ).rows[0].count,
      ),
      0,
    );
  }
});

test("Expired state, disabled registration, missing consent and missing credentials never create accounts", async () => {
  const a = await agent();
  const expired = await start(a),
    ef = fixture(expired);
  await pool.query(
    "UPDATE google_login_states SET expires_at=now()-interval '1 second' WHERE state_hash=$1",
    [hash(expired.searchParams.get("state"))],
  );
  assert.equal(resultCode(await callback(a, expired, ef.code)), "expired");
  await setting("settings", { ...settings, registrationActive: false });
  const disabled = await start(a),
    df = fixture(disabled);
  assert.equal(
    resultCode(await callback(a, disabled, df.code)),
    "registration_disabled",
  );
  await setting("settings", { ...settings, registrationActive: true });
  const missing = await start(a, { terms: false }),
    mf = fixture(missing);
  assert.equal(
    resultCode(await callback(a, missing, mf.code)),
    "terms_required",
  );
  assert.equal(
    (await send(a, "auth/google/start", { mode: "register", terms: false }))
      .status,
    422,
  );
  const secret = config.googleClientSecret;
  try {
    config.googleClientSecret = "";
    assert.deepEqual((await a.get("/api/auth/google/status")).body, {
      available: false,
    });
    assert.equal(
      (await send(a, "auth/google/start", { terms: true })).status,
      503,
    );
  } finally {
    config.googleClientSecret = secret;
  }
  for (const f of [ef, df, mf])
    assert.equal(
      Number(
        (
          await pool.query("SELECT count(*) FROM customers WHERE email=$1", [
            f.payload.email,
          ])
        ).rows[0].count,
      ),
      0,
    );
});

test("An existing email account can be linked only after its correct local password is supplied", async () => {
  const email = "existing-" + namespace + "@gmail.com";
  const customer = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Existing Google Test',$1,$2) RETURNING id",
      [email, await passwordHash(password)],
    )
  ).rows[0];
  const a = await agent(),
    url = await start(a),
    f = fixture(url, { email, sub: "linked-" + namespace });
  assert.equal(resultCode(await callback(a, url, f.code)), "link_required");
  assert.equal((await a.get("/api/auth/customer/session")).body.customer, null);
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM customer_google_accounts WHERE customer_id=$1",
          [customer.id],
        )
      ).rows[0].count,
    ),
    0,
  );
  assert.equal(
    (
      await send(a, "auth/customer/login", {
        email,
        password: "wrong-password",
      })
    ).status,
    401,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM customer_google_accounts WHERE customer_id=$1",
          [customer.id],
        )
      ).rows[0].count,
    ),
    0,
  );
  assert.equal(
    (await send(a, "auth/customer/login", { email, password })).status,
    200,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT google_subject FROM customer_google_accounts WHERE customer_id=$1",
        [customer.id],
      )
    ).rows[0].google_subject,
    f.payload.sub,
  );
  assert.equal(
    (await a.get("/api/auth/customer/session")).body.customer.id,
    customer.id,
  );
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM bonus_ledger WHERE customer_id=$1",
          [customer.id],
        )
      ).rows[0].count,
    ),
    0,
  );
  const other = await agent(),
    next = await start(other),
    nf = fixture(next, { email, sub: f.payload.sub });
  assert.equal(resultCode(await callback(other, next, nf.code)), "success");
  assert.equal(
    (await other.get("/api/auth/customer/session")).body.customer.id,
    customer.id,
  );
  assert.equal(
    Number(
      (
        await pool.query("SELECT count(*) FROM customers WHERE email=$1", [
          email,
        ])
      ).rows[0].count,
    ),
    1,
  );
});

test("Google signup enforces current legal versions at start and callback; pending login stays limited", async () => {
  const previous = (
    await pool.query(
      "SELECT enforcement_enabled FROM company_legal_settings WHERE id=true",
    )
  ).rows[0].enforcement_enabled;
  const { digest } = await import("../src/legal-core.js");
  const suffix = Date.now(),
    published = [];
  for (const slug of [
    "terms",
    "registration-agreement",
    "privacy",
    "data-processing",
  ]) {
    const doc = (
      await pool.query(
        "SELECT d.id,v.title,v.summary,v.body_html FROM legal_documents d JOIN legal_document_versions v ON v.document_id=d.id WHERE d.slug=$1 ORDER BY v.created_at DESC LIMIT 1",
        [slug],
      )
    ).rows[0];
    const body = doc.body_html + "<p>TEST ONLY OAuth acceptance fixture.</p>";
    published.push(
      (
        await pool.query(
          "INSERT INTO legal_document_versions(document_id,version,title,summary,body_html,content_hash,status,effective_at,published_at,reviewed_at,reviewer_name,review_reference) VALUES($1,$2,$3,$4,$5,$6,'published',now(),now(),now(),'TEST ONLY','TEST ONLY') RETURNING id,content_hash",
          [doc.id, "99." + suffix, doc.title, doc.summary, body, digest(body)],
        )
      ).rows[0],
    );
  }
  await pool.query(
    "UPDATE company_legal_settings SET enforcement_enabled=true WHERE id=true",
  );
  try {
    const a = await agent();
    assert.equal(
      (await send(a, "auth/google/start", { mode: "register", terms: true }))
        .status,
      428,
    );
    const legal = {
      items: published.map((v) => ({
        versionId: v.id,
        hash: v.content_hash,
        accepted: true,
      })),
      page: "/register",
    };
    const url = await start(a, { mode: "register", legal }),
      f = fixture(url);
    assert.equal(resultCode(await callback(a, url, f.code)), "success");
    const customer = (await a.get("/api/auth/customer/session")).body.customer;
    assert.equal(customer.legalOnly, false);
    assert.equal(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM legal_acceptances WHERE actor_id=$1",
            [customer.id],
          )
        ).rows[0].count,
      ),
      4,
    );
    // A valid OAuth signature cannot replace the required evidence at callback.
    const b = await agent(),
      blocked = await start(b, { mode: "register", legal }),
      bf = fixture(blocked);
    const state = blocked.searchParams.get("state");
    await pool.query(
      "UPDATE google_login_states SET legal_proof='{}' WHERE state_hash=$1",
      [hash(state)],
    );
    assert.equal(resultCode(await callback(b, blocked, bf.code)), "failed");
    assert.equal(
      (await b.get("/api/auth/customer/session")).body.customer,
      null,
    );
    assert.equal(
      Number(
        (
          await pool.query("SELECT count(*) FROM customers WHERE email=$1", [
            bf.payload.email,
          ])
        ).rows[0].count,
      ),
      0,
    );
    // Existing Google identities authenticate into a restricted account when terms change.
    const doc = (
      await pool.query("SELECT id FROM legal_documents WHERE slug='terms'")
    ).rows[0];
    const old = (
      await pool.query("SELECT * FROM legal_document_versions WHERE id=$1", [
        published[0].id,
      ])
    ).rows[0];
    await pool.query(
      "INSERT INTO legal_document_versions(document_id,version,title,summary,body_html,content_hash,status,effective_at,published_at,reviewed_at) VALUES($1,$2,$3,$4,$5,$6,'published',now(),now(),now())",
      [
        doc.id,
        "100." + suffix,
        old.title,
        old.summary,
        old.body_html + "<p>TEST newer terms</p>",
        digest(old.body_html + "<p>TEST newer terms</p>"),
      ],
    );
    const c = await agent(),
      again = await start(c),
      cf = fixture(again, { sub: f.payload.sub, email: f.payload.email });
    assert.equal(resultCode(await callback(c, again, cf.code)), "success");
    assert.equal(
      (await c.get("/api/auth/customer/session")).body.customer.legalOnly,
      true,
    );
    assert.equal((await c.get("/api/customer/summary")).status, 428);
    assert.equal((await c.get("/api/legal/me")).status, 200);
  } finally {
    await pool.query(
      "UPDATE company_legal_settings SET enforcement_enabled=$1 WHERE id=true",
      [previous],
    );
  }
});
