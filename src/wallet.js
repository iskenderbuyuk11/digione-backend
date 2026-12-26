import { pool, fail, audit, notification } from "./db.js";

export const WALLET_MAX_CENTS = 2147483647;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const money = (n) => (Number(n) / 100).toFixed(2) + " AZN";
export const walletAmount = async (customerId, client = pool) =>
  Number(
    (
      await client.query(
        "SELECT coalesce(sum(amount_cents),0) AS amount FROM customer_wallet_ledger WHERE customer_id=$1",
        [customerId],
      )
    ).rows[0].amount,
  );

async function lockCustomer(client, customerId, activeOnly = false) {
  const customer = (
    await client.query(
      "SELECT id,name,active FROM customers WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",
      [customerId],
    )
  ).rows[0];
  if (!customer) fail(404, "Müştəri tapılmadı.");
  if (activeOnly && !customer.active) fail(403, "Hesab aktiv deyil.");
  return customer;
}

export function walletDelta(before, action, amount) {
  if (
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    amount > WALLET_MAX_CENTS ||
    !["add", "subtract", "set"].includes(action)
  )
    fail(422, "Məbləğ və əməliyyat növü düzgün deyil.");
  const delta =
    action === "add"
      ? amount
      : action === "subtract"
        ? -amount
        : amount - before;
  if (!delta) fail(422, "Balans dəyişməyib.");
  if (before + delta < 0) fail(409, "Balans mənfi ola bilməz.");
  if (before + delta > WALLET_MAX_CENTS || Math.abs(delta) > WALLET_MAX_CENTS)
    fail(422, "Balans limiti aşılıb.");
  return delta;
}

