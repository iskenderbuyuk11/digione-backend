import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import postcss from "postcss";
Object.assign(process.env, {
  DIGIONE_ENV: "sandbox",
  NODE_ENV: "test",
  SANDBOX_DATABASE_URL: "postgresql://unused@127.0.0.1:1/unit_sandbox",
  APP_ORIGIN: "http://127.0.0.1:4174",
  API_ORIGIN: "http://127.0.0.1:4174",
  SUPPORT_ORIGIN: "http://127.0.0.1:4174",
  STREAMER_ORIGIN: "http://127.0.0.1:4174",
  ADMIN_HOSTNAME: "",
  ...Object.fromEntries(
    [
      "SESSION_SECRET",
      "INVENTORY_KEY",
      "SETUP_TOKEN",
      "WEBHOOK_SECRET",
      "ACCESS_SECRET",
    ].map((k) => ["SANDBOX_" + k, crypto.randomBytes(32).toString("hex")]),
  ),
});
delete process.env.SANDBOX_TELEGRAM_TEST_CHAT_ID;
delete process.env.SANDBOX_TELEGRAM_BOT_TOKEN;
const { config, checkConfig } = await import("../src/config.js");
const {
  sandboxProvider,
  verifyDatabaseEnvironment,
  submitGateway,
  sandboxGate,
  scenarios,
} = await import("../src/sandbox-gateway.js");
const { PaymentProvider } = await import("../src/payment-provider.js");
const { pool } = await import("../src/db.js");
test("sandbox configuration and database marker are fail closed", async () => {
  assert.equal(config.sandbox, true);
  checkConfig();
  const db = (mode, name) => ({
    query: async () => ({ rows: [{ mode, name }] }),
  });
  await verifyDatabaseEnvironment(db("sandbox", "unit_sandbox"));
  await assert.rejects(verifyDatabaseEnvironment(db("live", "unit_sandbox")));
  await assert.rejects(verifyDatabaseEnvironment(db("sandbox", "digione")));
});
test("provider signature is tied to exact payload, timestamp and independent secret", () => {
  const payload = JSON.stringify({
      orderId: crypto.randomUUID(),
      amountCents: 500,
    }),
    timestamp = (Date.now() / 1000) | 0;
  const signature = sandboxProvider.sign(payload, timestamp);
  assert.equal(sandboxProvider.verify(payload, timestamp, signature), true);
  assert.equal(
    sandboxProvider.verify(payload.replace("500", "501"), timestamp, signature),
    false,
  );
  assert.equal(
    sandboxProvider.verify(payload, timestamp + 1, signature),
    false,
  );
  assert.equal(
    new PaymentProvider("live", () => "unrelated").verify(
      payload,
      timestamp,
      signature,
    ),
    false,
  );
});
test("real card fields and unknown scenarios are rejected before any database operation", async () => {
  for (const input of [
    {
      scenario: "success",
      testCard: "synthetic_visa",
      secureConfirmed: true,
      cardNumber: "synthetic",
    },
    { scenario: "success", testCard: "arbitrary", secureConfirmed: true },
    { scenario: "success", testCard: "synthetic_visa", secureConfirmed: false },
    { scenario: "unknown", testCard: "synthetic_visa", secureConfirmed: true },
  ])
    await assert.rejects(
      submitGateway(crypto.randomUUID(), crypto.randomUUID(), input),
      (e) => e.status === 422,
    );
  assert.ok(
    scenarios.includes("invalidSignature") &&
      scenarios.includes("stockShortage"),
  );
});
test("only sandbox staff credential on the isolated hostname passes the gate", () => {
  const auth =
    "Basic " +
    Buffer.from("sandbox:" + config.sandboxAccessSecret).toString("base64");
  let next = false,
    status;
  const req = {
    hostname: "127.0.0.1",
    get: (key) => (key === "authorization" ? auth : undefined),
  };
  const res = {
    set() {
      return this;
    },
    status(n) {
      status = n;
      return this;
    },
    end() {},
  };
  sandboxGate(req, res, () => {
    next = true;
  });
  assert.equal(next, true);
  next = false;
  sandboxGate({ ...req, hostname: "digione.az" }, res, () => {
    next = true;
  });
  assert.equal(next, false);
  assert.equal(status, 421);
});
test("checkout UI uses readonly synthetic outputs and mobile sizing", async () => {
  const js = await fs.readFile(
    new URL("../../frontend/assets/js/account.js", import.meta.url),
    "utf8",
  );
  assert.match(js, /<output>4242 4242 4242 4242<\/output>/);
  assert.match(js, /testCard:"synthetic_visa"/);
  assert.doesNotMatch(js, /<input[^>]*name="(?:cardNumber|cvv|expiry)"/i);
  const css = postcss.parse(
    await fs.readFile(
      new URL(
        "../../frontend/assets/css/customer-dashboard.css",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  let mobile = false;
  css.walkRules(".dg-sandbox-gateway form>button", (r) => {
    mobile = r.parent.name === "media" && r.parent.params.includes("420px");
  });
  assert.ok(mobile);
});
test("developer overlay requires authenticated loopback proxy in addition to staff access", () => {
  const old = { ...config };
  try {
    config.sandboxOverlay = true;
    config.sandboxOverlayKey = crypto.randomBytes(32).toString("hex");
    config.origin =
      config.apiOrigin =
      config.supportOrigin =
      config.streamerOrigin =
        "https://digione.az";
    config.sandboxOverlay = false;
    assert.throws(() => checkConfig(), /LIVE hostname/);
    config.sandboxOverlay = true;
    checkConfig();
    const req = {
      path: "/checkout",
      hostname: "digione.az",
      secure: true,
      socket: { remoteAddress: "127.0.0.1" },
      get: (k) =>
        ({
          authorization:
            "Basic " +
            Buffer.from("sandbox:" + config.sandboxAccessSecret).toString(
              "base64",
            ),
          "x-digione-overlay-key": config.sandboxOverlayKey,
        })[k],
    };
    let status = 0,
      passed = false;
    const res = {
      set() {
        return this;
      },
      status(n) {
        status = n;
        return this;
      },
      end() {},
    };
    sandboxGate(
      {
        ...req,
        get: (k) => (k === "x-digione-overlay-key" ? "fake" : req.get(k)),
      },
      res,
      () => {
        passed = true;
      },
    );
    assert.equal(status, 403);
    assert.equal(passed, false);
    sandboxGate(
      { ...req, socket: { remoteAddress: "203.0.113.9" } },
      res,
      () => {
        passed = true;
      },
    );
    assert.equal(passed, false);
    sandboxGate(req, res, () => {
      passed = true;
    });
    assert.equal(passed, true);
  } finally {
    Object.assign(config, old);
  }
});
test("Telegram test bridge signature rejects tampering and expired signed requests", async () => {
  const { bridgeSignature, signedBridgeRequest } =
    await import("../src/sandbox-telegram-bridge.js");
  const original = config.sandboxOverlayKey;
  try {
    config.sandboxOverlayKey = crypto.randomBytes(32).toString("hex");
    const ts = Math.floor(Date.now() / 1000),
      body = JSON.stringify({ command: "/orders", requestId: "unit:1" });
    const signature = bridgeSignature(body, ts);
    assert.ok(signedBridgeRequest(body, ts, signature));
    assert.equal(
      signedBridgeRequest(body.replace("/orders", "/status"), ts, signature),
      false,
    );
    assert.equal(
      signedBridgeRequest(body, ts - 61, bridgeSignature(body, ts - 61)),
      false,
    );
  } finally {
    config.sandboxOverlayKey = original;
  }
});
test.after(() => pool.end());
