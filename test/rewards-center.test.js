import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import "../env.js";
import supertest from "supertest";
const target = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  ["localhost", "127.0.0.1"].includes(target.hostname) &&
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
  { processRewardQueue } = await import("../src/reward-program.js"),
  { getWheelSettings } = await import("../src/wheel-settings.js");
const app = createApp();
let customer, other, admin, buyer, owner;
const csrf = new WeakMap();
async function agent(kind, id) {
  const a = supertest.agent(app);
  if (kind) {
    const token = crypto.randomBytes(32).toString("hex");
    await pool.query(
      `INSERT INTO sessions(token_hash,${kind === "admin" ? "admin_id" : "customer_id"},expires_at) VALUES($1,$2,now()+interval '1 day')`,
      [hash(token), id],
    );
    a.set("Cookie", `dg_${kind}=${token}`);
  }
  csrf.set(a, (await a.get("/api/auth/csrf")).body.csrf);
  return a;
}
const send = (a, path, body) =>
  a
    .post("/api/" + path)
    .set("X-CSRF-Token", csrf.get(a))
    .send(body);
const put = (body) =>
  owner.put("/api/admin/wheel").set("X-CSRF-Token", csrf.get(owner)).send(body);
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  config.rewardsParticipation = false;
  customer = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('=HYPERLINK(test)','reward@test.invalid','unused') RETURNING id",
    )
  ).rows[0].id;
  other = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Other','other-reward@test.invalid','unused') RETURNING id",
    )
  ).rows[0].id;
  admin = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Rewards Admin','rewards-admin@test.invalid','unused','super_admin') RETURNING id",
    )
  ).rows[0].id;
  buyer = await agent("customer", customer);
  owner = await agent("admin", admin);
});
after(async () => pool.end());
test("Rewards: three programs open, wheel remains in preparation and guests have no balance", async () => {
  for (const url of ["/rewards", "/rewards/wheel"]) {
    const r = await supertest(app).get(url);
    assert.equal(r.status, 200);
    assert.match(r.text, /data-rewards-root/);
    assert.doesNotMatch(r.text, /class="dg-luck"|src="[^\"]*lucky-wheel\.js/);
  }
  const r = (await supertest(app).get("/api/rewards")).body;
  assert.equal(r.systems.length, 4);
  assert.ok(r.systems.slice(0, 3).every((s) => s.enabled && s.status === "active"));
  assert.deepEqual(r.systems.slice(3).map((s) => [s.id, s.enabled, s.status]),
    [["wheel", false, "coming_soon"]]);
  assert.equal(r.bonusBalancePoints, null);
  assert.equal(r.rewardCount, null);
  assert.equal((await supertest(app).get("/api/rewards/history")).status, 401);
});
test("Rewards: direct spin and claim remain blocked even if the admin config requests active participation", async () => {
  const s = await getWheelSettings();
  assert.equal(s.enabled, false);
  assert.equal(s.status, "coming_soon");
  const r = await put({ ...s, enabled: true, status: "active" });
  assert.equal(r.status, 200);
  assert.equal((await buyer.get("/api/wheel/catalog")).body.enabled, false);
  assert.equal(
    (await send(buyer, "wheel/spin", { requestId: crypto.randomUUID() }))
      .status,
    403,
  );
  assert.equal(
    (
      await send(buyer, "wheel/spins/" + crypto.randomUUID() + "/claim", {
        playerId: "123456789",
      })
    ).status,
    403,
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM lucky_spins")).rows[0].n,
    0,
  );
  assert.equal((await buyer.get("/api/rewards")).body.wheel.remainingSpins, 0);
});
test("Rewards: admin can add, edit, reorder and delete prizes without losing the saved campaign", async () => {
  let s = await getWheelSettings();
  const p = {
    key: "new-prize",
    name: "Yeni mükafat",
    short: "Yeni",
    kind: "empty",
    weight: 0,
    active: false,
    color: "#181818",
    art: "orbit",
    quantity: 10,
  };
  let r = await put({
    ...s,
    title: "Yeni kampaniya",
    prizes: [...s.prizes, p],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await getWheelSettings()).prizes.at(-1).quantity, 10);
  s = await getWheelSettings();
  const prizes = s.prizes.map((p) => ({ ...p }));
  prizes.at(-1).name = "Dəyişdirilmiş mükafat";
  prizes.unshift(prizes.pop());
  r = await put({ ...s, prizes });
  assert.equal(r.status, 200);
  assert.equal(
    (await getWheelSettings()).prizes[0].name,
    "Dəyişdirilmiş mükafat",
  );
  s = await getWheelSettings();
  r = await put({
    ...s,
    prizes: s.prizes.filter((p) => p.key !== "new-prize"),
  });
  assert.equal(r.status, 200);
  assert.equal((await getWheelSettings()).title, "Yeni kampaniya");
  assert.ok(
    !(await getWheelSettings()).prizes.some((p) => p.key === "new-prize"),
  );
  const catalog = (await buyer.get("/api/wheel/catalog")).body;
  assert.ok(catalog.prizes.every((p) => p.active));
  assert.ok(!catalog.prizes.some((p) => ["iphone", "watch"].includes(p.key)));
});
test("Rewards: invalid probabilities, negative stock, bad dates and stale edits cannot replace the campaign", async () => {
  const s = await getWheelSettings();
  for (const patch of [
    { prizes: s.prizes.map((p) => ({ ...p, weight: 1 })) },
    {
      prizes: s.prizes.map((p, i) => ({ ...p, quantity: i === 0 ? -1 : null })),
    },
    { startsAt: "2026-12-10T00:00:00Z", endsAt: "2026-12-09T00:00:00Z" },
  ]) {
    assert.equal((await put({ ...s, ...patch })).status, 422);
  }
  assert.equal((await getWheelSettings()).campaignVersion, s.campaignVersion);
  assert.equal((await put({ ...s, title: "Yeni versiya" })).status, 200);
  assert.equal((await put({ ...s, title: "Köhnə versiya" })).status, 409);
});
test("Rewards: admin simulation validates unsaved odds and never writes a spin, coupon or financial ledger", async () => {
  const snapshot = async () =>
    (
      await pool.query(
        "SELECT (SELECT count(*) FROM lucky_spins)::int AS spins,(SELECT count(*) FROM bonus_ledger)::int AS bonus,(SELECT count(*) FROM entities WHERE collection='coupons')::int AS coupons",
      )
    ).rows[0];
  const before = await snapshot(),
    s = await getWheelSettings();
  for (let i = 0; i < 8; i++) {
    const r = await send(owner, "admin/wheel/test-spin", { settings: s });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.simulated, true);
    assert.ok(r.body.prize.active);
  }
  assert.deepEqual(await snapshot(), before);
  assert.equal(
    (
      await send(owner, "admin/wheel/test-spin", {
        settings: { ...s, prizes: s.prizes.map((p) => ({ ...p, weight: 0 })) },
      })
    ).status,
    422,
  );
  assert.equal(
    (await send(buyer, "admin/wheel/test-spin", { settings: s })).status,
    401,
  );
});
test("Rewards: history is private, paginated and preserves historical snapshots", async () => {
  for (let i = 0; i < 23; i++)
    await pool.query(
      "INSERT INTO lucky_spins(customer_id,request_id,spin_day,prize_key,prize,campaign_version) VALUES($1,$2,current_date,'historical',$3,12)",
      [
        customer,
        crypto.randomUUID(),
        {
          name: "Tarixi mükafat " + i,
          kind: "bonus",
          amount: 1,
          valueCents: 100,
        },
      ],
    );
  await pool.query(
    "INSERT INTO lucky_spins(customer_id,request_id,spin_day,prize_key,prize) VALUES($1,$2,current_date,'other',$3)",
    [
      other,
      crypto.randomUUID(),
      { name: "Other private reward", kind: "empty" },
    ],
  );
  let r = await buyer.get("/api/rewards/history?page=2");
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 10);
  assert.equal(r.body.total, 23);
  assert.ok(r.body.items.every((i) => i.campaign_version === 12));
  assert.ok(!JSON.stringify(r.body).includes("Other private reward"));
  assert.equal((await buyer.get("/api/rewards/history?page=-1")).status, 422);
  r = await buyer.get("/api/rewards");
  assert.equal(r.body.rewardCount, 23);
  assert.equal(r.body.bonusBalancePoints, null);
  assert.equal(r.body.wheel.canSpin, false);
});
test("Rewards: per-account terms persist and concurrent daily claims issue a single credit", async () => {
  const first = await buyer.get("/api/rewards/program");
  assert.equal(first.status, 200);
  assert.equal(first.body.program, null);
  assert.equal((await send(buyer, "rewards/claim", { id: "sign-in" })).status, 403);
  assert.equal((await send(buyer, "rewards/terms", { accepted: true, version: "stale" })).status, 422);
  const acceptance = { accepted: true, version: first.body.terms.version };
  const accepted = await send(buyer, "rewards/terms", acceptance);
  assert.ok(accepted.body.acceptedAt);
  assert.equal((await send(buyer, "rewards/terms", acceptance)).body.acceptedAt, accepted.body.acceptedAt);
  const nextSession = await agent("customer", customer);
  const dashboard = await nextSession.get("/api/rewards/program");
  assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
  assert.equal(dashboard.body.program.daily.length, 5);
  assert.equal(dashboard.body.program.achievements.length, 10);
  assert.equal(dashboard.body.program.daily.find((r) => r.id === "sign-in").progress, 1);
  assert.equal((await send(buyer, "rewards/claim", { id: "sign-in", day: "2000-01-01" })).status, 409);
  const claim = { id: "sign-in", day: dashboard.body.program.day };
  const results = await Promise.all([send(buyer, "rewards/claim", claim), send(buyer, "rewards/claim", claim)]);
  for (const response of results) assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(results.map((r) => r.body.points).sort(), [0, 5]);
  const otherCustomer = await agent("customer", other);
  assert.equal((await otherCustomer.get("/api/rewards/program")).body.program, null);
});

