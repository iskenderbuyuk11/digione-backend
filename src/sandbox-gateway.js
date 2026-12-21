import crypto from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { config } from "./config.js";
import { pool, transaction, fail, audit } from "./db.js";
import {
  confirmPayment,
  fulfill,
  changeOrder,
  refundPayment,
} from "./commerce.js";
import { customerOnly, equal } from "./security.js";
import { changed } from "./events.js";
import { PaymentProvider } from "./payment-provider.js";

const provider = "digione_sandbox";
const actor = { id: null, name: "DIGIONE Sandbox" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const scenarios = Object.freeze([
  "success",
  "declined",
  "insufficient",
  "invalidCard",
  "secureFailure",
  "pending",
  "delayed",
  "cancelled",
  "expired",
  "replay",
  "delayedWebhook",
  "invalidSignature",
  "providerError",
  "unavailable",
  "stockShortage",
]);
const refunds = ["fullRefund", "partialRefund"];
const assertMode = () => {
  if (!config.sandbox)
    fail(404, "Sandbox yalnız ayrıca test mühitində işləyir.");
};
export async function verifyDatabaseEnvironment(db = pool) {
  const row = (
    await db.query(
      "SELECT mode, current_database() AS name FROM deployment_environment WHERE singleton",
    )
  ).rows[0];
  if (
    !row ||
    row.mode !== (config.sandbox ? "sandbox" : "live") ||
    config.sandbox !== /_sandbox$/i.test(row.name)
  )
    throw new Error("Database deployment environment mismatch.");
}
const limit = rateLimit({ windowMs: 60000, limit: 60, legacyHeaders: false });
const accessLimit = rateLimit({
  windowMs: 60000,
  limit: 20,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
});
export function sandboxGate(req, res, next) {
  if (!config.sandbox) return next();
  if (
    req.path === "/__digione_sandbox/telegram" &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)
  )
    return next();
  if (
    config.sandboxOverlay &&
    !(
      ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
        req.socket.remoteAddress,
      ) &&
      config.sandboxOverlayKey.length >= 64 &&
      equal(req.get("x-digione-overlay-key"), config.sandboxOverlayKey)
    )
  )
    return res.status(403).end();
  res.set({
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  });
  if (
    req.hostname !== new URL(config.origin).hostname ||
    (config.production && !req.secure)
  )
    return res.status(421).end();
  const expected =
    "Basic " +
    Buffer.from("sandbox:" + config.sandboxAccessSecret).toString("base64");
  if (
    config.sandboxAccessSecret.length >= 48 &&
    equal(req.get("authorization"), expected)
  )
    return next();
  return accessLimit(req, res, () =>
    res
      .set("WWW-Authenticate", 'Basic realm="DIGIONE Sandbox"')
      .status(401)
      .send("Staff sandbox access required."),
  );
}
export async function gatewayEnabled(client = pool) {
  return (
    config.sandbox &&
    (
      await client.query(
        "SELECT enabled FROM sandbox_gateway_config WHERE singleton",
      )
    ).rows[0]?.enabled === true
  );
}
async function trace(
  client,
  id,
  step,
  status,
  service,
  detail = "",
  start = Date.now(),
) {
  await client.query(
    "INSERT INTO sandbox_gateway_trace(session_id,step,status,service,duration_ms,detail) VALUES($1,$2,$3,$4,$5,$6)",
    [
      id,
      step,
      status,
      service,
      Math.max(0, Date.now() - start),
      String(detail).slice(0, 500),
    ],
  );
}
export async function traceOrder(
  client,
  orderId,
  step,
  status,
  service,
  detail = "",
  start = Date.now(),
) {
  if (!config.sandbox) return;
  const s = (
    await client.query(
      "SELECT id FROM sandbox_gateway_sessions WHERE order_id=$1",
      [orderId],
    )
  ).rows[0];
  if (s) await trace(client, s.id, step, status, service, detail, start);
}
export async function createGatewaySession(client, order) {
  assertMode();
  if (order.payment_method !== "sandbox")
    fail(403, "Invalid payment environment.");
  if (!(await gatewayEnabled(client))) fail(503, "Sandbox deaktivdir.");
  const s = (
    await client.query(
      "INSERT INTO sandbox_gateway_sessions(order_id,amount_cents,currency) VALUES($1,$2,$3) ON CONFLICT(order_id) DO NOTHING RETURNING *",
      [order.id, order.total_cents, order.currency],
    )
  ).rows[0];
  if (s) {
    await trace(
      client,
      s.id,
      "order_created",
      "ok",
      "commerce.createOrder",
      "Shared checkout committed with stock reservation.",
    );
    await trace(client, s.id, "session_created", "ok", "DIGIONE Sandbox");
  }
  return s;
}
// Provider contract: session creation, status, authenticated asynchronous event, settlement.
export class SandboxPaymentProvider extends PaymentProvider {
  constructor() {
    super(provider, () => (config.sandbox ? config.webhookSecret : null));
  }
  createSession = createGatewaySession;
  async status(orderId, customerId, client = pool) {
    assertMode();
    if (!UUID.test(orderId)) fail(404, "Sifariş tapılmadı.");
    const s = (
      await client.query(
        "SELECT s.*,o.number,o.status AS order_status,o.payment_status FROM sandbox_gateway_sessions s JOIN orders o ON o.id=s.order_id WHERE o.id=$1 AND o.customer_id=$2",
        [orderId, customerId],
      )
    ).rows[0];
    if (!s) fail(404, "Ödəniş sessiyası tapılmadı.");
    await client.query(
      "INSERT INTO sandbox_gateway_trace(session_id,step,status,service,detail) SELECT $1,'payment_page_access','ok','sandbox.provider','Authenticated session status accessed' WHERE NOT EXISTS(SELECT 1 FROM sandbox_gateway_trace WHERE session_id=$1 AND step='payment_page_access')",
      [s.id],
    );
    const policy = (
      await client.query(
        "SELECT enabled,scenario,delay_seconds FROM sandbox_gateway_config WHERE singleton",
      )
    ).rows[0];
    return {
      ...s,
      enabled: policy.enabled,
      defaultScenario: policy.scenario,
      canResolvePending:
        s.status === "pending" &&
        s.scenario === "pending" &&
        !(
          await client.query(
            "SELECT 1 FROM sandbox_gateway_events WHERE session_id=$1 AND status='queued' LIMIT 1",
            [s.id],
          )
        ).rowCount,
      scenarios,
    };
  }
}
export const sandboxProvider = new SandboxPaymentProvider();

