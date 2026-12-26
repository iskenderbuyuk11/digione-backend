import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";
import { fail } from "./db.js";

export function epointAvailable() {
  return Boolean(
    config.epointEnabled && config.epointPublicKey && config.epointPrivateKey,
  );
}

// Epoint's wire format uses the raw digest, encoded once as Base64.
function signature(data) {
  return createHash("sha1")
    .update(config.epointPrivateKey)
    .update(data)
    .update(config.epointPrivateKey)
    .digest("base64");
}

const referencePattern = /^[a-zA-Z0-9_-]{1,128}$/;

export async function requestEpoint(order, {topup=false}={}) {
  if (!epointAvailable() || order.currency !== "AZN")
    fail(503, "Epoint aktiv deyil.");
  const url = new URL(topup ? "/balance" : "/checkout", config.origin);
  url.searchParams.set(topup ? "topup" : "order", order.id);
  const payload = {
    public_key: config.epointPublicKey,
    order_id: order.id,
    description: topup ? "DIGIONE balans artırılması" : "DIGIONE DGN-" + order.number,
    amount: order.total_cents / 100,
    currency: "AZN",
    language: "az",
    success_redirect_url: url.href,
    error_redirect_url: url.href,
  };
  const data = Buffer.from(JSON.stringify(payload)).toString("base64");
  const response = await fetch("https://epoint.az/api/1/request", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(7500),
    body: new URLSearchParams({ data, signature: signature(data) }),
  });
  if (!response.ok) fail(502, "Epoint sorğusu alınmadı.");
  const result = await response.json();
  if (
    result.status !== "success" ||
    typeof result.transaction !== "string" ||
    !referencePattern.test(result.transaction)
  )
    fail(502, "Epoint əməliyyatı yaradılmadı.");
  const bank = new URL(result.redirect_url);
  if (bank.protocol !== "https:" || bank.username || bank.password)
    fail(502, "Bankın ödəniş ünvanı etibarsızdır.");
  return { reference: result.transaction, redirect: bank.href };
}

export function readEpointResult(body) {
  // Continue accepting in-flight payments when new checkouts are disabled.
  if (!config.epointPrivateKey) fail(503, "Epoint açarı yoxdur.");
  const { data, signature: supplied } = body || {};
  if (
    typeof data !== "string" ||
    data.length > 65536 ||
    !/^[A-Za-z0-9+/]+=*$/.test(data) ||
    typeof supplied !== "string" ||
    Buffer.byteLength(supplied) !== 28 ||
    !timingSafeEqual(Buffer.from(signature(data)), Buffer.from(supplied))
  )
    fail(401, "Epoint imzası etibarsızdır.");
  let value;
  try {
    value = JSON.parse(Buffer.from(data, "base64").toString("utf8"));
  } catch {
    fail(422, "Epoint məlumatı oxunmadı.");
  }
  const invalid = () => fail(422, "Epoint əməliyyatı etibarsızdır.");
  if (
    typeof value?.order_id !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.order_id) ||
    typeof value.transaction !== "string" ||
    !referencePattern.test(value.transaction) ||
    !["success", "failed", "error"].includes(value.status) ||
    !["100", 100].includes(value.operation_code) ||
    (value.currency != null && !["AZN", "944", 944].includes(value.currency)) ||
    (value.public_key != null && value.public_key !== config.epointPublicKey) ||
    !["number", "string"].includes(typeof value.amount)
  )
    invalid();
  const amount = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value.amount));
  if (!amount) invalid();
  const cents =
    Number(amount[1]) * 100 + Number((amount[2] || "").padEnd(2, "0"));
  if (cents <= 0) invalid();
  return {
    orderId: value.order_id,
    reference: value.transaction,
    amount: cents,
    success: value.status === "success",
  };
}
