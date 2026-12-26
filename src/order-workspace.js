import { Router } from "express";
import { pool, transaction, audit, fail } from "./db.js";
import { can, requirePermission } from "./modules.js";
import { orderDetails, changeOrder } from "./commerce.js";
import { receiptData, receiptPdf } from "./mail-receipt.js";
import { changed } from "./events.js";

export const orderWorkspace = Router();
const read = requirePermission("orders");
const uuid = (id) =>
  typeof id === "string" &&
  /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);

export function orderFilters(query) {
  const values = [],
    clauses = [];
  const bind = (v) => "$" + values.push(v);
  const q = String(query.q || "")
    .trim()
    .slice(0, 200)
    .replace(/^#\s*/, "");
  if (q) {
    const p = bind("%" + q.replace(/[\\%_]/g, "\\$&") + "%");
    clauses.push(`(('DGN-' || o.number::text) ILIKE ${p} OR o.id::text ILIKE ${p}
      OR c.id::text ILIKE ${p} OR c.public_id::text ILIKE ${p}
      OR c.name ILIKE ${p} OR c.email ILIKE ${p})`);
  }
  for (const [key, col] of [
    ["status", "status"],
    ["paymentStatus", "payment_status"],
    ["paymentMethod", "payment_method"],
  ])
    if (query[key])
      clauses.push("o." + col + "=" + bind(String(query[key]).slice(0, 60)));
  for (const key of ["from", "to"]) {
    const day = query[key];
    if (!day) continue;
    if (
      !/^[1-9]\d{3}-\d\d-\d\d$/.test(day) ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      fail(422, "Tarixi düzgün daxil edin.");
    clauses.push(
      "o.created_at " +
        (key === "from" ? ">=" : "<") +
        " (" +
        bind(day) +
        "::date" +
        (key === "to" ? " + 1" : "") +
        ")::timestamp AT TIME ZONE 'Asia/Baku'",
    );
  }
  if (query.from && query.to && query.from > query.to)
    fail(422, "Başlanğıc tarixi bitmə tarixindən gec ola bilməz.");
  return { where: clauses.join(" AND ") || "TRUE", values };
}

orderWorkspace.get("/", read, async (req, res) => {
  const { where, values } = orderFilters(req.query);
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1));
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit) || 20));
  const sort =
    new Map([
      ["oldest", "o.created_at ASC"],
      ["high", "o.total_cents DESC"],
      ["low", "o.total_cents ASC"],
    ]).get(req.query.sort) || "o.created_at DESC";
  // Explicit unpaid filter lets staff verify manual transfers outside the sales list.
  const source = req.query.paymentStatus === "unpaid"
    ? " FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.payment_method='manual' AND o.status='pending' AND " + where
    : " FROM confirmed_orders o JOIN customers c ON c.id=o.customer_id WHERE " + where;
  const [rows, summary] = await Promise.all([
    pool.query(
      `SELECT o.id,o.number,o.payment_method,o.payment_status,o.status,o.total_cents,o.created_at,o.customer_id,
      c.name customer_name,c.email customer_email,c.public_id,
      (SELECT name FROM order_items i WHERE i.order_id=o.id ORDER BY i.id LIMIT 1) product,
      (SELECT sum(quantity)::int FROM order_items i WHERE i.order_id=o.id) quantity
      ${source} ORDER BY ${sort},o.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, (page - 1) * limit],
    ),
    pool.query(
      `SELECT count(*)::int total, count(*) FILTER(WHERE o.status='pending')::int pending,
      count(*) FILTER(WHERE o.status IN ('payment_confirmed','preparing','delivering'))::int processing,
      COALESCE(sum(o.total_cents) FILTER(WHERE o.payment_status='paid'),0) paid ${source}`,
      values,
    ),
  ]);
  res.json({
    items: rows.rows,
    page,
    limit,
    total: summary.rows[0].total,
    summary: summary.rows[0],
  });
});

orderWorkspace.post(
  "/bulk",
  read,
  requirePermission("orders", "update"),
  async (req, res) => {
    const { ids, status, confirmed } = req.body;
    if (
      confirmed !== true ||
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 100 ||
      !ids.every(uuid) ||
      !["preparing", "delivering", "cancelled"].includes(status)
    )
      fail(422, "Seçimi və əməliyyatı təsdiqləyin.");
    const count = await transaction(async (client) => {
      const locked = await client.query(
        "SELECT id,note,status FROM confirmed_orders WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [ids],
      );
      if (locked.rowCount !== ids.length)
        fail(409, "Seçilmiş sifarişlər dəyişib. Siyahını yeniləyin.");
      for (const row of locked.rows) {
        if (row.status === status)
          fail(409, "Seçimdə artıq bu statusda olan sifariş var.");
        await changeOrder(client, row.id, status, row.note, req.admin);
      }
      return locked.rowCount;
    });
    changed();
    res.json({ count });
  },
);

orderWorkspace.param("id", (req, res, next, id) => {
  if (!uuid(id)) fail(404, "Sifariş tapılmadı.");
  next();
});
orderWorkspace.get("/:id/receipt.pdf", read, async (req, res) => {
  const { id } = req.params;
  const owner = (
    await pool.query("SELECT customer_id FROM confirmed_orders WHERE id=$1", [id])
  ).rows[0];
  if (!owner) fail(404, "Sifariş tapılmadı.");
  const receipt = await receiptData(id, owner.customer_id);
  if (!["paid", "refunded"].includes(receipt.payment_status))
    fail(409, "Qəbz ödənişdən sonra hazır olur.");
  const pdf = await receiptPdf(receipt);
  const download = req.query.download === "1";
  await audit(pool, req.admin, "receipt_viewed", "orders", id, { download });
  res
    .set("Cache-Control", "private, no-store")
    .set(
      "Content-Disposition",
      (download ? "attachment" : "inline") +
        '; filename="' +
        receipt.label +
        '.pdf"',
    )
    .type("application/pdf")
    .send(pdf);
});

orderWorkspace.get("/:id", read, async (req, res) => {
  const { id } = req.params;
  const order = await orderDetails(id);
  if (!order.paid_at && order.payment_method !== "manual") fail(404, "Sifariş tapılmadı.");
  const [info, products, payments, mails] = await Promise.all([
    pool.query(
      `SELECT c.public_id,
        (SELECT amount FROM bonus_ledger WHERE source_key='earned:'||$1::text) personal,
        (SELECT cashback_points FROM bonus_ledger WHERE source_key='earned:'||$1::text) cashback,
        (SELECT amount FROM family_bonus_ledger WHERE source_key='earned:'||$1::text) family
        FROM customers c WHERE c.id=$2`,
      [id, order.customer_id],
    ),
    pool.query(
      `SELECT i.id,e.data->>'image' image,count(ic.id)::int delivered,max(ic.delivered_at) delivered_at
      FROM order_items i LEFT JOIN entities e ON e.collection='products' AND e.id=i.product_id
      LEFT JOIN inventory_codes ic ON ic.order_id=i.order_id AND ic.product_id=i.product_id
      AND ic.variant_sku=i.variant_sku AND ic.state='delivered'
      WHERE i.order_id=$1 GROUP BY i.id,e.data->>'image'`,
      [id],
    ),
    can(req.admin, "payments")
      ? pool.query(
          "SELECT provider,reference,amount_cents,status,verified_at FROM payments WHERE order_id=$1 ORDER BY verified_at DESC",
          [id],
        )
      : null,
    can(req.admin, "mail")
      ? pool.query(
          "SELECT subject,kind,status,created_at,sent_at,attempts FROM email_outbox WHERE order_id=$1 ORDER BY created_at DESC LIMIT 100",
          [id],
        )
      : null,
  ]);
  const extra = new Map(products.rows.map((i) => [i.id, i]));
  order.items = order.items.map((i) => ({ ...i, ...extra.get(i.id) }));
  res.json({
    ...order,
    ...info.rows[0],
    payments: payments?.rows,
    emails: mails?.rows,
  });
});
