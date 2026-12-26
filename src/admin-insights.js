// Read-only dashboard analytics. Additive endpoint: existing /dashboard and
// /analytics responses are unchanged. No schema changes, no writes.
//
// Metric definitions (kept separate on purpose):
//   revenue   (Gəlir)          = paid payments − refunded payments, by verified_at
//                                (same rule as the existing statistics()).
//   turnover  (Dövriyyə)       = subtotal of currently paid orders, by paid_at
//                                (gross value before coupon discount and bonus).
//   netProfit (Operativ xalis) = captured − refunds − payment fees − recorded item cost.
//                                Returned as null when any fee or cost is missing.
//   bonusSpent                 = bonus points used in paid orders (not money).
import { pool, fail } from "./db.js";

const TZ = "Asia/Baku";
const DAY = 86400000;

const bakuToday = () =>
  new Date(Date.now() + 4 * 3600000).toISOString().slice(0, 10);
const bakuMidnight = (day) => new Date(day + "T00:00:00+04:00");
const pct = (cur, prev) =>
  prev ? Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10 : null;
const n = (v) => Number(v || 0);

export function resolveRange(query) {
  const now = new Date();
  const today = bakuToday();
  const midnight = bakuMidnight(today);
  const range = String(query.range || "30d");
  let start,
    end = now,
    unit = "day";
  if (range === "24h") {
    start = new Date(+now - DAY);
    unit = "hour";
  } else if (range === "7d") start = new Date(+midnight - 6 * DAY);
  else if (range === "30d") start = new Date(+midnight - 29 * DAY);
  else if (range === "90d") start = new Date(+midnight - 89 * DAY);
  else if (range === "12m") {
    let y = Number(today.slice(0, 4)),
      m = Number(today.slice(5, 7)) - 11;
    if (m < 1) {
      m += 12;
      y -= 1;
    }
    start = new Date(`${y}-${String(m).padStart(2, "0")}-01T00:00:00+04:00`);
    unit = "month";
  } else if (range === "custom") {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!re.test(String(query.from)) || !re.test(String(query.to)))
      fail(422, "Başlanğıc və son tarixi seçin.");
    start = new Date(query.from + "T00:00:00+04:00");
    end = new Date(query.to + "T23:59:59.999+04:00");
    if (end > now) end = now;
    const span = end - start;
    unit = span <= 2 * DAY ? "hour" : span > 120 * DAY ? "month" : "day";
  } else fail(422, "Tarix aralığı yanlışdır.");
  if (
    !Number.isFinite(+start) ||
    !Number.isFinite(+end) ||
    start > end ||
    end - start > 366 * DAY
  )
    fail(422, "Tarix aralığı yanlışdır; maksimum 366 gün seçin.");
  const duration = end - start;
  return {
    range,
    unit,
    start,
    end,
    prevStart: new Date(+start - duration - 1),
    prevEnd: new Date(+start - 1),
    midnight,
    today,
  };
}

