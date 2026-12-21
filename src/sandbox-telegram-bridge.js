import crypto from "node:crypto";
import express from "express";
import { config } from "./config.js";
import { pool, transaction, fail, audit } from "./db.js";
import { changeOrder } from "./commerce.js";
import { equal } from "./security.js";
import { maintenanceConfig, localConnection } from "./developer-access.js";
import { changed } from "./events.js";
import { orderSummary, orderText } from "./telegram.js";

const money = (cents) => (Number(cents) / 100).toFixed(2) + " AZN";
const prefix = "[TEST]";
const commands = new Set([
  "/orders",
  "/order",
  "/accept",
  "/status",
  "/notices",
]);
const statuses = new Set([
  "preparing",
  "delivering",
  "completed",
  "cancelled",
  "failed",
]);
export function bridgeSignature(
  body,
  timestamp,
  key = config.sandboxOverlayKey,
) {
  if (key.length < 64) throw Error("Sandbox bridge not configured.");
  return crypto
    .createHmac("sha256", key)
    .update("digione-sandbox-telegram-v1\n" + timestamp + "\n" + body)
    .digest("hex");
}
export function signedBridgeRequest(body, timestamp, signature) {
  return (
    config.sandboxOverlayKey.length >= 64 &&
    /^\d{10}$/.test(String(timestamp || "")) &&
    Math.abs(Date.now() / 1000 - Number(timestamp)) <= 60 &&
    equal(signature, bridgeSignature(body, timestamp))
  );
}
const summary = (o) =>
  prefix +
  " TST-DGN-" +
  o.number +
  " · " +
  o.status +
  " · " +
  o.payment_status +
  " · " +
  money(o.total_cents);
