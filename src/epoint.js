import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";
import { fail } from "./db.js";

export function epointAvailable() {
  return Boolean(
    config.epointEnabled && config.epointPublicKey && config.epointPrivateKey,
  );
}

export function epointWidgetAvailable() {
  return config.epointWidgetEnabled && epointAvailable();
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

export async function requestEpoint(order, {topup=false, widget=false}={}) {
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
  const widgetPayload = {
    public_key: payload.public_key, amount: payload.amount,
    order_id: payload.order_id, description: payload.description,
  };
  const data = Buffer.from(JSON.stringify(widget ? widgetPayload : payload)).toString("base64");
  const response = await fetch(widget ? "https://epoint.az/api/1/token/widget" : "https://epoint.az/api/1/request", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(7500),
    body: new URLSearchParams({ data, signature: signature(data) }),
  });
  if (!response.ok) fail(502, "Epoint sorğusu alınmadı.");
  const result = await response.json();
  if (widget) {
    const url = new URL(result.widget_url);
    if (result.status !== "success" || url.origin !== "https://epoint.az" ||
        url.username || url.password || !url.pathname.startsWith("/api/1/token/widget/"))
      fail(502, "Epoint ödəniş pəncərəsi yaradıla bilmədi.");
    return { reference: null, redirect: url.href };
  }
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

// Only expose known explanations or a short response code, never raw bank messages.
function declineReason({message, code}) {
  const text = typeof message === "string" ? message.slice(0, 512) : "";
  const reasons = [
    [/insufficient (funds|balance)|not enough (funds|money)|kifayət qədər vəsait yoxdur|vəsait çatışmır|недостаточно средств/i, "Kartda ödəniş üçün kifayət qədər vəsait yoxdur."],
    [/expired card|card (has )?expired|kartın (istifadə )?müddəti bitib|ист[её]к срок действия/i, "Kartın istifadə müddəti bitib."],
    [/cancelled by (the )?(user|customer|cardholder)|user cancel|müştəri tərəfindən ləğv|istifadəçi tərəfindən ləğv/i, "Ödəniş istifadəçi tərəfindən ləğv edilib."],
    [/exceed(s|ed)?.{0,32}limit|limit exceeded|limit(i)? aşılıb/i, "Kart üzrə əməliyyat limiti aşılıb."],
    [/authentication failed|3d[- ]?s(ecure)?.{0,25}(fail|error)|autentifikasiya uğursuz/i, "Bankın təhlükəsizlik yoxlaması uğurla tamamlanmayıb."],
    [/incorrect (cvc|cvv)|invalid (cvc|cvv)/i, "Kartın təhlükəsizlik kodu düzgün daxil edilməyib."],
    [/timed? out|timeout|vaxtı bitib/i, "Əməliyyat üçün ayrılan vaxt bitib."],
    [/declined by (the )?(issuer|bank)|do not hono[u]?r|bank tərəfindən rədd/i, "Kartı verən bank ödənişi qəbul etməyib."],
  ];
  const reason = reasons.find(([pattern]) => pattern.test(text))?.[1];
  if (reason) return reason;
  const bankCode = /^(?!0+$)\d{1,6}$/.test(String(code)) ? ` Bankın cavab kodu ${code}.` : "";
  return "Bank imtinanın konkret səbəbini bildirməyib." + bankCode;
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
    failureReason: value.status === "success" ? null : declineReason(value),
  };
}