async function series(start, end, unit) {
  const { rows } = await pool.query(
    `WITH b AS (
       SELECT generate_series(
         date_trunc($3::text, $1::timestamptz AT TIME ZONE '${TZ}'),
         date_trunc($3::text, $2::timestamptz AT TIME ZONE '${TZ}'),
         ('1 ' || $3::text)::interval) AS bucket
     ), pay AS (
       SELECT date_trunc($3::text, verified_at AT TIME ZONE '${TZ}') AS bucket,
         sum(amount_cents) FILTER (WHERE status='paid') AS captured,
         sum(amount_cents) FILTER (WHERE status='refunded') AS refunds
       FROM payments WHERE verified_at BETWEEN $1 AND $2 GROUP BY 1
     ), ord AS (
       SELECT date_trunc($3::text, created_at AT TIME ZONE '${TZ}') AS bucket,
         count(*) AS orders,
         count(*) FILTER (WHERE status='completed') AS completed,
         count(*) FILTER (WHERE status='cancelled') AS cancelled
       FROM confirmed_orders WHERE created_at BETWEEN $1 AND $2 GROUP BY 1
     ), paid AS (
       SELECT date_trunc($3::text, paid_at AT TIME ZONE '${TZ}') AS bucket,
         count(*) AS paid_orders, sum(subtotal_cents) AS turnover
       FROM orders WHERE payment_status='paid' AND paid_at BETWEEN $1 AND $2 GROUP BY 1
     ), cus AS (
       SELECT date_trunc($3::text, created_at AT TIME ZONE '${TZ}') AS bucket, count(*) AS customers
       FROM current_customers WHERE created_at BETWEEN $1 AND $2 GROUP BY 1
     )
     SELECT to_char(b.bucket, 'YYYY-MM-DD"T"HH24:MI:SS') AS bucket,
       coalesce(pay.captured,0)::bigint AS captured,
       coalesce(pay.refunds,0)::bigint AS refunds,
       coalesce(ord.orders,0)::int AS orders,
       coalesce(ord.completed,0)::int AS completed,
       coalesce(ord.cancelled,0)::int AS cancelled,
       coalesce(paid.paid_orders,0)::int AS paid_orders,
       coalesce(paid.turnover,0)::bigint AS turnover,
       coalesce(cus.customers,0)::int AS customers
     FROM b
     LEFT JOIN pay USING(bucket) LEFT JOIN ord USING(bucket)
     LEFT JOIN paid USING(bucket) LEFT JOIN cus USING(bucket)
     ORDER BY b.bucket`,
    [start, end, unit],
  );
  return rows.map((r) => ({
    bucket: r.bucket,
    revenue: n(r.captured) - n(r.refunds),
    captured: n(r.captured),
    refunds: n(r.refunds),
    orders: r.orders,
    completed: r.completed,
    cancelled: r.cancelled,
    paidOrders: r.paid_orders,
    turnover: n(r.turnover),
    customers: r.customers,
  }));
}

async function totals(start, end) {
  const r = (
    await pool.query(
      `SELECT
        (SELECT coalesce(sum(amount_cents),0) FROM payments WHERE status='paid' AND verified_at BETWEEN $1 AND $2)::bigint AS captured,
        (SELECT coalesce(sum(amount_cents),0) FROM payments WHERE status='refunded' AND verified_at BETWEEN $1 AND $2)::bigint AS refunds,
        (SELECT coalesce(sum(fee_cents),0) FROM payments WHERE status='paid' AND verified_at BETWEEN $1 AND $2)::bigint AS fees,
        (SELECT count(*) FROM payments WHERE status='paid' AND fee_cents IS NULL AND verified_at BETWEEN $1 AND $2)::int AS missing_fees,
        (SELECT coalesce(sum(subtotal_cents),0) FROM orders WHERE payment_status='paid' AND paid_at BETWEEN $1 AND $2)::bigint AS turnover,
        (SELECT coalesce(sum(total_cents),0) FROM orders WHERE payment_status='paid' AND paid_at BETWEEN $1 AND $2)::bigint AS paid_total,
        (SELECT coalesce(sum(discount_cents),0) FROM orders WHERE payment_status='paid' AND paid_at BETWEEN $1 AND $2)::bigint AS discounts,
        (SELECT coalesce(sum(bonus_spent),0) FROM orders WHERE payment_status='paid' AND paid_at BETWEEN $1 AND $2)::bigint AS bonus_spent,
        (SELECT count(*) FROM orders WHERE payment_status='paid' AND paid_at BETWEEN $1 AND $2)::int AS paid_orders,
        (SELECT coalesce(sum(i.cost_cents::bigint*i.quantity),0) FROM order_items i JOIN orders o ON o.id=i.order_id
           WHERE o.payment_status='paid' AND o.paid_at BETWEEN $1 AND $2)::bigint AS costs,
        (SELECT count(*) FROM order_items i JOIN orders o ON o.id=i.order_id
           WHERE o.payment_status='paid' AND o.paid_at BETWEEN $1 AND $2 AND NOT i.cost_recorded)::int AS missing_costs,
        (SELECT count(*) FROM confirmed_orders WHERE created_at BETWEEN $1 AND $2)::int AS orders,
        (SELECT count(*) FROM current_customers WHERE created_at BETWEEN $1 AND $2)::int AS new_customers,
        (SELECT count(*) FROM current_customers WHERE last_seen_at BETWEEN $1 AND $2)::int AS active_customers,
        (SELECT count(DISTINCT customer_id) FROM orders WHERE payment_status='paid' AND paid_at BETWEEN $1 AND $2)::int AS buyers`,
      [start, end],
    )
  ).rows[0];
  const captured = n(r.captured),
    refunds = n(r.refunds),
    fees = n(r.fees),
    costs = n(r.costs);
  const netReady = r.missing_fees === 0 && r.missing_costs === 0;
  return {
    revenue: captured - refunds,
    captured,
    refunds,
    fees,
    costs,
    missingFees: r.missing_fees,
    missingCosts: r.missing_costs,
    netProfit: netReady ? captured - refunds - fees - costs : null,
    turnover: n(r.turnover),
    paidTotal: n(r.paid_total),
    discounts: n(r.discounts),
    bonusSpent: n(r.bonus_spent),
    paidOrders: r.paid_orders,
    averageOrder: r.paid_orders ? Math.round(n(r.paid_total) / r.paid_orders) : null,
    orders: r.orders,
    newCustomers: r.new_customers,
    activeCustomers: r.active_customers,
    buyers: r.buyers,
  };
}

