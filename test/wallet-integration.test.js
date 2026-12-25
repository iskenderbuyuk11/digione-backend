import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import supertest from "supertest";
import fs from "node:fs/promises";
import "../env.js";

const url = process.env.TEST_DATABASE_URL;
test(
  "LIVE wallet API: permissions, adjustment, double-spend, stock, delivery, refund and privacy",
  { skip: !url },
  async () => {
    const target = new URL(url);
    assert.ok(
      target.pathname.endsWith("_test") &&
        ["127.0.0.1", "localhost"].includes(target.hostname),
      "Only isolated local test database is allowed",
    );
    process.env.DATABASE_URL = target.href;
    process.env.NODE_ENV = "test";
    const { pool } = await import("../src/db.js");
    const { migrate } = await import("../scripts/migrate.js");
    const { seed } = await import("../scripts/seed.js");
    const { createApp } = await import("../src/app.js");
    const { config } = await import("../src/config.js");
    const { passwordHash, encrypt } = await import("../src/security.js");
    const { validateEntity } = await import("../src/modules.js");
    const app = createApp();
    const password = "Wallet QA " + randomUUID();
    try {
      assert.equal(new URL(pool.options.connectionString).href, target.href);
      await pool.query("DROP SCHEMA public CASCADE");
      await pool.query("CREATE SCHEMA public");
      // Exercise the additive migration against money already in the old ledger.
      for (const name of ["001_core.sql", "002_customer_profile.sql"]) {
        await pool.query(await fs.readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
      }
      const legacy=(await pool.query("INSERT INTO customers(name,email,password_hash) VALUES('Legacy QA','legacy@test.invalid','placeholder') RETURNING id")).rows[0].id;
      await pool.query("INSERT INTO customer_wallet_ledger(customer_id,amount_cents,reason,source_key,created_at) VALUES($1,2000,'Legacy credit','legacy-credit',now()-interval '2 days'),($1,-400,'Legacy debit','legacy-debit',now()-interval '1 day')",[legacy]);
      await pool.query(await fs.readFile(new URL("../migrations/041_customer_wallet_payments.sql",import.meta.url),"utf8"));
      const migrated=(await pool.query("SELECT balance_before_cents,balance_after_cents FROM customer_wallet_ledger ORDER BY created_at")).rows;
      assert.deepEqual(migrated.map(r=>[Number(r.balance_before_cents),Number(r.balance_after_cents)]),[[0,2000],[2000,1600]]);
      await pool.query("DROP SCHEMA public CASCADE");
      await pool.query("CREATE SCHEMA public");
      await migrate();
      await seed();
      await pool.query(
        "UPDATE company_legal_settings SET enforcement_enabled=false WHERE id=true",
      );
      await pool.query(
        `UPDATE entities SET data=data||'{"manualPayments":false,"maintenance":false}'::jsonb WHERE collection='settings' AND id='main'`,
      );
      await pool.query(
        `UPDATE entities SET data=data||'{"active":false}'::jsonb WHERE collection='bonus' AND id='main'`,
      );
      await pool.query(
        `UPDATE extension_settings SET data=data||'{"enabled":true,"statusChange":true}'::jsonb WHERE section='telegram-orders'`,
      );
      await pool.query(
        "INSERT INTO roles(id,name,permissions) VALUES('wallet_limited','Limited',$1)",
        [JSON.stringify({ customers: ["read", "update"] })],
      );
      const auth = async (kind, name, role) => {
        const email = name + "@test.invalid",
          hash = await passwordHash(password);
        const row =
          kind === "admin"
            ? (
                await pool.query(
                  "INSERT INTO administrators(name,email,password_hash,role_id) VALUES($1,$2,$3,$4) RETURNING id",
                  [name, email, hash, role],
                )
              ).rows[0]
            : (
                await pool.query(
                  "INSERT INTO customers(name,email,password_hash) VALUES($1,$2,$3) RETURNING id",
                  [name, email, hash],
                )
              ).rows[0];
        const a = supertest.agent(app),
          csrf = (await a.get("/api/auth/csrf")).body.csrf;
        const login = await a
          .post(`/api/auth/${kind}/login`)
          .set("Origin", config.origin)
          .set("X-CSRF-Token", csrf)
          .send({ email, password });
        assert.equal(login.status, 200, JSON.stringify(login.body));
        const token = (await a.get(`/api/auth/${kind}/session`)).body.csrf;
        return {
          ...row,
          a,
          send: (method, path, body) =>
            a[method]("/api/" + path)
              .set("Origin", config.origin)
              .set("X-CSRF-Token", token)
              .send(body),
        };
      };
      const admin = await auth("admin", "wallet-owner", "super_admin"),
        limited = await auth("admin", "wallet-limited", "wallet_limited"),
        buyer = await auth("customer", "wallet-buyer"),
        other = await auth("customer", "wallet-other");
      const url = `admin/customers/${buyer.id}/wallet`;
      const body = (
        action,
        amountCents,
        expectedBalanceCents,
        reason = "Private QA adjustment",
      ) => ({
        action,
        amountCents,
        expectedBalanceCents,
        reason,
        requestId: randomUUID(),
      });
      const add = body("add", 2000, 0);
      assert.equal((await limited.send("post", url, add)).status, 403);
      assert.equal((await buyer.send("post", url, add)).status, 401);
      const adjusted = await admin.send("post", url, add);
      assert.equal(adjusted.status, 200, JSON.stringify(adjusted.body));
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM telegram_outbox WHERE event_key=$1",
            [`wallet:${adjusted.body.operation.id}`],
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (await admin.send("post", url, add)).body.operation.id,
        adjusted.body.operation.id,
      );
      assert.equal(
        (await admin.send("post", url, body("subtract", 3000, 2000))).status,
        409,
      );
      assert.equal(
        (await admin.send("post", url, body("subtract", 500, 0))).status,
        409,
      );
      assert.equal(
        (await admin.send("post", url, body("add", 1, 2000, ""))).status,
        422,
      );
      assert.equal(
        (await admin.send("post", url, body("subtract", 300, 2000))).body
          .walletBalanceCents,
        1700,
      );
      assert.equal(
        (await admin.send("post", url, body("set", 1500, 1700))).body
          .walletBalanceCents,
        1500,
      );
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM payments")).rows[0].n,
        0,
      );

      await pool.query(
        "INSERT INTO entities(collection,id,data) VALUES('categories','wallet-qa',$1)",
        [{ name: "Wallet QA", active: true }],
      );
      await pool.query(
        "INSERT INTO entities(collection,id,data) VALUES('products','wallet-qa-product',$1)",
        [
          validateEntity("products", {
            name: "QA code",
            categoryId: "wallet-qa",
            price: 10,
            oldPrice: 10,
            costPrice: 4,
            delivery: "automatic",
            stock: 0,
            active: true,
            playerIdRequirement: "none",
          }),
        ],
      );
      for (let i = 0; i < 4; i++)
        await pool.query(
          "INSERT INTO inventory_codes(product_id,ciphertext,fingerprint) VALUES('wallet-qa-product',$1,$2)",
          [encrypt("QA-" + i), randomUUID()],
        );
      const items = [{ id: "wallet-qa-product", quantity: 1 }],
        quote = await buyer.send("post", "customer/checkout/quote", { items });
      assert.equal(quote.status, 200, JSON.stringify(quote.body));
      assert.equal(quote.body.totalCents, 1000);
      assert.equal(
        quote.body.paymentMethods.find((m) => m.id === "wallet").available,
        true,
      );
      const checkout = (key) => ({
        items,
        paymentMethod: "wallet",
        expectedTotalCents: 1000,
        idempotencyKey: key,
      });
      const noBalance = await other.send("post", "customer/checkout/quote", {
        items,
      });
      assert.equal(
        noBalance.body.paymentMethods.find((m) => m.id === "wallet")
          .shortfallCents,
        1000,
      );
      assert.equal(
        (await other.send("post", "customer/orders", checkout(randomUUID())))
          .status,
        409,
      );
      const wrong = await buyer.send("post", "customer/orders", {
        ...checkout(randomUUID()),
        expectedTotalCents: 999,
      });
      assert.equal(wrong.status, 409);
      assert.match(wrong.body.error, /Yekun qiymət dəyişib/);
      const missing = checkout(randomUUID());
      delete missing.expectedTotalCents;
      const unconfirmed = await buyer.send("post", "customer/orders", missing);
      assert.equal(unconfirmed.status, 409);
      assert.match(unconfirmed.body.error, /Ödəniş məbləği təsdiqlənməyib/);
      assert.equal((await buyer.a.get("/api/customer/overview")).body.walletBalanceCents, 1500);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM orders")).rows[0].n, 0);
      const [first, second] = await Promise.all([
        buyer.send("post", "customer/orders", checkout(randomUUID())),
        buyer.send("post", "customer/orders", checkout(randomUUID())),
      ]);
      assert.deepEqual([first.status, second.status].sort(), [201, 409]);
      const paid = first.status === 201 ? first : second,
        order = paid.body.order;
      assert.equal(order.payment_status, "paid");
      assert.equal((await pool.query(
        "SELECT id FROM notifications WHERE customer_id=$1 AND kind='payment' AND message LIKE $2",
        [buyer.id, "%DGN-" + order.number + "%"],
      )).rowCount, 1);
      assert.equal(order.status, "completed");
      assert.equal(order.payment_method, "wallet");
      assert.equal(
        (await buyer.a.get("/api/customer/overview")).body.walletBalanceCents,
        500,
      );
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM orders")).rows[0].n,
        1,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM inventory_codes WHERE state='delivered'",
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (await buyer.a.get("/api/customer/orders/" + order.id)).body.codes
          .length,
        1,
      );
      assert.match(
        (await buyer.a.get("/api/customer/orders/" + order.id + "/receipt"))
          .text,
        /DIGIONE balansı/,
      );
      const replay = await buyer.send(
        "post",
        "customer/orders",
        checkout(order.idempotency_key),
      );
      assert.equal(replay.body.order.id, order.id);
      assert.equal(
        (await buyer.a.get("/api/customer/overview")).body.walletBalanceCents,
        500,
      );
      assert.equal(
        (
          await admin.send("post", "admin/payments/confirm", {
            orderId: order.id,
            reference: "fake-bank",
            confirmed: true,
          })
        ).status,
        409,
      );
      const refund = {
        orderId: order.id,
        reference: "QA full refund",
        confirmed: true,
      };
      assert.equal(
        (await admin.send("post", "admin/payments/refund", refund)).status,
        200,
      );
      assert.equal(
        (await admin.send("post", "admin/payments/refund", refund)).status,
        409,
      );
      assert.equal(
        (await buyer.a.get("/api/customer/overview")).body.walletBalanceCents,
        1500,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM payments WHERE order_id=$1",
            [order.id],
          )
        ).rows[0].n,
        2,
      );
      const history = (await buyer.a.get("/api/customer/summary")).body
        .walletLedger;
      assert.equal(history.length, 5);
      assert.ok(
        history.every((r) => !("admin_reason" in r) && !("admin_id" in r)),
      );
      assert.ok(!JSON.stringify(history).includes("Private QA adjustment"));
      assert.equal(
        (await other.a.get("/api/customer/summary")).body.walletLedger.length,
        0,
      );
      assert.ok(
        (
          await admin.a.get("/api/admin/customers/" + buyer.id)
        ).body.walletLedger.some(
          (r) => r.admin_reason === "Private QA adjustment",
        ),
      );
      await assert.rejects(
        pool.query(
          "UPDATE customer_wallet_ledger SET amount_cents=2 WHERE id=$1",
          [adjusted.body.operation.id],
        ),
      );

      // A wallet-funded subscription follows the same paid period service and renewal flow.
      assert.equal(
        (await admin.send("post", url, body("add", 5000, 1500))).status,
        200,
      );
      await pool.query(
        "INSERT INTO entities(collection,id,data) VALUES('products','wallet-qa-sub',$1)",
        [
          validateEntity("products", {
            name: "QA subscription",
            categoryId: "wallet-qa",
            price: 10,
            oldPrice: 10,
            costPrice: 4,
            delivery: "automatic",
            stock: 0,
            active: true,
            playerIdRequirement: "none",
            isSubscription: "yes",
            subscriptionDuration: 1,
            subscriptionUnit: "month",
            subscriptionRenewalPrice: 6,
            subscriptionExpiryAction: "expired",
          }),
        ],
      );
      await pool.query(
        "INSERT INTO inventory_codes(product_id,ciphertext,fingerprint) VALUES('wallet-qa-sub',$1,$2)",
        [encrypt("QA-subscription"), randomUUID()],
      );
      const subBody = {
        items: [{ id: "wallet-qa-sub", quantity: 1 }],
        paymentMethod: "wallet",
        expectedTotalCents: 1000,
        idempotencyKey: randomUUID(),
      };
      const identical = await Promise.all([
        buyer.send("post", "customer/orders", subBody),
        buyer.send("post", "customer/orders", subBody),
      ]);
      assert.equal(identical[0].status, 201, JSON.stringify(identical[0].body));
      assert.equal(identical[1].body.order.id, identical[0].body.order.id);
      const sub = (
        await buyer.a.get("/api/customer/subscriptions")
      ).body.rows.find((s) => s.product_id === "wallet-qa-sub");
      assert.ok(sub);
      const renewal = await buyer.send("post", "customer/orders", {
        renewalSubscriptionId: sub.id,
        paymentMethod: "wallet",
        expectedTotalCents: 600,
        idempotencyKey: randomUUID(),
      });
      assert.equal(renewal.status, 201, JSON.stringify(renewal.body));
      assert.equal(renewal.body.order.status, "completed");
      assert.equal(
        (await buyer.a.get("/api/customer/overview")).body.walletBalanceCents,
        4900,
      );
      const updated = (
        await buyer.a.get("/api/customer/subscriptions")
      ).body.rows.find((s) => s.id === sub.id);
      assert.ok(new Date(updated.expires_at) > new Date(sub.expires_at));
    } finally {
      await pool.end();
    }
  },
);