async function append(
  client,
  {
    customerId,
    delta,
    type,
    reason,
    source,
    orderId = null,
    adminId = null,
    adminReason = null,
  },
) {
  return (
    await client.query(
      `INSERT INTO customer_wallet_ledger(customer_id,amount_cents,reason,source_key,operation_type,order_id,admin_id,admin_reason)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [customerId, delta, reason, source, type, orderId, adminId, adminReason],
    )
  ).rows[0];
}

export async function adminAdjustWallet(client, customerId, input, actor) {
  if (
    !uuid.test(customerId) ||
    !uuid.test(input?.requestId || "") ||
    !actor?.id
  )
    fail(422, "Əməliyyat məlumatı etibarlı deyil.");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 3 || reason.length > 1000)
    fail(422, "Əməliyyatın səbəbini qeyd edin (3–1000 simvol).");
  const customer = await lockCustomer(client, customerId);
  const source = `wallet-admin:${actor.id}:${input.requestId}`;
  const previous = (
    await client.query(
      "SELECT * FROM customer_wallet_ledger WHERE source_key=$1",
      [source],
    )
  ).rows[0];
  if (previous) {
    const oldAmount =
      input.action === "set"
        ? Number(previous.balance_after_cents)
        : Math.abs(previous.amount_cents);
    if (
      previous.customer_id !== customerId ||
      previous.operation_type !== `admin_${input.action}` ||
      oldAmount !== input.amountCents ||
      previous.admin_reason !== reason ||
      Number(previous.balance_before_cents) !== input.expectedBalanceCents
    )
      fail(409, "Əməliyyat açarı başqa əməliyyat üçün istifadə edilib.");
    return previous;
  }
  const before = await walletAmount(customerId, client);
  if (input.expectedBalanceCents !== before)
    fail(409, "Balans dəyişib. Pəncərəni yenidən açıb məbləği yoxlayın.");
  const delta = walletDelta(before, input.action, input.amountCents);
  const row = await append(client, {
    customerId,
    delta,
    type: `admin_${input.action}`,
    reason:
      delta > 0 ? "Balansa vəsait əlavə edildi" : "Balansdan vəsait çıxıldı",
    source,
    adminId: actor.id,
    adminReason: reason,
  });
  await notification(client, {
    customerId,
    kind: "payment",
    title: row.reason,
    message: `${delta > 0 ? "+" : "−"}${money(Math.abs(delta))} · Cari balans: ${money(row.balance_after_cents)}`,
  });
  await audit(client, actor, "wallet_adjusted", "customers", customerId, {
    operationId: row.id,
    action: input.action,
    before,
    delta,
    after: Number(row.balance_after_cents),
    reason,
  });
  await client.query(
    `INSERT INTO telegram_outbox(event_key,bot,event_type,payload)
    SELECT $1,'orders','statusChange',$2::jsonb FROM extension_settings WHERE section='telegram-orders' AND data->>'enabled'='true' AND data->>'statusChange'='true'
    ON CONFLICT(event_key) DO NOTHING`,
    [
      `wallet:${row.id}`,
      JSON.stringify({
        walletOperationId: row.id,
        customerName: customer.name,
        customerId,
        delta,
        after: Number(row.balance_after_cents),
      }),
    ],
  );
  return row;
}

export async function debitWallet(client, order) {
  if (
    order.payment_method !== "wallet" ||
    order.currency !== "AZN" ||
    !Number.isSafeInteger(order.total_cents) ||
    order.total_cents <= 0 ||
    order.total_cents > WALLET_MAX_CENTS
  )
    fail(422, "Balans ödənişi məbləği etibarlı deyil.");
  await lockCustomer(client, order.customer_id, true);
  const before = await walletAmount(order.customer_id, client);
  if (before < order.total_cents)
    fail(
      409,
      `Balans kifayət etmir. Çatışmayan məbləğ: ${money(order.total_cents - before)}.`,
    );
  const row = await append(client, {
    customerId: order.customer_id,
    delta: -order.total_cents,
    type: "order_payment",
    reason: "Balansla sifariş ödənişi",
    source: `wallet-payment:${order.id}`,
    orderId: order.id,
  });
  await notification(client, {
    customerId: order.customer_id,
    kind: "payment",
    title: "Ödəniş uğurludur",
    message: `DGN-${order.number}: −${money(order.total_cents)} · Qalıq: ${money(row.balance_after_cents)}`,
  });
  return row;
}

export async function refundWallet(client, order, actor, reason) {
  await lockCustomer(client, order.customer_id);
  const debit = (
    await client.query(
      "SELECT amount_cents,customer_id FROM customer_wallet_ledger WHERE order_id=$1 AND operation_type='order_payment'",
      [order.id],
    )
  ).rows[0];
  if (
    !debit ||
    debit.customer_id !== order.customer_id ||
    debit.amount_cents !== -order.total_cents
  )
    fail(409, "Sifarişin balans ödənişi təsdiqlənmədi.");
  const before = await walletAmount(order.customer_id, client);
  if (before + order.total_cents > WALLET_MAX_CENTS)
    fail(409, "Geri ödəniş balans limitini aşır.");
  const row = await append(client, {
    customerId: order.customer_id,
    delta: order.total_cents,
    type: "order_refund",
    reason: "Sifariş məbləği balansa qaytarıldı",
    source: `wallet-refund:${order.id}`,
    orderId: order.id,
    adminId: actor?.id,
    adminReason: reason,
  });
  await notification(client, {
    customerId: order.customer_id,
    kind: "payment",
    title: row.reason,
    message: `DGN-${order.number}: +${money(order.total_cents)} · Qalıq: ${money(row.balance_after_cents)}`,
  });
  return row;
}

export async function walletHistory(
  customerId,
  internal = false,
  client = pool,
) {
  return (
    await client.query(
      `SELECT l.id,l.operation_type,l.amount_cents,l.balance_before_cents,l.balance_after_cents,l.order_id,o.number AS order_number,l.created_at,
      ${internal ? "l.reason,l.admin_reason,l.admin_id,a.name AS admin_name" : "CASE WHEN l.operation_type='legacy' THEN 'Balans əməliyyatı' ELSE l.reason END AS reason,t.id AS topup_id,t.fee_cents,t.status"}
      FROM customer_wallet_ledger l LEFT JOIN orders o ON o.id=l.order_id ${internal ? "LEFT JOIN administrators a ON a.id=l.admin_id" : "LEFT JOIN wallet_topups t ON t.id=l.topup_id AND t.customer_id=l.customer_id"}
      WHERE l.customer_id=$1 ORDER BY l.created_at DESC,l.id DESC LIMIT 100`,
      [customerId],
    )
  ).rows;
}