async function revenueBetween(a, b) {
  const r = await pool.query(
    "SELECT coalesce(sum(CASE WHEN status='paid' THEN amount_cents ELSE -amount_cents END),0)::bigint AS v FROM payments WHERE verified_at BETWEEN $1 AND $2",
    [a, b],
  );
  return n(r.rows[0].v);
}

async function periodRevenue(ctx) {
  const now = new Date();
  const { midnight, today } = ctx;
  const y = Number(today.slice(0, 4)),
    m = Number(today.slice(5, 7));
  const monthStart = new Date(`${today.slice(0, 7)}-01T00:00:00+04:00`);
  const prevMonthStart = new Date(
    `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}-01T00:00:00+04:00`,
  );
  const yearStart = new Date(`${y}-01-01T00:00:00+04:00`);
  const prevYearStart = new Date(`${y - 1}-01-01T00:00:00+04:00`);
  const elapsedMonth = now - monthStart,
    elapsedYear = now - yearStart,
    elapsedToday = now - midnight;
  const weekStart = new Date(+midnight - 6 * DAY);
  const windows = {
    today: [midnight, now, new Date(+midnight - DAY), new Date(+midnight - DAY + elapsedToday)],
    week: [weekStart, now, new Date(+weekStart - 7 * DAY), new Date(+weekStart - 1)],
    month: [
      monthStart,
      now,
      prevMonthStart,
      new Date(Math.min(+prevMonthStart + elapsedMonth, +monthStart - 1)),
    ],
    year: [yearStart, now, prevYearStart, new Date(+prevYearStart + elapsedYear)],
  };
  const out = {};
  await Promise.all(
    Object.entries(windows).map(async ([key, [a, b, pa, pb]]) => {
      const [cur, prev] = await Promise.all([revenueBetween(a, b), revenueBetween(pa, pb)]);
      out[key] = { value: cur, previous: prev, change: pct(cur, prev) };
    }),
  );
  return out;
}

