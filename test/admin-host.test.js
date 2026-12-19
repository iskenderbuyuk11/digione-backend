import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import supertest from "supertest";
import "../env.js";
import { newAdminHostname, validAdminHostname } from "../src/admin-hostname.js";

const database = new URL(process.env.TEST_DATABASE_URL);
assert.ok(database.pathname.endsWith("_test") && ["localhost", "127.0.0.1"].includes(database.hostname));
const privateHost = "q".repeat(48) + ".digione.az";
const privateOrigin = "https://" + privateHost;
Object.assign(process.env, {
  DATABASE_URL: database.href, NODE_ENV: "test", SETUP_TOKEN: randomUUID(),
  TRUST_PROXY: "loopback", ADMIN_HOSTNAME: privateHost,
  APP_ORIGIN: "https://digione.az", API_ORIGIN: "https://api.digione.az",
  SUPPORT_ORIGIN: "https://supportadmin.digione.az",
});
const { config } = await import("../src/config.js");
const { pool } = await import("../src/db.js");
assert.equal(new URL(pool.options.connectionString).href, database.href);
const { createApp } = await import("../src/app.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { passwordHash, hash, adminTokenHash, totp } = await import("../src/security.js");
const { encrypt } = await import("../src/security.js");
const app = supertest(createApp());
const password = "Private admin test " + randomUUID();
const email = "private-admin@workspace.test";
let csrf, csrfCookie;
const secret = "JBSWY3DPEHPK3PXP";
const host = (method, url, hostname = privateHost) =>
  app[method](url).set("Host", hostname).set("X-Forwarded-Proto", "https");
const cookie = (response, name) => response.headers["set-cookie"].find((value) => value.startsWith(name + "="));
const pair = (value) => value.split(";")[0];
const post = (url) => host("post", url).set("Origin", privateOrigin)
  .set("X-CSRF-Token", csrf).set("Cookie", pair(csrfCookie));

before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  const digest = await passwordHash(password);
  await pool.query("INSERT INTO administrators(name,email,role_id,password_hash,mfa_secret) VALUES($1,$2,'super_admin',$3,$4)", ["Private admin", email, digest, encrypt(secret)]);
});
after(() => pool.end());

test("Generated hostnames use 48 DNS characters and avoid reserved words and existing values", () => {
  const used = [];
  for (let i = 0; i < 64; i++) {
    const candidate = newAdminHostname(used);
    assert.match(candidate, /^[a-z0-9]{48}\.digione\.az$/);
    assert.ok(validAdminHostname(candidate));
    assert.ok(!used.includes(candidate));
    used.push(candidate);
  }
  assert.equal(validAdminHostname("admin" + "q".repeat(43) + ".digione.az"), false);
});

test("Legacy routes, IP requests and forwarded host headers never expose the private site", async () => {
  for (const name of ["digione.az", "api.digione.az", "admin.digione.az", "panel.digione.az", "127.0.0.1"]) {
    for (const url of ["/admin", "/admin/login", "/admin/assets/admin.js", "/ui/runtime.js", "/api/admin/meta", "/api/auth/admin/session"]) {
      const result = await host("get", url, name).set("X-Forwarded-Host", privateHost).expect(404);
      assert.ok(!result.headers.location);
      assert.ok(!result.text.includes(privateHost));
    }
  }
  await app.get("/login").set("Host", privateHost).expect(404);
  await host("get", "/support-admin", "digione.az").expect(404);
  await host("get", "/login", "supportadmin.digione.az").expect(200);
  await host("get", "/api/health", "api.digione.az").expect(200);
  for (const url of ["/api/public", "/api/storefront-data.js", "/api/catalog/robots.txt", "/api/catalog/sitemap.xml"]) {
    const result = await host("get", url, "api.digione.az").expect(200);
    assert.ok(!result.text.includes(privateHost));
    if (url.endsWith("robots.txt")) assert.doesNotMatch(result.text, /Disallow: \/admin/);
  }
});