async function orderInfo(client, number) {
  if (!/^TST-DGN-\d{1,18}$/i.test(number || "")) return null;
  const o = (
    await client.query(
      "SELECT id,number,status,payment_status,total_cents FROM orders WHERE number=$1 AND payment_method='sandbox'",
      [number.replace(/^TST-DGN-/i, "")],
    )
  ).rows[0];
  if (o)
    o.items = (
      await client.query(
        "SELECT name,quantity FROM order_items WHERE order_id=$1 ORDER BY id",
        [o.id],
      )
    ).rows;
  return o;
}
export async function executeSandboxTelegram(client, request) {
  if (!config.sandbox) fail(403, "Sandbox database required.");
  const { command, number, status, note } = request;
  if (!commands.has(command)) fail(422, "Unknown command.");
  if (command === "/orders") {
    const rows = (
      await client.query(
        "SELECT number,status,payment_status,total_cents FROM orders WHERE payment_method='sandbox' ORDER BY created_at DESC LIMIT 8",
      )
    ).rows;
    return {
      text: rows.length
        ? rows.map(summary).join("\n")
        : prefix + " Sifariş yoxdur.",
    };
  }
  if (command === "/notices") {
    // Actual sandbox order events from the existing transactional Telegram outbox.
    const since = new Date(request.since);
    if (!Number.isFinite(since.getTime())) fail(422, "Invalid date.");
    const rows = (
      await client.query(
        `SELECT t.event_key,t.event_type,t.payload->>'status' AS status,
      t.payload->>'paymentStatus' AS payment_status,o.number,o.total_cents
      FROM telegram_outbox t JOIN orders o ON o.id::text=t.payload->>'orderId'
      WHERE t.bot='orders' AND t.event_type IN ('newOrder','statusChange') AND o.payment_method='sandbox'
      AND t.created_at>=GREATEST($1::timestamptz,now()-interval '24 hours')
      ORDER BY t.id DESC LIMIT 80`,
        [since],
      )
    ).rows;
    const notices = [];
    for (const o of rows) {
      const details = await orderSummary(client, String(o.number));
      if (details)
        notices.push({
          key: o.event_key,
          eventType: o.event_type,
          text:
            prefix +
            " " +
            orderText(details, {
              status: o.status,
              paymentStatus: o.payment_status,
            }).replace(/^DIGIONE · DGN-/, "DIGIONE · TST-DGN-"),
        });
    }
    return { notices };
  }
  const o = await orderInfo(client, number);
  if (!o) return { text: prefix + " Test sifarişi tapılmadı." };
  if (command === "/order")
    return {
      text: [summary(o), ...o.items.map((i) => i.name + " × " + i.quantity)]
        .join("\n")
        .slice(0, 3000),
    };
  const next = command === "/accept" ? "preparing" : status;
  if (!statuses.has(next))
    return {
      text:
        prefix +
        " Status icazəli deyil. Ödəniş yalnız test gateway tərəfindən təsdiqlənir.",
    };
  if (next === "completed" && !String(note || "").trim())
    return { text: prefix + " Tamamlama üçün çatdırılma qeydini yaz." };
  const actor = { id: null, name: "Authorized LIVE Telegram administrator" };
  await changeOrder(
    client,
    o.id,
    next,
    String(note || "Telegram test status").slice(0, 500),
    actor,
  );
  await audit(client, actor, "sandbox_telegram_status", "orders", o.id, {
    status: next,
    staffId: request.staffId,
  });
  return { text: prefix + " TST-DGN-" + o.number + " · " + next };
}
export const sandboxTelegramInternal = express.Router();
sandboxTelegramInternal.post(
  "/",
  express.text({ type: "application/json", limit: "16kb" }),
  async (req, res) => {
    if (
      !config.sandbox ||
      !localConnection(req) ||
      !signedBridgeRequest(
        req.body,
        req.get("x-digione-bridge-time"),
        req.get("x-digione-bridge-signature"),
      )
    )
      fail(403, "Forbidden.");
    let body;
    try {
      body = JSON.parse(req.body);
    } catch {
      fail(422, "Invalid JSON.");
    }
    if (
      !/^[A-Za-z0-9:_-]{1,100}$/.test(body.requestId || "") ||
      !commands.has(body.command)
    )
      fail(422, "Invalid command.");
    if (body.command === "/notices")
      return res.json(await executeSandboxTelegram(pool, body));
    const hash = crypto.createHash("sha256").update(req.body).digest("hex");
    const result = await transaction(async (client) => {
      const inserted = await client.query(
        "INSERT INTO sandbox_telegram_bridge_calls(request_id,payload_hash) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [body.requestId, hash],
      );
      if (!inserted.rowCount) {
        const row = (
          await client.query(
            "SELECT payload_hash,response FROM sandbox_telegram_bridge_calls WHERE request_id=$1",
            [body.requestId],
          )
        ).rows[0];
        if (row?.payload_hash !== hash) fail(409, "Bridge replay mismatch.");
        return row.response;
      }
      await client.query("SAVEPOINT sandbox_command");
      let result;
      try {
        result = await executeSandboxTelegram(client, body);
        await client.query("RELEASE SAVEPOINT sandbox_command");
      } catch (e) {
        await client.query("ROLLBACK TO SAVEPOINT sandbox_command");
        await client.query("RELEASE SAVEPOINT sandbox_command");
        if (!e.status) throw e;
        result = { text: prefix + " " + e.message };
      }
      await client.query(
        "UPDATE sandbox_telegram_bridge_calls SET response=$2 WHERE request_id=$1",
        [body.requestId, result],
      );
      return result;
    });
    changed();
    res.json(result);
  },
);
export async function sandboxTelegramRequest(request, client = pool) {
  if (config.sandbox || config.sandboxOverlayKey.length < 64) return null;
  const policy = await maintenanceConfig(client);
  if (!policy.enabled || !policy.sandboxOverlay) return null;
  const body = JSON.stringify(
    request.command === "/notices"
      ? { ...request, since: policy.sandboxOverlaySince }
      : request,
  );
  const ts = Math.floor(Date.now() / 1000);
  const port = Number(process.env.SANDBOX_BRIDGE_PORT || 4174);
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    port === config.port
  )
    throw Error("Invalid test bridge port.");
  const response = await fetch(
    "http://127.0.0.1:" + port + "/__digione_sandbox/telegram",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-digione-bridge-time": String(ts),
        "x-digione-bridge-signature": bridgeSignature(body, ts),
      },
      body,
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    },
  );
  if (!response.ok) throw Error("Sandbox Telegram bridge unavailable.");
  return response.json();
}