export async function insights(req) {
  const ctx = resolveRange(req.query);
  const { start, end, prevStart, prevEnd, unit, midnight } = ctx;
  const [
    current,
    previous,
    currentSeries,
    previousSeries,
    periods,
    statusRows,
    prevStatusRows,
    paymentRows,
    sourceRows,
    topQty,
    topValue,
    categoryRows,
    stockRow,
    customerRow,
    customersBefore,
    todayOrders,
  ] = await Promise.all([
    totals(start, end),
    totals(prevStart, prevEnd),
    series(start, end, unit),
    series(prevStart, prevEnd, unit),
    periodRevenue(ctx),
    pool.query("SELECT status,count(*)::int AS count FROM confirmed_orders WHERE created_at BETWEEN $1 AND $2 GROUP BY 1", [start, end]),
    pool.query("SELECT status,count(*)::int AS count FROM confirmed_orders WHERE created_at BETWEEN $1 AND $2 GROUP BY 1", [prevStart, prevEnd]),
    pool.query(
      "SELECT payment_status AS status,count(*)::int AS count,coalesce(sum(total_cents),0)::bigint AS amount FROM confirmed_orders WHERE created_at BETWEEN $1 AND $2 GROUP BY 1",
      [start, end],
    ),
    pool.query(
      "SELECT provider,count(*)::int AS count,coalesce(sum(amount_cents),0)::bigint AS amount FROM payments WHERE status='paid' AND verified_at BETWEEN $1 AND $2 GROUP BY 1 ORDER BY amount DESC LIMIT 8",
      [start, end],
    ),
    pool.query(
      `SELECT i.product_id AS id,max(i.name) AS name,sum(i.quantity)::int AS quantity,sum(i.unit_cents::bigint*i.quantity)::bigint AS value
       FROM order_items i JOIN orders o ON o.id=i.order_id
       WHERE o.payment_status='paid' AND o.paid_at BETWEEN $1 AND $2
       GROUP BY 1 ORDER BY quantity DESC,value DESC LIMIT 10`,
      [start, end],
    ),
    pool.query(
      `SELECT i.product_id AS id,max(i.name) AS name,sum(i.quantity)::int AS quantity,sum(i.unit_cents::bigint*i.quantity)::bigint AS value
       FROM order_items i JOIN orders o ON o.id=i.order_id
       WHERE o.payment_status='paid' AND o.paid_at BETWEEN $1 AND $2
       GROUP BY 1 ORDER BY value DESC,quantity DESC LIMIT 10`,
      [start, end],
    ),
    pool.query(
      `SELECT i.category_id AS id,coalesce(max(e.data->>'name'),i.category_id) AS name,
         sum(i.quantity)::int AS quantity,sum(i.unit_cents::bigint*i.quantity)::bigint AS value
       FROM order_items i JOIN orders o ON o.id=i.order_id
       LEFT JOIN entities e ON e.collection='categories' AND e.id=i.category_id
       WHERE o.payment_status='paid' AND o.paid_at BETWEEN $1 AND $2
       GROUP BY i.category_id ORDER BY value DESC LIMIT 8`,
      [start, end],
    ),
    pool.query(
      `SELECT count(*)::int AS total,
         count(*) FILTER (WHERE stock<=0)::int AS out_of_stock,
         count(*) FILTER (WHERE stock>0 AND stock<=threshold)::int AS low,
         count(*) FILTER (WHERE stock>threshold)::int AS healthy
       FROM (SELECT coalesce((e.data->>'lowStockThreshold')::int,5) AS threshold,
         CASE WHEN e.data->>'delivery'='automatic'
           THEN (SELECT count(*) FROM inventory_codes c WHERE c.product_id=e.id AND c.state='available')
           ELSE coalesce((e.data->>'stock')::int,0) END AS stock
         FROM entities e WHERE e.collection='products' AND e.deleted_at IS NULL
           AND (e.data->>'active')::boolean IS NOT FALSE) s`,
    ),
    pool.query(
      `SELECT (SELECT count(*) FROM current_customers)::int AS total,
         (SELECT count(*) FROM current_customers WHERE active)::int AS active_accounts,
         count(*) FILTER (WHERE c>=1)::int AS buyers,
         count(*) FILTER (WHERE c>=2)::int AS repeat_buyers
       FROM (SELECT customer_id,count(*) AS c FROM orders WHERE payment_status='paid' GROUP BY 1) x`,
    ),
    pool.query("SELECT count(*)::int AS v FROM current_customers WHERE created_at<$1", [start]),
    pool.query("SELECT count(*)::int AS v FROM confirmed_orders WHERE created_at>=$1", [midnight]),
  ]);

  const statuses = Object.fromEntries(statusRows.rows.map((r) => [r.status, r.count]));
  const prevStatuses = Object.fromEntries(prevStatusRows.rows.map((r) => [r.status, r.count]));
  const paymentStatuses = Object.fromEntries(
    paymentRows.rows.map((r) => [r.status, { count: r.count, amount: n(r.amount) }]),
  );
  const paid = paymentStatuses.paid?.count || 0,
    failed = paymentStatuses.failed?.count || 0;
  const stock = stockRow.rows[0];
  const cust = customerRow.rows[0];

  let cumulative = customersBefore.rows[0].v;
  const growth = currentSeries.map((p) => {
    cumulative += p.customers;
    return { bucket: p.bucket, newCustomers: p.customers, total: cumulative };
  });

  const comparison = Object.fromEntries(
    ["revenue", "turnover", "netProfit", "bonusSpent", "orders", "paidOrders", "newCustomers", "activeCustomers", "buyers", "averageOrder"].map(
      (k) => [k, current[k] === null || previous[k] === null ? null : pct(current[k], previous[k])],
    ),
  );
  for (const k of ["completed", "pending", "cancelled"])
    comparison[k] = pct(statuses[k] || 0, prevStatuses[k] || 0);

  return {
    range: { key: ctx.range, unit, from: start, to: end, previousFrom: prevStart, previousTo: prevEnd },
    current,
    previous,
    comparison,
    periods,
    orders: {
      total: current.orders,
      today: todayOrders.rows[0].v,
      completed: statuses.completed || 0,
      pending: statuses.pending || 0,
      cancelled: statuses.cancelled || 0,
      statuses,
    },
    payments: {
      statuses: paymentStatuses,
      successRate: paid + failed ? Math.round((paid / (paid + failed)) * 1000) / 10 : null,
      sources: sourceRows.rows.map((r) => ({ provider: r.provider, count: r.count, amount: n(r.amount) })),
    },
    products: {
      topByQuantity: topQty.rows.map((r) => ({ ...r, value: n(r.value) })),
      topByRevenue: topValue.rows.map((r) => ({ ...r, value: n(r.value) })),
      categories: categoryRows.rows.map((r) => ({ ...r, value: n(r.value) })),
      stock,
    },
    customers: {
      total: cust.total,
      activeAccounts: cust.active_accounts,
      buyers: cust.buyers,
      repeatBuyers: cust.repeat_buyers,
      repeatRate: cust.buyers ? Math.round((cust.repeat_buyers / cust.buyers) * 1000) / 10 : null,
      newInRange: current.newCustomers,
      activeInRange: current.activeCustomers,
      growth,
    },
    series: currentSeries,
    previousSeries,
    definitions: {
      revenue: "Təsdiqlənmiş ödənişlər − geri qaytarılan ödənişlər (ödəniş təsdiqi tarixi üzrə).",
      turnover: "Ödənilmiş sifarişlərin endirim və bonusdan əvvəlki ümumi dəyəri.",
      netProfit: "Gəlir − ödəniş komissiyaları − qeyd edilmiş maya dəyəri. Komissiya və ya maya dəyəri boş olduqda hesablanmır.",
      bonusSpent: "Ödənilmiş sifarişlərdə istifadə edilən bonus xalları. Real pul deyil.",
    },
  };
}