test("Private pages, same-origin requests, host-only cookies, MFA and role checks work together", async () => {
  await host("get", "/").expect(302).expect("Location", "/login");
  const login = await host("get", "/login").expect(200);
  assert.match(login.text, /data-admin-site/);
  assert.doesNotMatch(login.text, new RegExp(privateHost));
  assert.match(login.headers["cache-control"], /no-store/);
  assert.equal(login.headers["referrer-policy"], "no-referrer");
  await host("get", "/ui/runtime.js").expect(200);
  await host("get", "/assets/js/branding.js").expect(200);
  await host("get", "/api/branding").expect(200);
  await host("get", "/api/legal/cookies").expect(200);
  await host("get", "/api/public").expect(404);
  await host("get", "/api/admin/meta").expect(401);
  await host("get", "/api/auth/admin/session").set("Origin", "https://digione.az").expect(404)
    .expect(({ headers }) => assert.ok(!headers["access-control-allow-origin"]));
  const token = await host("get", "/api/auth/csrf").expect(200);
  csrf = token.body.csrf;
  csrfCookie = cookie(token, "__Host-dg_admin_csrf");
  assert.match(csrfCookie, /Secure; SameSite=Strict/);
  assert.doesNotMatch(csrfCookie, /Domain=/i);
  await host("post", "/api/auth/admin/login").set("Origin", "https://digione.az")
    .set("X-CSRF-Token", csrf).set("Cookie", pair(csrfCookie)).send({ email, password }).expect(404);
  await host("post", "/api/auth/admin/login").set("Origin", privateOrigin)
    .set("X-CSRF-Token", csrf).send({ email, password }).expect(403);

  config.production = true;
  try {
    const challenge = (await post("/api/auth/admin/login").send({ email, password }).expect(200)).body.challenge;
    const authenticated = await post("/api/auth/admin/mfa-login").send({ challenge, code: totp(secret) }).expect(200);
    const session = cookie(authenticated, "__Host-dg_admin");
    assert.match(session, /HttpOnly; Secure; SameSite=Strict/);
    assert.match(session, /Path=\//);
    assert.doesNotMatch(session, /Domain=/i);
    const rawSession = pair(session).split("=")[1];
    await host("get", "/api/admin/meta").set("Cookie", "dg_admin=" + rawSession).expect(401);
    await host("get", "/staff").set("Cookie", pair(session)).expect(200);
    await host("get", "/api/admin/meta").set("Cookie", pair(session)).expect(200);
    await host("get", "/api/admin/meta", "api.digione.az").set("Cookie", pair(session)).expect(404);
    const signedOut = await post("/api/auth/admin/logout").set("Cookie", pair(csrfCookie) + "; " + pair(session)).expect(200);
    assert.match(cookie(signedOut, "__Host-dg_admin"), /Secure; SameSite=Strict/);
    await host("get", "/api/admin/meta").set("Cookie", pair(session)).expect(401);

    const restricted = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
    const { rows } = await pool.query("INSERT INTO administrators(name,email,role_id,password_hash,mfa_secret) SELECT 'Restricted',$1,'content_manager',password_hash,mfa_secret FROM administrators WHERE email=$2 RETURNING id", ["restricted@workspace.test", email]);
    await pool.query("INSERT INTO sessions(token_hash,admin_id,mfa_verified,expires_at) VALUES($1,$2,true,now()+interval '1 hour')", [adminTokenHash({ adminSite: true }, restricted), rows[0].id]);
    await host("get", "/api/admin/staff").set("Cookie", "__Host-dg_admin=" + restricted).expect(403);
    await pool.query("UPDATE sessions SET token_hash=$1 WHERE admin_id=$2", [hash(restricted), rows[0].id]);
    await host("get", "/api/admin/meta").set("Cookie", "__Host-dg_admin=" + restricted).expect(401);
  } finally {
    config.production = false;
  }
});