test("Rewards: distinct views and favorites, verified referral, review and refund reversal", async () => {
  process.env.SMTP_HOST = "";
  const invite = (await buyer.get("/api/rewards/program")).body.program.referrals.code;
  await pool.query("INSERT INTO entities(collection,id,data) VALUES('products','reward-test-item',$1)", [{ name: "Test", active: true }]);
  for (let i = 0; i < 3; i++) {
    assert.equal((await send(buyer, "rewards/views", { product: "reward-test-item" })).status, 204);
    await pool.query("INSERT INTO customer_favorites(customer_id,product_id) VALUES($1,'reward-test-item') ON CONFLICT DO NOTHING", [customer]);
  }
  const d = (await buyer.get("/api/rewards/program")).body.program;
  assert.equal(d.daily.find((r) => r.id === "view-items").progress, 1);
  assert.equal(d.daily.find((r) => r.id === "like-items").progress, 1);
  assert.equal((await send(buyer, "rewards/claim", { id: "all-daily", day: d.day })).status, 409);
  const guest = await agent();
  const signup = await send(guest, "auth/customer/register", {
    name: "Referral Test", email: "invited-test@test.invalid", phone: "123456789", password: "referral-test-password",
    referral: invite,
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));
  const invitee = (await pool.query("SELECT id FROM customers WHERE email='invited-test@test.invalid'")).rows[0].id;
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query("UPDATE reward_referral_tokens SET digest=$2 WHERE invitee_id=$1", [invitee, hash(token)]);
  assert.equal((await send(guest, "rewards/referrals/verify", { token })).status, 200);
  assert.equal((await send(guest, "rewards/referrals/verify", { token })).status, 404);
  await processRewardQueue();
  assert.equal((await buyer.get("/api/rewards/program")).body.program.referrals.totals.points, 20);
  const order = (await pool.query(`
    INSERT INTO orders(customer_id,subtotal_cents,total_cents,idempotency_key)
    VALUES($1,1000,1000,'referral-reward-test') RETURNING id
  `, [invitee])).rows[0].id;
  await pool.query("UPDATE orders SET status='completed',payment_status='paid',completed_at=now(),paid_at=now() WHERE id=$1", [order]);
  await pool.query("INSERT INTO entities(collection,id,data) VALUES('reviews','reward-test-review',$1)", [
    { customerId: invitee, status: "pending", purchaseVerification: { source: "server", verified: true, orderId: order }, rating: 1 },
  ]);
  await pool.query("UPDATE entities SET data=data||'{\"status\":\"published\"}' WHERE collection='reviews' AND id='reward-test-review'");
  await processRewardQueue();
  assert.equal((await buyer.get("/api/rewards/program")).body.program.referrals.totals.points, 70);
  await pool.query("UPDATE orders SET status='refunded',payment_status='refunded' WHERE id=$1", [order]);
  await processRewardQueue();
  await processRewardQueue();
  const result = (await buyer.get("/api/rewards/program")).body.program;
  assert.equal(result.referrals.totals.points, 20);
  assert.equal(result.totals.balance, 25);
  assert.equal((await buyer.get("/api/admin/rewards")).status, 401);
  assert.equal((await owner.get("/api/admin/rewards")).status, 200);
  assert.equal((await owner.get("/api/admin/rewards/progress/" + customer)).status, 200);
});
test("Rewards: admin history filters and CSV use the same private data and escape formulas", async () => {
  let r = await owner.get("/api/admin/wheel/history?q=" + customer);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 23);
  assert.equal(r.body.items.length, 20);
  r = await owner.get("/api/admin/wheel/history?prize=other");
  assert.equal(r.body.total, 1);
  r = await owner.get("/api/admin/wheel/history?q=" + customer + "&format=csv");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /text\/csv/);
  assert.match(r.text, /'=HYPERLINK/);
  assert.ok(!r.text.includes("Other private reward"));
  assert.equal(
    (await buyer.get("/api/admin/wheel/history?format=csv")).status,
    401,
  );
  assert.equal(
    (await owner.get("/api/admin/wheel/history?from=bad")).status,
    422,
  );
  assert.equal(
    (await owner.get("/api/admin/wheel/history?from=2026-02-31")).status,
    422,
  );
  r = await owner.get("/api/admin/wheel/history?from=2000-01-01&to=2100-01-01");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 24);
});
test("Rewards: weekly participation limits are enforced in state and transaction when explicitly enabled in an isolated test", async () => {
  const { approveTestWheel } = await import("./legal-fixtures.js"),
    { spinWheel, wheelState } = await import("../src/lucky-wheel.js");
  let s = await getWheelSettings();
  await put({
    ...s,
    weeklyLimit: 1,
    dailyLimit: 2,
    dailyMinimum: 0,
    weeklyMinimum: 0,
  });
  await approveTestWheel();
  const c = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Weekly','weekly@test.invalid','unused') RETURNING id",
    )
  ).rows[0];
  assert.equal((await wheelState(c.id)).canSpin, true);
  await spinWheel(c, { requestId: crypto.randomUUID() }, { draw: () => 99 });
  assert.equal((await wheelState(c.id)).canSpin, false);
  await assert.rejects(
    spinWheel(c, { requestId: crypto.randomUUID() }, { draw: () => 99 }),
    (e) => e.status === 409,
  );
  config.rewardsParticipation = false;
  assert.equal((await wheelState(c.id)).remainingSpins, 0);
});

