import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import supertest from "supertest";
const url = process.env.TEST_SANDBOX_DATABASE_URL;
test(
  "isolated sandbox checkout, callbacks, fulfillment, refunds and access",
  { skip: !url },
  async (t) => {
    const db = new URL(url);
    assert.ok(
      /^\/qa_[a-z0-9_]+_sandbox$/.test(db.pathname) &&
        ["localhost", "127.0.0.1"].includes(db.hostname),
    );
    Object.assign(process.env, {
      DIGIONE_ENV: "sandbox",
      NODE_ENV: "test",
      SANDBOX_DATABASE_URL: url,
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
    const { config, checkConfig } = await import("../src/config.js");
    const { pool, transaction } = await import("../src/db.js");
    const { migrate } = await import("../scripts/migrate.js");
    const { seed } = await import("../scripts/seed.js");
    const { createApp } = await import("../src/app.js");
    const { verifyDatabaseEnvironment, runGatewayJobs, sandboxProvider } =
      await import("../src/sandbox-gateway.js");
    const { validateEntity } = await import("../src/modules.js");
    const { passwordHash, encrypt } = await import("../src/security.js");
    const { confirmPayment } = await import("../src/commerce.js");
    const { sendMail } = await import("../src/mail.js");
    const { drainTelegram } = await import("../src/telegram.js");
    checkConfig();
    try {
      await pool.query("DROP SCHEMA public CASCADE");
      await pool.query("CREATE SCHEMA public");
      await migrate();
      await verifyDatabaseEnvironment();
      await seed();
      await pool.query(
        "UPDATE company_legal_settings SET enforcement_enabled=false WHERE id=true",
      );
      await pool.query("UPDATE sandbox_gateway_config SET enabled=true");
      await pool.query(
        "UPDATE entities SET data=data||'{\"active\":true,\"percent\":10}'::jsonb WHERE collection='bonus' AND id='main'",
      );
      await pool.query(
        "UPDATE extension_settings SET data=data||'{\"enabled\":true}'::jsonb WHERE section='telegram-orders'",
      );
      await pool.query(
        "INSERT INTO entities(collection,id,data) VALUES('categories','qa-sandbox',$1)",
        [{ name: "QA Sandbox", active: true }],
      );
      for (const [id, delivery, stock] of [
        ["qa-auto", "automatic", 0],
        ["qa-manual", "manual", 5],
        ["qa-short", "automatic", 0],
        ["qa-race", "automatic", 0],
        ["qa-sub", "automatic", 0],
      ]) {
        await pool.query(
          "INSERT INTO entities(collection,id,data) VALUES('products',$1,$2)",
          [
            id,
            validateEntity("products", {
              name: id,
              categoryId: "qa-sandbox",
              price: 10,
              oldPrice: 10,
              costPrice: 1,
              delivery,
              stock,
              active: true,
              playerIdRequirement: "none",
              ...(id === "qa-sub"
                ? {
                    isSubscription: "yes",
                    subscriptionDuration: 1,
                    subscriptionUnit: "month",
                    subscriptionExpiryAction: "expired",
                    subscriptionRenewalPrice: 10,
                  }
                : {}),
            }),
          ],
        );
        if (delivery === "automatic")
          for (let i = 0; i < (id === "qa-auto" ? 12 : 1); i++)
            await pool.query(
              "INSERT INTO inventory_codes(product_id,ciphertext,fingerprint) VALUES($1,$2,$3)",
              [id, encrypt("TEST-" + id + "-" + i), crypto.randomUUID()],
            );
      }
      const app = createApp();
      const auth =
        "Basic " +
        Buffer.from("sandbox:" + config.sandboxAccessSecret).toString("base64");
      const password = "Sandbox only " + crypto.randomUUID();
      const login = async (name) => {
        const email = name + "@test.invalid";
        const c = (
          await pool.query(
            "INSERT INTO customers(name,email,password_hash) VALUES($1,$2,$3) RETURNING id",
            [name, email, await passwordHash(password)],
          )
        ).rows[0];
        const agent = supertest.agent(app),
          csrf = (await agent.get("/api/auth/csrf").set("Authorization", auth))
            .body.csrf;
        const login = await agent
          .post("/api/auth/customer/login")
          .set("Authorization", auth)
          .set("Origin", config.origin)
          .set("X-CSRF-Token", csrf)
          .send({ email, password });
        assert.equal(login.status, 200, JSON.stringify(login.body));
        const token = (
          await agent
            .get("/api/auth/customer/session")
            .set("Authorization", auth)
        ).body.csrf;
        return {
          id: c.id,
          request: (method, path, body) =>
            agent[method]("/api/" + path)
              .set("Authorization", auth)
              .set("Origin", config.origin)
              .set("X-CSRF-Token", token)
              .send(body),
        };
      };
      const a = await login("sandbox-a"),
        b = await login("sandbox-b");
      const create = async (
        c,
        product = "qa-auto",
        key = crypto.randomUUID(),
      ) => {
        const r = await c.request("post", "customer/orders", {
          items: [{ id: product, quantity: 1 }],
          paymentMethod: "sandbox",
          idempotencyKey: key,
        });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        return r.body.order;
      };
      const submit = (c, id, scenario) =>
        c.request("post", "customer/sandbox-gateway/" + id, {
          scenario,
          testCard: "synthetic_visa",
          secureConfirmed: true,
        });
      const get = (id) =>
        pool
          .query("SELECT * FROM orders WHERE id=$1", [id])
          .then((r) => r.rows[0]);
      await t.test("staff gate and authenticated customer scope", async () => {
        assert.equal(
          (await supertest(app).get("/api/health/live")).status,
          401,
        );
        assert.equal(
          (await a.request("get", "admin/sandbox-gateway")).status,
          401,
        );
        const o = await create(a);
        assert.equal(
          (await b.request("get", "customer/sandbox-gateway/" + o.id)).status,
          404,
        );
        assert.equal(
          (await b.request("get", "customer/orders/" + o.id)).status,
          404,
        );
        assert.equal(
          (
            await a.request("post", "customer/sandbox-gateway/" + o.id, {
              scenario: "success",
              testCard: "synthetic_visa",
              secureConfirmed: true,
              cardNumber: "test-only",
            })
          ).status,
          422,
        );
        assert.equal(
          (await a.request("post", "payments/webhook", {})).status,
          404,
        );
        await assert.rejects(
          transaction((c) =>
            confirmPayment(c, o.id, {
              provider: "manual",
              reference: "live",
              amount: o.total_cents,
            }),
          ),
          /environment mismatch/i,
        );
      });
      await t.test(
        "pending checkout can be resolved exactly once",
        async () => {
          const o = await create(a, "qa-auto");
          assert.equal((await submit(a, o.id, "pending")).status, 202);
          await runGatewayJobs();
          assert.equal((await get(o.id)).payment_status, "unpaid");
          assert.equal(
            (await sandboxProvider.status(o.id, a.id)).canResolvePending,
            true,
          );
          assert.equal((await submit(a, o.id, "success")).status, 202);
          assert.equal((await submit(a, o.id, "success")).status, 202);
          await runGatewayJobs();
          assert.equal((await get(o.id)).status, "completed");
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM payments WHERE order_id=$1",
                [o.id],
              )
            ).rows[0].n,
            1,
          );
        },
      );
      await t.test(
        "checkout idempotency, replay, stock, bonus, refund and signed HTTP callback",
        async () => {
          const key = crypto.randomUUID(),
            o = await create(a, "qa-auto", key);
          assert.equal((await create(a, "qa-auto", key)).id, o.id);
          assert.equal((await submit(a, o.id, "replay")).status, 202);
          const e = (
            await pool.query(
              "SELECT e.* FROM sandbox_gateway_events e JOIN sandbox_gateway_sessions s ON s.id=e.session_id WHERE s.order_id=$1",
              [o.id],
            )
          ).rows[0];
          const callback = () =>
            supertest(app)
              .post("/api/payments/sandbox/webhook")
              .set("Authorization", auth)
              .set("Content-Type", "application/json")
              .set("x-payment-timestamp", String(e.signed_at))
              .set("x-payment-signature", e.signature)
              .send(e.payload);
          assert.equal((await callback()).status, 200);
          assert.equal((await callback()).status, 200);
          await runGatewayJobs();
          assert.equal((await get(o.id)).status, "completed");
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM payments WHERE order_id=$1",
                [o.id],
              )
            ).rows[0].n,
            1,
          );
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM inventory_codes WHERE order_id=$1 AND state='delivered'",
                [o.id],
              )
            ).rows[0].n,
            1,
          );
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM bonus_ledger WHERE source_key=$1",
                ["earned:" + o.id],
              )
            ).rows[0].n,
            1,
          );
          const details = await a.request("get", "customer/orders/" + o.id);
          assert.match(details.body.codes[0].code, /^TEST-/);
          const admin = (
            await pool.query(
              "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('Sandbox admin','admin@test.invalid',$1,'super_admin') RETURNING id",
              [await passwordHash(password)],
            )
          ).rows[0];
          const agent = supertest.agent(app),
            csrf = (
              await agent.get("/api/auth/csrf").set("Authorization", auth)
            ).body.csrf;
          const login = await agent
            .post("/api/auth/admin/login")
            .set("Authorization", auth)
            .set("Origin", config.origin)
            .set("X-CSRF-Token", csrf)
            .send({ email: "admin@test.invalid", password });
          assert.equal(login.status, 200, JSON.stringify(login.body));
          const token = (
            await agent
              .get("/api/auth/admin/session")
              .set("Authorization", auth)
          ).body.csrf;
          const sid = (await sandboxProvider.status(o.id, a.id)).id;
          const response = await agent
            .post("/api/admin/sandbox-gateway/" + sid + "/event")
            .set("Authorization", auth)
            .set("Origin", config.origin)
            .set("X-CSRF-Token", token)
            .send({ scenario: "fullRefund" });
          assert.equal(response.status, 202, JSON.stringify(response.body));
          await runGatewayJobs();
          assert.equal((await get(o.id)).payment_status, "refunded");
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM inventory_codes WHERE order_id=$1 AND state='delivered'",
                [o.id],
              )
            ).rows[0].n,
            1,
          );
          const diag = await agent
            .get("/api/admin/sandbox-gateway/" + sid)
            .set("Authorization", auth);
          assert.equal(diag.status, 200, JSON.stringify(diag.body));
          assert.ok(
            diag.body.trace.some(
              (x) => x.step === "refund" && x.status === "ok",
            ),
          );
        },
      );
      await t.test(
        "decline, cancellation, bad signature, pending and stock shortage",
        async () => {
          for (const scenario of [
            "declined",
            "insufficient",
            "invalidCard",
            "secureFailure",
            "cancelled",
            "expired",
            "pending",
            "invalidSignature",
          ]) {
            const o = await create(a, "qa-manual");
            assert.equal((await submit(a, o.id, scenario)).status, 202);
            await runGatewayJobs();
            assert.equal((await get(o.id)).payment_status, "unpaid");
            if (["pending", "invalidSignature"].includes(scenario))
              assert.equal((await get(o.id)).status, "pending");
            else
              assert.ok(
                ["failed", "cancelled"].includes((await get(o.id)).status),
              );
          }
          const o = await create(a, "qa-short");
          await submit(a, o.id, "stockShortage");
          await runGatewayJobs();
          assert.equal((await get(o.id)).payment_status, "paid");
          assert.equal((await get(o.id)).status, "payment_confirmed");
        },
      );
      await t.test(
        "subscription purchase and renewal use the shared payment settlement",
        async () => {
          const o = await create(a, "qa-sub");
          await submit(a, o.id, "success");
          await runGatewayJobs();
          const sub = (
            await pool.query(
              "SELECT s.* FROM product_subscriptions s JOIN order_items i ON i.id=s.origin_item_id WHERE i.order_id=$1",
              [o.id],
            )
          ).rows[0];
          assert.ok(sub);
          const renewed = await a.request("post", "customer/orders", {
            renewalSubscriptionId: sub.id,
            idempotencyKey: crypto.randomUUID(),
          });
          assert.equal(renewed.status, 201, JSON.stringify(renewed.body));
          await submit(a, renewed.body.order.id, "replay");
          await runGatewayJobs();
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM product_subscription_periods WHERE subscription_id=$1",
                [sub.id],
              )
            ).rows[0].n,
            2,
          );
        },
      );
      await t.test(
        "family bonus and gift purchase shares real fulfillment",
        async () => {
          await pool.query(
            "UPDATE extension_settings SET data=data||$1::jsonb WHERE section='family-bonuses'",
            [{ enabled: true, earnPercent: 5 }],
          );
          const family = await a.request("post", "customer/extensions/family", {
            name: "Sandbox QA family",
          });
          assert.equal(family.status, 201, JSON.stringify(family.body));
          const gift = await a.request("post", "customer/orders", {
            items: [{ id: "qa-auto", quantity: 1 }],
            idempotencyKey: crypto.randomUUID(),
            paymentMethod: "sandbox",
            gift: {
              mode: "account",
              recipientId: b.id,
              message: "Synthetic gift",
            },
          });
          assert.equal(gift.status, 201, JSON.stringify(gift.body));
          await submit(a, gift.body.order.id, "success");
          await runGatewayJobs();
          assert.equal((await get(gift.body.order.id)).status, "completed");
          assert.equal(
            (
              await pool.query(
                "SELECT status FROM order_gifts WHERE order_id=$1",
                [gift.body.order.id],
              )
            ).rows[0].status,
            "ready",
          );
        },
      );
      await t.test("two customers cannot reserve the same code", async () => {
        const req = (c) =>
          c.request("post", "customer/orders", {
            items: [{ id: "qa-race", quantity: 1 }],
            paymentMethod: "sandbox",
            idempotencyKey: crypto.randomUUID(),
          });
        const rs = await Promise.all([req(a), req(b)]);
        assert.equal(rs.filter((r) => r.status === 201).length, 1);
      });
      await t.test(
        "sandbox notification sinks do not send to live destinations",
        async () => {
          delete process.env.SANDBOX_EMAIL_TEST_TO;
          delete process.env.SANDBOX_TELEGRAM_BOT_TOKEN;
          delete process.env.SANDBOX_TELEGRAM_TEST_CHAT_ID;
          await sendMail("never@real.invalid", "test", "synthetic");
          const mail = (
            await pool.query(
              "SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT 1",
            )
          ).rows[0];
          assert.equal(mail.recipient, "sandbox@example.invalid");
          assert.match(mail.subject, /^\[SANDBOX\]/);
          const n = await drainTelegram("orders", {
            fetcher: () => {
              throw Error("network not allowed");
            },
          });
          assert.ok(n > 0);
        },
      );
    } finally {
      await pool.end();
    }
  },
);
