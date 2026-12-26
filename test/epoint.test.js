import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import supertest from "supertest";
import pg from "pg";
import "../env.js";

const key = randomUUID();
const sign = (data) =>
  createHash("sha1")
    .update(key + data + key)
    .digest("base64");
function callback(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64");
  return { data, signature: sign(data) };
}

const url = process.env.TEST_DATABASE_URL;
test(
  "Epoint request, redirect and signed results with a simulated gateway",
  { skip: !url },
  async (t) => {
    const target = new URL(url);
    assert.ok(
      ["127.0.0.1", "localhost"].includes(target.hostname) &&
        target.pathname.endsWith("_test"),
    );
    const admin = new pg.Client({ connectionString: target.href });
    await admin.connect();
    const name = "epoint_" + randomUUID().replaceAll("-", "") + "_test";
    await admin.query("CREATE DATABASE " + name);
    t.after(async () => {
      try {
        await admin.query("DROP DATABASE " + name);
      } finally {
        await admin.end();
      }
    });
    target.pathname = "/" + name;
    process.env.DATABASE_URL = target.href;
    process.env.NODE_ENV = "test";
    process.env.EPOINT_PRIVATE_KEY = key;
    process.env.EPOINT_PUBLIC_KEY = "test-merchant";
    process.env.EPOINT_ENABLED = "false";
    const { pool } = await import("../src/db.js");
    const { migrate } = await import("../scripts/migrate.js");
    const { seed } = await import("../scripts/seed.js");
    const { createApp } = await import("../src/app.js");
    const { config } = await import("../src/config.js");
    const { encrypt, passwordHash } = await import("../src/security.js");
    const { validateEntity } = await import("../src/modules.js");
    const app = createApp();
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      const data = options.body.get("data");
      const widget = url === "https://epoint.az/api/1/token/widget";
      if (!widget) assert.equal(url, "https://epoint.az/api/1/request");
      assert.equal(options.body.get("signature"), sign(data));
      requests.push(JSON.parse(Buffer.from(data, "base64")));
      if (widget) return Response.json({status:"success", widget_url:"https://epoint.az/api/1/token/widget/example"});
      return Response.json({
        status: "success",
        transaction: "te_" + requests.length,
        redirect_url: "https://bank.example.test/pay/" + requests.length,
      });
    });
    try {
      assert.equal(new URL(pool.options.connectionString).href, target.href);
      await migrate();
      await seed();
      await pool.query(
        "UPDATE company_legal_settings SET enforcement_enabled=false WHERE id=true",
      );
      await pool.query(
        `UPDATE entities SET data=data||'{"manualPayments":false,"maintenance":false}'::jsonb WHERE collection='settings' AND id='main'`,
      );
      await pool.query(
        `INSERT INTO entities(collection,id,data) VALUES('categories','epoint-qa',$1)`,
        [{ name: "Epoint QA", active: true }],
      );
      await pool.query(
        `INSERT INTO entities(collection,id,data) VALUES('products','epoint-product',$1)`,
        [
          validateEntity("products", {
            name: "QA code",
            categoryId: "epoint-qa",
            price: 10.45,
            oldPrice: 10.45,
            costPrice: 4,
            delivery: "automatic",
            stock: 0,
            active: true,
            playerIdRequirement: "none",
          }),
        ],
      );
      for (let i = 0; i < 2; i++)
        await pool.query(
          "INSERT INTO inventory_codes(product_id,ciphertext,fingerprint) VALUES('epoint-product',$1,$2)",
          [encrypt("CODE-" + i), randomUUID()],
        );
      const email = "epoint@test.invalid",
        password = "Epoint QA " + randomUUID();
      await pool.query(
        "INSERT INTO customers(name,email,password_hash) VALUES('Epoint QA',$1,$2)",
        [email, await passwordHash(password)],
      );
      const buyer = supertest.agent(app);
      let csrf = (await buyer.get("/api/auth/csrf")).body.csrf;
      const post = (path, body) =>
        buyer
          .post("/api/" + path)
          .set("Origin", config.origin)
          .set("X-CSRF-Token", csrf)
          .send(body);
      await post("auth/customer/login", { email, password }).expect(200);
      csrf = (await buyer.get("/api/auth/customer/session")).body.csrf;
      const items = [{ id: "epoint-product", quantity: 1 }];
      const quote = async () =>
        (await post("customer/checkout/quote", { items }).expect(200)).body;
      assert.equal(
        (await quote()).paymentMethods.some((m) => m.id === "epoint" && m.available),
        false,
      );
      config.epointEnabled = true;
      assert.equal(
        (await quote()).paymentMethods.some((m) => m.id === "epoint" && m.available),
        true,
      );
      const payload = () => ({
        items,
        paymentMethod: "epoint",
        expectedTotalCents: 1066,
        idempotencyKey: randomUUID(),
      });
      await post("customer/orders", {
        ...payload(),
        expectedTotalCents: 1044,
      }).expect(409);
      const first = payload();
      const create = async (data) =>
        (await post("customer/orders", data).expect(201)).body;
      const [a, b] = await Promise.all([create(first), create(first)]);
      assert.equal(a.order.id, b.order.id);
      assert.equal(a.redirectUrl, "https://bank.example.test/pay/1");
      assert.equal(a.redirectUrl, b.redirectUrl);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].amount, 10.66);
      assert.equal(requests[0].order_id, a.order.id);
      const returnUrl = new URL("/checkout?order=" + a.order.id, config.origin)
        .href;
      assert.equal(requests[0].success_redirect_url, returnUrl);
      assert.equal(requests[0].error_redirect_url, returnUrl);
      const details = async (id) =>
        (await buyer.get("/api/customer/orders/" + id).expect(200)).body;
      const send = (data) =>
        supertest(app)
          .post("/api/payments/epoint/result")
          .type("form")
          .send(data);
      const success = {
        status: "success",
        order_id: a.order.id,
        transaction: "te_1",
        amount: "10.66",
        operation_code: "100",
      };
      await send({ ...callback(success), signature: "bad" }).expect(401);
      for (const wrong of [
        { amount: 9 },
        { currency: "USD" },
        { operation_code: "001" },
        { transaction: "wrong" },
        { amount: "10.451" },
      ])
        await send(callback({ ...success, ...wrong })).expect(422);
      assert.equal((await details(a.order.id)).payment_status, "unpaid");
      config.epointWidgetEnabled = true;
      const widgetMethod = (await quote()).paymentMethods.find(m => m.id === "epoint_widget");
      assert.equal(widgetMethod.totalCents, 1066);
      const widgetOrder = {...payload(), paymentMethod: widgetMethod.id};
      const second = await create(widgetOrder);
      assert.equal((await create(widgetOrder)).order.id, second.order.id);
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1], {public_key:"test-merchant", order_id:second.order.id, amount:10.66, description:"DIGIONE DGN-" + second.order.number});
      assert.equal((await details(second.order.id)).widgetUrl, "https://epoint.az/api/1/token/widget/example");
      await send(callback({...success, order_id:second.order.id, amount:1})).expect(422);
      config.epointEnabled = false;
      await Promise.all([
        send(callback(success)).expect(200),
        send(callback(success)).expect(200),
      ]);
      await send(callback({ ...success, status: "failed" })).expect(200);
      const paid = await details(a.order.id);
      assert.equal(paid.status, "completed");
      assert.equal(paid.codes.length, 1);
      const failed = callback({
        ...success,
        order_id: second.order.id,
        status: "failed",
        transaction: "te_2",
      });
      await send(failed).expect(200);
      await send(failed).expect(200);
      assert.equal((await details(second.order.id)).payment_status, "failed");
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM payments WHERE provider='epoint'",
          )
        ).rows[0].n,
        1,
      );
      assert.deepEqual(
        (
          await pool.query(
            "SELECT state FROM inventory_codes WHERE product_id='epoint-product' ORDER BY state",
          )
        ).rows.map((r) => r.state),
        ["available", "delivered"],
      );
      config.epointEnabled = true;
      const third = await create({...widgetOrder, idempotencyKey:randomUUID()});
      const widgetSuccess = callback({...success, order_id:third.order.id, transaction:"widget_paid"});
      await Promise.all([send(widgetSuccess).expect(200), send(widgetSuccess).expect(200)]);
      const receipt = await details(third.order.id);
      assert.equal(receipt.status, "completed");
      assert.equal(receipt.codes.length, 1);
      assert.equal(receipt.widgetUrl, undefined);
      await send(callback({...success, order_id:third.order.id, transaction:"wrong"})).expect(422);
    } finally {
      await pool.end();
    }
  },
);