test("Rewards: finite stock decrements atomically and pauses the campaign on exhaustion in an isolated test", async () => {
  const { approveTestWheel } = await import("./legal-fixtures.js"),
    { spinWheel } = await import("../src/lucky-wheel.js");
  const s = await getWheelSettings();
  const configured = {
    ...s,
    dailyLimit: 20,
    weeklyLimit: 140,
    prizes: s.prizes.map((p) => ({
      ...p,
      quantity: p.key === "empty" ? 2 : null,
    })),
  };
  assert.equal((await put(configured)).status, 200);
  await approveTestWheel();
  const c = (
    await pool.query(
      "INSERT INTO customers(name,email,password_hash) VALUES('Finite','finite@test.invalid','unused') RETURNING id",
    )
  ).rows[0];
  await spinWheel(c, { requestId: crypto.randomUUID() }, { draw: () => 99 });
  assert.equal(
    (await getWheelSettings()).prizes.find((p) => p.key === "empty").quantity,
    1,
  );
  await spinWheel(c, { requestId: crypto.randomUUID() }, { draw: () => 99 });
  assert.equal(
    (await getWheelSettings()).prizes.find((p) => p.key === "empty").quantity,
    0,
  );
  assert.equal((await getWheelSettings()).enabled, false);
  await assert.rejects(
    spinWheel(c, { requestId: crypto.randomUUID() }, { draw: () => 99 }),
    (e) => e.status === 403,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM lucky_spins WHERE customer_id=$1",
        [c.id],
      )
    ).rows[0].n,
    2,
  );
  config.rewardsParticipation = false;
});