async function queueEvent(client, s, scenario, delay = 0) {
  const id = crypto.randomUUID();
  const status = refunds.includes(scenario)
    ? scenario
    : [
          "success",
          "replay",
          "delayed",
          "delayedWebhook",
          "invalidSignature",
          "stockShortage",
        ].includes(scenario)
      ? "paid"
      : scenario;
  const body = JSON.stringify({
    eventId: id,
    sessionId: s.id,
    orderId: s.order_id,
    transactionId: s.transaction_id,
    amountCents: s.amount_cents,
    currency: s.currency,
    status,
    scenario,
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature =
    scenario === "invalidSignature"
      ? "0".repeat(64)
      : sandboxProvider.sign(body, timestamp);
  await client.query(
    "INSERT INTO sandbox_gateway_events(id,session_id,payload,signed_at,signature,due_at) VALUES($1,$2,$3,$4,$5,now()+$6*interval '1 second')",
    [id, s.id, body, timestamp, signature, delay],
  );
  await trace(
    client,
    s.id,
    "webhook_queued",
    "pending",
    "sandbox.provider",
    scenario,
  );
  return id;
}
export async function submitGateway(orderId, customerId, input) {
  assertMode();
  if (!UUID.test(orderId)) fail(404, "Sifariş tapılmadı.");
  if (
    !input ||
    Object.keys(input).some(
      (k) => !["scenario", "testCard", "secureConfirmed"].includes(k),
    ) ||
    input.testCard !== "synthetic_visa" ||
    input.secureConfirmed !== true ||
    !scenarios.includes(input.scenario)
  )
    fail(
      422,
      "Yalnız sintetik test kartı və təsdiqlənmiş simulyasiya qəbul edilir.",
    );
  const result = await transaction(async (client) => {
    const policy = (
      await client.query("SELECT * FROM sandbox_gateway_config WHERE singleton")
    ).rows[0];
    if (!policy.enabled) fail(503, "Sandbox deaktivdir.");
    const s = (
      await client.query(
        "SELECT s.*,o.status AS order_status,o.payment_status FROM sandbox_gateway_sessions s JOIN orders o ON o.id=s.order_id WHERE s.order_id=$1 AND o.customer_id=$2 FOR UPDATE OF s",
        [orderId, customerId],
      )
    ).rows[0];
    if (!s) fail(404, "Ödəniş sessiyası tapılmadı.");
    const resolving =
      s.status === "pending" &&
      s.scenario === "pending" &&
      ["success", "declined", "cancelled", "expired"].includes(input.scenario);
    if (
      (!resolving && s.status !== "created") ||
      s.order_status !== "pending" ||
      s.payment_status !== "unpaid" ||
      new Date(s.expires_at) <= new Date()
    )
      return { status: s.status };
    const scenario = input.scenario;
    if (resolving) {
      if (
        (
          await client.query(
            "SELECT 1 FROM sandbox_gateway_events WHERE session_id=$1 AND status='queued' LIMIT 1",
            [s.id],
          )
        ).rowCount
      )
        return { status: "pending" };
      await trace(
        client,
        s.id,
        "pending_resolved",
        "ok",
        "sandbox.provider",
        scenario,
      );
    } else {
      await trace(
        client,
        s.id,
        "synthetic_card",
        "ok",
        "sandbox.provider",
        "No card data transmitted.",
      );
      await trace(
        client,
        s.id,
        "3ds_challenge",
        scenario === "secureFailure" ? "failed" : "ok",
        "sandbox.provider",
        scenario === "secureFailure"
          ? "Synthetic 3DS failure."
          : "Synthetic challenge confirmed.",
      );
    }
    if (["providerError", "unavailable"].includes(scenario)) {
      await trace(
        client,
        s.id,
        "provider_request",
        "failed",
        "sandbox.provider",
        scenario,
      );
      return { error: scenario };
    }
    const delay = ["delayed", "delayedWebhook"].includes(scenario)
      ? policy.delay_seconds
      : 0;
    await client.query(
      "UPDATE sandbox_gateway_sessions SET status='pending',scenario=$2,updated_at=now() WHERE id=$1",
      [s.id, scenario],
    );
    await queueEvent(client, s, scenario, delay);
    return { status: "pending" };
  });
  if (result.error)
    fail(
      result.error === "unavailable" ? 503 : 502,
      "Simulyasiya: " + result.error,
    );
  return result;
}
async function settleEvent(id, external = null) {
  assertMode();
  const result = await transaction(async (client) => {
    const start = Date.now();
    const e = (
      await client.query(
        "SELECT * FROM sandbox_gateway_events WHERE id=$1 FOR UPDATE",
        [id],
      )
    ).rows[0];
    if (!e) fail(404, "Webhook hadisəsi tapılmadı.");
    const s = (
      await client.query(
        "SELECT * FROM sandbox_gateway_sessions WHERE id=$1 FOR UPDATE",
        [e.session_id],
      )
    ).rows[0];
    if (
      external &&
      (external.payload !== e.payload ||
        Number(external.timestamp) !== Number(e.signed_at) ||
        !equal(external.signature, e.signature))
    )
      fail(401, "Webhook payload mismatch.");
    if (e.status === "processed") {
      await trace(
        client,
        s.id,
        "webhook_replay",
        "skipped",
        "sandbox.webhook",
        "Already processed",
        start,
      );
      return { duplicate: true };
    }
    if (e.status === "rejected") return { rejected: true };
    if (new Date(e.due_at) > new Date()) return { pending: true };
    await trace(
      client,
      s.id,
      "webhook_received",
      "ok",
      "sandbox.webhook",
      "",
      start,
    );
    const b = JSON.parse(e.payload);
    if (
      !sandboxProvider.verify(e.payload, e.signed_at, e.signature) ||
      b.eventId !== e.id ||
      b.sessionId !== s.id ||
      b.orderId !== s.order_id ||
      b.transactionId !== s.transaction_id ||
      b.amountCents !== s.amount_cents ||
      b.currency !== s.currency
    ) {
      await client.query(
        "UPDATE sandbox_gateway_events SET status='rejected',attempts=attempts+1,last_error='invalid_signature_or_payload',processed_at=now() WHERE id=$1",
        [id],
      );
      await trace(
        client,
        s.id,
        "webhook_signature",
        "failed",
        "sandbox.webhook",
        "Invalid signature or payload.",
        start,
      );
      return { rejected: true };
    }
    await trace(
      client,
      s.id,
      "webhook_signature",
      "ok",
      "sandbox.webhook",
      "",
      start,
    );
    const order = (
      await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [
        s.order_id,
      ])
    ).rows[0];
    if (
      !order ||
      order.payment_method !== "sandbox" ||
      order.total_cents !== s.amount_cents ||
      order.currency !== s.currency
    )
      fail(409, "Invalid test order.");
    const inserted = await client.query(
      "INSERT INTO webhook_events(provider,event_id,payload_hash) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [
        provider,
        b.eventId,
        crypto.createHash("sha256").update(e.payload).digest("hex"),
      ],
    );
    if (inserted.rowCount) {
      if (b.status === "paid") {
        if (
          order.payment_status === "unpaid" &&
          ["pending", "cancelled"].includes(order.status)
        ) {
          await confirmPayment(client, order.id, {
            provider,
            reference: s.transaction_id,
            amount: s.amount_cents,
            currency: s.currency,
          });
          await trace(
            client,
            s.id,
            "payment_confirmed",
            "ok",
            "commerce.confirmPayment",
            "",
            start,
          );
          if (b.scenario === "stockShortage") {
            // Explicit test-only fault injection, never available in LIVE.
            await client.query(
              "UPDATE inventory_codes SET state='revoked',order_id=NULL,reserved_until=NULL WHERE state IN ('available','reserved') AND (order_id=$1 OR (state='available' AND (product_id,variant_sku) IN (SELECT product_id,variant_sku FROM order_items WHERE order_id=$1 AND delivery='automatic')))",
              [order.id],
            );
            await trace(
              client,
              s.id,
              "test_stock_fault",
              "ok",
              "sandbox.scenario",
              "Test inventory only",
            );
          }
          await client.query(
            "UPDATE sandbox_gateway_sessions SET status='paid',updated_at=now() WHERE id=$1",
            [s.id],
          );
        } else if (order.payment_status !== "paid") {
          await trace(
            client,
            s.id,
            "payment_confirmed",
            "failed",
            "commerce.confirmPayment",
            "Order cancelled, expired or refunded.",
          );
        }
      } else if (b.status === "fullRefund") {
        if (order.payment_status === "paid") {
          await refundPayment(client, order.id, "sandbox-refund-" + id, actor);
          await client.query(
            "UPDATE sandbox_gateway_sessions SET status='refunded',updated_at=now() WHERE id=$1",
            [s.id],
          );
          await trace(
            client,
            s.id,
            "refund",
            "ok",
            "commerce.refundPayment",
            "",
            start,
          );
        }
      } else if (b.status === "partialRefund") {
        // Existing shared commerce supports full refunds only. Do not fake a financial operation.
        await trace(
          client,
          s.id,
          "partial_refund",
          "failed",
          "commerce.refundPayment",
          "Shared partial refund not supported; no financial state changed.",
        );
      } else if (b.status !== "pending") {
        const status = ["cancelled", "expired"].includes(b.status)
          ? "cancelled"
          : "failed";
        if (order.status === "pending" && order.payment_status === "unpaid")
          await changeOrder(
            client,
            order.id,
            status,
            "[SANDBOX] " + b.status,
            actor,
          );
        await client.query(
          "UPDATE sandbox_gateway_sessions SET status=$2,updated_at=now() WHERE id=$1",
          [
            s.id,
            b.status === "expired"
              ? "expired"
              : status === "cancelled"
                ? "cancelled"
                : "declined",
          ],
        );
        await trace(
          client,
          s.id,
          "payment_result",
          "failed",
          "sandbox.provider",
          b.status,
        );
      }
    }
    await client.query(
      "UPDATE sandbox_gateway_events SET status='processed',attempts=attempts+1,processed_at=now() WHERE id=$1",
      [id],
    );
    return {
      paid: b.status === "paid",
      replay: b.scenario === "replay",
      orderId: s.order_id,
      sessionId: s.id,
    };
  });
  if (result.paid) {
    try {
      const start = Date.now();
      await transaction(async (client) => {
        const f = await fulfill(client, result.orderId);
        await trace(
          client,
          result.sessionId,
          "fulfillment",
          f.manualRequired ? "pending" : "ok",
          "commerce.fulfill",
          f.manualRequired ? "Manual delivery required" : "",
          start,
        );
      });
    } catch (e) {
      await trace(
        pool,
        result.sessionId,
        "fulfillment",
        e.status === 409 ? "pending" : "failed",
        "commerce.fulfill",
        e.status === 409
          ? "Shared fulfillment waiting for stock or valid order."
          : "Internal error",
      );
    }
  }
  if (result.replay) await settleEvent(id);
  changed();
  return result;
}
let running = false;
export async function runGatewayJobs() {
  if (!config.sandbox || running) return;
  running = true;
  try {
    const rows = (
      await pool.query(
        "SELECT id FROM sandbox_gateway_events WHERE status='queued' AND due_at<=now() ORDER BY due_at LIMIT 30",
      )
    ).rows;
    for (const { id } of rows) {
      try {
        await settleEvent(id);
      } catch (e) {
        await pool.query(
          "UPDATE sandbox_gateway_events SET attempts=attempts+1,last_error=$2,status=CASE WHEN attempts>=7 THEN 'rejected' ELSE status END,due_at=now()+interval '5 seconds' WHERE id=$1 AND status='queued'",
          [id, e.status ? "business_conflict" : "internal_error"],
        );
      }
    }
    await pool.query(
      "UPDATE sandbox_gateway_sessions s SET status='expired',updated_at=now() FROM orders o WHERE s.order_id=o.id AND s.status IN ('created','pending') AND o.status='cancelled' AND o.payment_status='unpaid' AND s.expires_at<=now()",
    );
  } finally {
    running = false;
  }
}
export const gatewayRoutes = Router();
gatewayRoutes.post("/payments/sandbox/webhook", limit, async (req, res) => {
  assertMode();
  const timestamp = req.get("x-payment-timestamp"),
    signature = req.get("x-payment-signature"),
    payload = req.rawBody?.toString("utf8");
  if (
    !payload ||
    !/^\d{10}$/.test(timestamp || "") ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
    !sandboxProvider.verify(payload, timestamp, signature)
  )
    fail(401, "Webhook signature or timestamp invalid.");
  if (!UUID.test(req.body?.eventId || "")) fail(422, "Invalid webhook ID.");
  const result = await settleEvent(req.body.eventId, {
    timestamp,
    signature,
    payload,
  });
  res.json({ accepted: !result.rejected, ...result });
});
gatewayRoutes.get(
  "/customer/sandbox-gateway/:orderId",
  customerOnly,
  limit,
  async (req, res) => {
    res.json(await sandboxProvider.status(req.params.orderId, req.customer.id));
  },
);
gatewayRoutes.post(
  "/customer/sandbox-gateway/:orderId",
  customerOnly,
  limit,
  async (req, res) => {
    res
      .status(202)
      .json(await submitGateway(req.params.orderId, req.customer.id, req.body));
  },
);
export const sandboxAdmin = Router();
sandboxAdmin.use((req, res, next) => {
  if (req.admin?.role_id !== "super_admin")
    fail(403, "Sandbox idarəetməsi üçün Super Admin tələb olunur.");
  if (!config.sandbox) {
    if (req.method !== "GET" || req.path !== "/")
      return fail(404, "Sandbox data unavailable in LIVE.");
    let launchUrl = null;
    try {
      const u = new URL(process.env.SANDBOX_ADMIN_URL);
      if (
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        u.origin !== new URL(config.origin).origin &&
        u.pathname === "/admin" &&
        !u.search &&
        !u.hash
      )
        launchUrl = u.href;
    } catch {}
    return res.json({ mode: "live", launchUrl });
  }
  next();
});
sandboxAdmin.get("/", async (req, res) => {
  res.json({
    config: (
      await pool.query(
        "SELECT enabled,scenario,delay_seconds FROM sandbox_gateway_config WHERE singleton",
      )
    ).rows[0],
    scenarios,
    rows: (
      await pool.query(
        "SELECT s.*,o.number,o.status AS order_status,o.payment_status FROM sandbox_gateway_sessions s JOIN orders o ON o.id=s.order_id ORDER BY s.created_at DESC LIMIT 100",
      )
    ).rows,
  });
});
sandboxAdmin.post("/config", limit, async (req, res) => {
  const { enabled, scenario, delaySeconds } = req.body;
  if (
    typeof enabled !== "boolean" ||
    !scenarios.includes(scenario) ||
    !Number.isInteger(delaySeconds) ||
    delaySeconds < 0 ||
    delaySeconds > 120
  )
    fail(422, "Invalid scenario configuration.");
  await transaction(async (client) => {
    await client.query(
      "UPDATE sandbox_gateway_config SET enabled=$1,scenario=$2,delay_seconds=$3,updated_at=now() WHERE singleton",
      [enabled, scenario, delaySeconds],
    );
    await audit(
      client,
      req.admin,
      "sandbox_configuration",
      "sandbox-gateway",
      "main",
      { enabled, scenario, delaySeconds },
    );
  });
  res.json({ ok: true });
});
sandboxAdmin.get("/notifications", async (req, res) => {
  res.json({
    email: (
      await pool.query(
        "SELECT subject,status,last_error,body,created_at FROM email_outbox ORDER BY created_at DESC LIMIT 100",
      )
    ).rows,
    telegram: (
      await pool.query(
        "SELECT event_type,status,attempts,last_error,created_at FROM telegram_outbox ORDER BY id DESC LIMIT 100",
      )
    ).rows,
  });
});
sandboxAdmin.get("/:id", async (req, res) => {
  if (!UUID.test(req.params.id)) fail(404, "Not found");
  const s = (
    await pool.query(
      "SELECT s.*,o.number,o.status AS order_status,o.payment_status FROM sandbox_gateway_sessions s JOIN orders o ON o.id=s.order_id WHERE s.id=$1",
      [req.params.id],
    )
  ).rows[0];
  if (!s) fail(404, "Not found");
  const [
    traceRows,
    history,
    payments,
    events,
    stock,
    bonus,
    family,
    subscriptions,
    audits,
    telegram,
  ] = await Promise.all([
    pool.query(
      "SELECT step,status,service,duration_ms,detail,created_at FROM sandbox_gateway_trace WHERE session_id=$1 ORDER BY id",
      [s.id],
    ),
    pool.query(
      "SELECT status,note,created_at FROM order_history WHERE order_id=$1 ORDER BY id",
      [s.order_id],
    ),
    pool.query(
      "SELECT provider,reference,amount_cents,status,verified_at FROM payments WHERE order_id=$1",
      [s.order_id],
    ),
    pool.query(
      "SELECT id,status,attempts,last_error,due_at,processed_at FROM sandbox_gateway_events WHERE session_id=$1 ORDER BY created_at",
      [s.id],
    ),
    pool.query(
      "SELECT state,count(*)::int AS count FROM inventory_codes WHERE order_id=$1 GROUP BY state",
      [s.order_id],
    ),
    pool.query(
      "SELECT amount,reason,source_key,created_at FROM bonus_ledger WHERE order_id=$1",
      [s.order_id],
    ),
    pool.query(
      "SELECT amount,kind,balance_after,debt_after,created_at FROM family_bonus_ledger WHERE order_id=$1",
      [s.order_id],
    ),
    pool.query(
      "SELECT subscription_id,starts_at,ends_at,refunded_at FROM product_subscription_periods WHERE order_id=$1",
      [s.order_id],
    ),
    pool.query(
      "SELECT action,resource,created_at FROM audit_logs WHERE record_id=$1 ORDER BY created_at",
      [s.order_id],
    ),
    pool.query(
      "SELECT event_type,status,attempts,last_error,created_at FROM telegram_outbox WHERE payload->>'orderId'=$1 ORDER BY id",
      [s.order_id],
    ),
  ]);
  const expectedCodes = (
    await pool.query(
      "SELECT coalesce(sum(quantity),0)::int AS n FROM order_items WHERE order_id=$1 AND delivery='automatic'",
      [s.order_id],
    )
  ).rows[0].n;
  const delivered = stock.rows.find((x) => x.state === "delivered")?.count || 0;
  const problems = traceRows.rows
    .filter((x) => x.status === "failed")
    .map((x) => ({
      step: x.step,
      status: x.status,
      detail: x.detail,
      recommendation:
        x.step === "webhook_signature"
          ? "Review signing secret and exact payload; never bypass validation."
          : x.step === "partial_refund"
            ? "Implement an explicit shared partial-refund policy before enabling."
            : "Review the recorded scenario and shared service.",
    }));
  if (s.status === "pending")
    problems.push({
      step: "settlement",
      status: "pending",
      detail: "Payment webhook pending",
      recommendation: "Review due time, event attempts and signature.",
    });
  if (s.order_status === "completed" && delivered !== expectedCodes)
    problems.push({
      step: "delivery",
      status: "failed",
      detail: "Delivered code count mismatch",
      recommendation: "Inspect shared inventory reservation/delivery.",
    });
  if (
    s.payment_status === "paid" &&
    payments.rows.filter((p) => p.status === "paid").length !== 1
  )
    problems.push({
      step: "payment",
      status: "failed",
      detail: "Unexpected payment count",
      recommendation: "Inspect payment idempotency and order state.",
    });
  if (s.payment_status === "paid" && s.order_status !== "completed")
    problems.push({
      step: "fulfillment",
      status: "pending",
      detail: "Completion pending",
      recommendation: "Check manual delivery requirements and test stock.",
    });
  for (const e of events.rows.filter((e) => e.status === "rejected"))
    problems.push({
      step: "event",
      status: "failed",
      detail: e.last_error || "Rejected webhook",
      recommendation: "Inspect signature, attempts and trace.",
    });
  res.json({
    session: s,
    trace: traceRows.rows,
    history: history.rows,
    payments: payments.rows,
    events: events.rows,
    stock: stock.rows,
    bonus: bonus.rows,
    family: family.rows,
    subscriptions: subscriptions.rows,
    audit: audits.rows,
    telegram: telegram.rows,
    issues: problems,
    notificationMode: "sandbox-only",
  });
});
sandboxAdmin.post("/:id/event", limit, async (req, res) => {
  if (
    !UUID.test(req.params.id) ||
    !["success", "fullRefund", "partialRefund", "replay"].includes(
      req.body.scenario,
    )
  )
    fail(422, "Invalid event");
  let replayId;
  await transaction(async (client) => {
    const s = (
      await client.query(
        "SELECT * FROM sandbox_gateway_sessions WHERE id=$1 FOR UPDATE",
        [req.params.id],
      )
    ).rows[0];
    if (!s) fail(404, "Not found");
    const scenario = req.body.scenario;
    if (scenario === "replay") {
      const e = (
        await client.query(
          "SELECT id FROM sandbox_gateway_events WHERE session_id=$1 AND status='processed' ORDER BY created_at DESC LIMIT 1",
          [s.id],
        )
      ).rows[0];
      if (!e) fail(409, "No processed event");
      replayId = e.id;
    } else {
      if (
        refunds.includes(scenario)
          ? s.status !== "paid"
          : s.status !== "pending"
      )
        fail(409, "Invalid session status.");
      await queueEvent(client, s, scenario);
    }
    await audit(client, req.admin, "sandbox_event", "sandbox-gateway", s.id, {
      scenario,
    });
  });
  if (replayId) await settleEvent(replayId);
  res.status(202).json({ ok: true });
});
