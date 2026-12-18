import { productSlug } from "./catalog-core.js";
import {
  catalogCollection,
  catalogLock,
  syncCatalogUrls,
} from "./catalog-urls.js";
import { operationStatus } from "./operations.js";
import { toCsv } from "./csv.js";
import { legalAdmin } from "./legal-admin.js";
import { wheelAdmin } from "./wheel-admin.js";
import { rewardAdmin } from "./reward-admin.js";
import { streamerAdmin } from "./streamer-admin.js";
import { supportManagement } from "./support-management.js";
import { Router } from "express";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import multer from "multer";
import sharp from "sharp";
import { pool, transaction, audit, notification, fail } from "./db.js";
import { uploadsRoot, config } from "./config.js";
import {
  moduleMap,
  modules,
  can,
  requirePermission,
  validateEntity,
} from "./modules.js";
import {
  passwordHash,
  passwordValid,
  decrypt,
  getConfig,
  adminMfaGuard,
} from "./security.js";
import {
  adjustBonus,
  importCodes,
  orderDetails,
  changeOrder,
  fulfill,
  confirmPayment,
  refundPayment,
} from "./commerce.js";
import { changed } from "./events.js";
import { isMp3 } from "./audio.js";
import { developerAdmin } from "./developer-access.js";
import { adminSecurityRouter } from "./admin-security.js";
import { insights } from "./admin-insights.js";
export const admin = Router();
admin.use((req, res, next) =>
  req.admin
    ? next()
    : res.status(401).json({ error: "Administrator hesabına daxil olun." }),
);
admin.use(adminMfaGuard);
admin.use("/developer-access", developerAdmin);
admin.use("/security-history", adminSecurityRouter());
admin.use("/support-operators", supportManagement);
admin.use("/wheel", wheelAdmin);
admin.use("/rewards", rewardAdmin);
admin.use("/legal", legalAdmin);
admin.use(streamerAdmin);
const paging = (req) => ({
  page: Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
  limit: Math.max(1, Math.min(100, parseInt(req.query.limit) || 20)),
});
const text = (value) => String(value || "").slice(0, 200);
const uuid = (value) => /^[a-f0-9-]{36}$/i.test(value);
admin.get("/meta", async (req, res) =>
  res.json({
    environment: process.env.NODE_ENV === "test" ? "test" : "local",
    modules: modules.filter((m) => can(req.admin, m.id)),
    roles: can(req.admin, "administrators")
      ? (await pool.query("SELECT * FROM roles ORDER BY protected DESC,name"))
          .rows
      : [],
    categories: (
      await pool.query(
        "SELECT id,data->>'name' AS name,data->>'parentId' AS \"parentId\" FROM entities WHERE collection='categories' AND deleted_at IS NULL ORDER BY position",
      )
    ).rows,
    products: (
      await pool.query(
        "SELECT id,data->>'name' AS name FROM entities WHERE collection='products' AND deleted_at IS NULL ORDER BY position",
      )
    ).rows,
    integrations: {
      smtp: !!process.env.SMTP_HOST,
      paymentWebhook: !!config.webhookSecret,
    },
    user: req.admin,
  }),
);
admin.get("/search", async (req, res) => {
  const q = text(req.query.q).trim();
  if (q.length < 2) return res.json({ items: [] });
  const collections = modules
    .filter((m) => m.fields.length && can(req.admin, m.id))
    .map((m) => entityCollection(m.id));
  const rows = (
    await pool.query(
      `SELECT CASE WHEN collection='categories' AND coalesce(data->>'parentId','')<>'' THEN 'subcategories' ELSE collection END AS collection,id,coalesce(data->>'name',data->>'title',data->>'question',data->>'subject',data->>'code',data->>'text') AS title FROM entities WHERE collection=ANY($1) AND deleted_at IS NULL AND (data->>'name' ILIKE $2 OR data->>'title' ILIKE $2 OR data->>'question' ILIKE $2 OR data->>'subject' ILIKE $2 OR data->>'code' ILIKE $2 OR data->>'text' ILIKE $2) AND (collection<>'categories' OR (coalesce(data->>'parentId','')='' AND $3) OR (coalesce(data->>'parentId','')<>'' AND $4)) ORDER BY updated_at DESC LIMIT 20`,
      [
        collections,
        `%${q}%`,
        can(req.admin, "categories"),
        can(req.admin, "subcategories"),
      ],
    )
  ).rows;
  const items = rows;
  if (can(req.admin, "orders")) {
    const orders = await pool.query(
      "SELECT o.id,o.number,c.name FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE ('DGN-'||o.number::text) ILIKE $1 OR o.id::text ILIKE $1 OR c.name ILIKE $1 OR c.email ILIKE $1 ORDER BY o.created_at DESC LIMIT 6",
      ["%" + q + "%"],
    );
    items.push(
      ...orders.rows.map((o) => ({
        collection: "orders",
        id: o.id,
        title: "DGN-" + o.number,
        description: o.name || "Sifariş",
      })),
    );
  }
  if (can(req.admin, "customers")) {
    const customers = await pool.query(
      "SELECT id,name,email FROM customers WHERE name ILIKE $1 OR email ILIKE $1 ORDER BY created_at DESC LIMIT 6",
      ["%" + q + "%"],
    );
    items.push(
      ...customers.rows.map((c) => ({
        collection: "customers",
        id: c.id,
        title: c.name,
        description: c.email,
      })),
    );
  }
  res.json({ items });
});
admin.get("/dashboard", requirePermission("dashboard"), async (req, res) =>
  res.json(await statistics(req)),
);
admin.get("/insights", async (req, res) => {
  if (!can(req.admin, "dashboard") && !can(req.admin, "analytics"))
    fail(403, "Bu əməliyyat üçün səlahiyyət yoxdur.");
  res.json(await insights(req));
});
admin.get("/operations", requirePermission("dashboard"), async (req, res) =>
  res.json(await operationStatus(pool)),
);
admin.get("/export/:collection", async (req, res) => {
  const collection = req.params.collection,
    module = moduleMap.get(collection);
  if (!module?.fields.length || module.singleton)
    fail(404, "Bu bölmə üçün ixrac yoxdur.");
  if (!can(req.admin, collection, "read"))
    fail(403, "İxrac səlahiyyəti yoxdur.");
  const rows = (
    await pool.query(
      `SELECT id,data,created_at,updated_at FROM entities WHERE collection=$1 AND deleted_at IS NULL${entityScope(collection)} AND ($2='%%' OR data::text ILIKE $2) ORDER BY position,created_at,id LIMIT 10000`,
      [entityCollection(collection), `%${text(req.query.q)}%`],
    )
  ).rows;
  const columns = [
    { key: "id", label: "ID" },
    ...module.fields.map((f) => ({ key: f.key, label: f.label })),
    { key: "created_at", label: "Yaradılma tarixi" },
    { key: "updated_at", label: "Yenilənmə tarixi" },
  ];
  await audit(pool, req.admin, "exported", collection, "", {
    count: rows.length,
    limit: 10000,
  });
  res
    .set("Content-Disposition", `attachment; filename="${collection}.csv"`)
    .type("text/csv")
    .send(
      toCsv(
        rows.map((r) => ({
          ...r.data,
          id: r.id,
          created_at: r.created_at.toISOString(),
          updated_at: r.updated_at.toISOString(),
        })),
        columns,
      ),
    );
});
admin.get("/analytics", requirePermission("analytics"), async (req, res) =>
  res.json(await statistics(req)),
);
async function statistics(req) {
  const now = new Date();
  const bakuDay = new Date(now.getTime() + 4 * 3600000)
    .toISOString()
    .slice(0, 10);
  const midnight = new Date(bakuDay + "T00:00:00+04:00");
  let end = now,
    start = new Date(+midnight - 6 * 86400000);
  const preset = req.query.period || "7";
  if (preset === "today") start = midnight;
  else if (preset === "30") start = new Date(+midnight - 29 * 86400000);
  else if (preset === "month")
    start = new Date(bakuDay.slice(0, 7) + "-01T00:00:00+04:00");
  else if (preset === "custom") {
    start = new Date(String(req.query.from) + "T00:00:00+04:00");
    end = new Date(String(req.query.to) + "T23:59:59.999+04:00");
  }
  if (
    !Number.isFinite(+start) ||
    !Number.isFinite(+end) ||
    start > end ||
    end - start > 366 * 86400000
  )
    fail(422, "Tarix aralığı yanlışdır; maksimum 366 gün seçin.");
  const duration = end - start,
    previousStart = new Date(+start - duration),
    previousEnd = new Date(+start - 1);
  async function metrics(a, b) {
    const r = await pool.query(
      `SELECT (SELECT coalesce(sum(CASE WHEN status='paid' THEN amount_cents ELSE -amount_cents END),0) FROM payments WHERE verified_at BETWEEN $1 AND $2) AS revenue,(SELECT count(*) FROM orders WHERE created_at BETWEEN $1 AND $2) AS orders,(SELECT count(*) FROM orders WHERE status='pending' AND created_at BETWEEN $1 AND $2) AS pending,(SELECT count(*) FROM orders WHERE status='completed' AND created_at BETWEEN $1 AND $2) AS completed,(SELECT count(*) FROM orders WHERE status='cancelled' AND created_at BETWEEN $1 AND $2) AS cancelled,(SELECT count(*) FROM customers WHERE created_at BETWEEN $1 AND $2) AS customers,(SELECT count(*) FROM entities WHERE collection='products' AND deleted_at IS NULL AND created_at<=$2) AS products`,
      [a, b],
    );
    return Object.fromEntries(
      Object.entries(r.rows[0]).map(([k, v]) => [k, Number(v)]),
    );
  }
  const [current, previous] = await Promise.all([
    metrics(start, end),
    metrics(previousStart, previousEnd),
  ]);
  const today = Number(
    (
      await pool.query(
        "SELECT coalesce(sum(CASE WHEN status='paid' THEN amount_cents ELSE -amount_cents END),0) AS value FROM payments WHERE (verified_at AT TIME ZONE 'Asia/Baku')::date=(now() AT TIME ZONE 'Asia/Baku')::date",
      )
    ).rows[0].value,
  );
  const yesterday = Number(
    (
      await pool.query(
        "SELECT coalesce(sum(CASE WHEN status='paid' THEN amount_cents ELSE -amount_cents END),0) AS value FROM payments WHERE (verified_at AT TIME ZONE 'Asia/Baku')::date=(now() AT TIME ZONE 'Asia/Baku')::date-1",
      )
    ).rows[0].value,
  );
  current.today = today;
  previous.today = yesterday;
  const sales = (
    await pool.query(
      "SELECT (created_at AT TIME ZONE 'Asia/Baku')::date AS day,count(*)::int AS count FROM orders WHERE payment_status='paid' AND created_at BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1",
      [start, end],
    )
  ).rows;
  const revenue = (
    await pool.query(
      "SELECT (verified_at AT TIME ZONE 'Asia/Baku')::date AS day,sum(CASE WHEN status='paid' THEN amount_cents ELSE -amount_cents END)::int AS amount FROM payments WHERE verified_at BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1",
      [start, end],
    )
  ).rows;
  const categories = (
    await pool.query(
      "SELECT i.category_id AS id,coalesce(e.data->>'name',i.category_id) AS name,sum(i.quantity)::int AS count FROM order_items i JOIN orders o ON o.id=i.order_id LEFT JOIN entities e ON e.collection='categories' AND e.id=i.category_id WHERE o.payment_status='paid' AND o.created_at BETWEEN $1 AND $2 GROUP BY 1,2 ORDER BY count DESC",
      [start, end],
    )
  ).rows;
  const best = (
    await pool.query(
      "SELECT i.product_id AS id,i.name,sum(i.quantity)::int AS count FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.payment_status='paid' AND o.created_at BETWEEN $1 AND $2 GROUP BY 1,2 ORDER BY count DESC LIMIT 5",
      [start, end],
    )
  ).rows;
  const recent = (
    await pool.query(
      "SELECT o.id,o.number,o.total_cents,o.status,o.payment_status,o.created_at,c.name FROM orders o JOIN customers c ON c.id=o.customer_id ORDER BY o.created_at DESC LIMIT 5",
    )
  ).rows;
  const customers = (
    await pool.query(
      "SELECT id,name,email,created_at FROM customers ORDER BY created_at DESC LIMIT 5",
    )
  ).rows;
  const lowStock = (
    await pool.query(
      "SELECT * FROM (SELECT e.id,e.data->>'name' AS name,e.data->>'delivery' AS delivery,coalesce((e.data->>'lowStockThreshold')::int,5) AS threshold,CASE WHEN e.data->>'delivery'='automatic' THEN (SELECT count(*) FROM inventory_codes c WHERE c.product_id=e.id AND c.state='available') ELSE coalesce((e.data->>'stock')::int,0) END AS stock FROM entities e WHERE e.collection='products' AND e.deleted_at IS NULL AND (e.data->>'active')::boolean IS NOT FALSE) stocks WHERE stock<=threshold ORDER BY stock LIMIT 8",
    )
  ).rows;
  const activity = (
    await pool.query(
      "SELECT id,actor_name,action,resource,created_at FROM audit_logs ORDER BY id DESC LIMIT 6",
    )
  ).rows;
  const financial = (
    await pool.query(
      `SELECT
    (SELECT coalesce(sum(amount_cents),0) FROM payments WHERE status='paid' AND verified_at BETWEEN $1 AND $2)::text AS captured,
    (SELECT coalesce(sum(amount_cents),0) FROM payments WHERE status='refunded' AND verified_at BETWEEN $1 AND $2)::text AS refunds,
    (SELECT coalesce(sum(fee_cents),0) FROM payments WHERE status='paid' AND verified_at BETWEEN $1 AND $2)::text AS fees,
    (SELECT count(*) FROM payments WHERE status='paid' AND fee_cents IS NULL AND verified_at BETWEEN $1 AND $2)::int AS missing_fees,
    (SELECT coalesce(sum(i.cost_cents::bigint*i.quantity),0) FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status='completed' AND o.created_at BETWEEN $1 AND $2)::text AS costs,
    (SELECT count(*) FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status='completed' AND NOT i.cost_recorded AND o.created_at BETWEEN $1 AND $2)::int AS missing_costs,
    (SELECT coalesce(sum(bonus_spent),0) FROM orders WHERE payment_status='paid' AND created_at BETWEEN $1 AND $2)::text AS bonus_redeemed,
    (SELECT count(*) FROM customers WHERE active AND last_seen_at BETWEEN $1 AND $2)::int AS active_customers`,
      [start, end],
    )
  ).rows[0];
  const finance = {
    capturedCents: Number(financial.captured),
    refundCents: Number(financial.refunds),
    costCents: Number(financial.costs),
    feeCents: Number(financial.fees),
    bonusRedeemedCents: Number(financial.bonus_redeemed),
    missingCostItems: financial.missing_costs,
    missingPaymentFees: financial.missing_fees,
    activeCustomers: financial.active_customers,
    netProfitCents: null,
    note: "Pul axını ilə tamamlanmış sifarişlərin maya dəyəri müxtəlif tarixlərə aid ola bilər. Dəqiq xalis mənfəət üçün uzlaşdırılmış mühasibat məlumatı tələb olunur.",
  };
  return {
    current,
    finance,
    previous,
    comparison: Object.fromEntries(
      Object.keys(current).map((k) => [
        k,
        previous[k]
          ? Math.round(((current[k] - previous[k]) / previous[k]) * 1000) / 10
          : null,
      ]),
    ),
    sales,
    revenue,
    categories,
    best,
    recent: can(req.admin, "orders") ? recent : [],
    customers: can(req.admin, "customers") ? customers : [],
    lowStock:
      can(req.admin, "products") || can(req.admin, "inventory") ? lowStock : [],
    activity: can(req.admin, "audit") ? activity : [],
    range: { from: start, to: end },
    hasOrders: current.orders > 0,
  };
}
admin.get("/orders", requirePermission("orders"), async (req, res) => {
  const { page, limit } = paging(req);
  const q = `%${text(req.query.q)}%`;
  const status = text(req.query.status);
  const rows = await pool.query(
    "SELECT o.*,c.name AS customer_name,c.email AS customer_email,count(*) OVER() AS full_count FROM orders o JOIN customers c ON c.id=o.customer_id WHERE (o.number::text ILIKE $1 OR c.name ILIKE $1 OR c.email ILIKE $1) AND ($2='' OR o.status=$2) ORDER BY o.created_at DESC LIMIT $3 OFFSET $4",
    [q, status, limit, (page - 1) * limit],
  );
  res.json({
    items: rows.rows,
    total: Number(rows.rows[0]?.full_count || 0),
    page,
    limit,
  });
});
admin.get("/orders/:id", requirePermission("orders"), async (req, res) =>
  res.json(await orderDetails(req.params.id)),
);
admin.patch(
  "/orders/:id",
  requirePermission("orders", "update"),
  async (req, res) => {
    const result = await transaction((client) =>
      changeOrder(
        client,
        req.params.id,
        req.body.status,
        req.body.note,
        req.admin,
      ),
    );
    changed();
    res.json(result);
  },
);
admin.post(
  "/orders/:id/fulfill",
  requirePermission("orders", "update"),
  async (req, res) => {
    const result = await transaction((client) =>
      fulfill(
        client,
        req.params.id,
        req.admin,
        String(req.body.note || "").trim(),
      ),
    );
    if (result.manualRequired)
      fail(422, "Manual çatdırılmanın necə yerinə yetirildiyini qeyddə yazın.");
    changed();
    res.json(result);
  },
);
admin.post(
  "/orders/:id/notify",
  requirePermission("orders", "update"),
  async (req, res) => {
    if ((await getConfig("settings")).notificationsEnabled === false)
      fail(422, "Daxili bildirişlər tənzimləmələrdə söndürülüb.");
    const order = await orderDetails(req.params.id);
    const message = String(req.body.message || "").trim();
    if (message.length < 5 || message.length > 4000)
      fail(422, "5–4000 simvolluq bildiriş daxil edin.");
    await transaction(async (client) => {
      await notification(client, {
        customerId: order.customer_id,
        title: `DGN-${order.number} sifarişi`,
        message,
      });
      await audit(client, req.admin, "customer_notified", "orders", order.id);
    });
    res.json({ ok: true, channel: "in_app" });
  },
);
const demoOrderFields =
  "d.id,d.number,d.customer_id,d.product_id,d.product_name,d.quantity,d.unit_cents,d.total_cents,d.game_account,d.status,d.terms_version,d.terms_accepted_at,d.created_at,c.name AS customer_name,c.email AS customer_email";
admin.get(
  "/demo-orders",
  requirePermission("demo-orders"),
  async (req, res) => {
    const { page, limit } = paging(req);
    const result = await pool.query(
      `SELECT ${demoOrderFields},count(*) OVER() AS full_count FROM demo_orders d LEFT JOIN customers c ON c.id=d.customer_id WHERE (d.number::text ILIKE $1 OR d.product_name ILIKE $1 OR coalesce(d.game_account->>'playerId','') ILIKE $1 OR coalesce(c.name,'') ILIKE $1 OR coalesce(c.email,'') ILIKE $1) ORDER BY d.created_at DESC,d.id LIMIT $2 OFFSET $3`,
      [
        `%${text(req.query.q).replace(/^DMO-/i, "")}%`,
        limit,
        (page - 1) * limit,
      ],
    );
    res.json({
      items: result.rows,
      total: Number(result.rows[0]?.full_count || 0),
      page,
      limit,
    });
  },
);
admin.get(
  "/demo-orders/:id",
  requirePermission("demo-orders"),
  async (req, res) => {
    if (!uuid(req.params.id)) fail(404, "Demo sifariş tapılmadı.");
    const row = (
      await pool.query(
        `SELECT ${demoOrderFields} FROM demo_orders d LEFT JOIN customers c ON c.id=d.customer_id WHERE d.id=$1`,
        [req.params.id],
      )
    ).rows[0];
    if (!row) fail(404, "Demo sifariş tapılmadı.");
    res.json(row);
  },
);
admin.get(
  "/sandbox-payments",
  requirePermission("sandbox-payments"),
  async (req, res) => {
    const { page, limit } = paging(req);
    const result = await pool.query(
      `SELECT s.id,s.number,s.customer_id,s.items,s.subtotal_cents,s.discount_cents,s.bonus_spent,s.total_cents,s.currency,s.status,s.created_at,c.name AS customer_name,c.email AS customer_email,count(*) OVER() AS full_count FROM sandbox_payments s JOIN customers c ON c.id=s.customer_id WHERE (s.number::text ILIKE $1 OR c.name ILIKE $1 OR c.email ILIKE $1) ORDER BY s.created_at DESC,s.id LIMIT $2 OFFSET $3`,
      [
        `%${text(req.query.q).replace(/^TST-/i, "")}%`,
        limit,
        (page - 1) * limit,
      ],
    );
    res.json({
      items: result.rows,
      total: Number(result.rows[0]?.full_count || 0),
      page,
      limit,
    });
  },
);
admin.get(
  "/sandbox-payments/:id",
  requirePermission("sandbox-payments"),
  async (req, res) => {
    if (!uuid(req.params.id)) fail(404, "Test ödənişi tapılmadı.");
    const row = (
      await pool.query(
        "SELECT s.*,c.name AS customer_name,c.email AS customer_email FROM sandbox_payments s JOIN customers c ON c.id=s.customer_id WHERE s.id=$1",
        [req.params.id],
      )
    ).rows[0];
    if (!row) fail(404, "Test ödənişi tapılmadı.");
    res.json(row);
  },
);
admin.get("/payments", requirePermission("payments"), async (req, res) => {
  const { page, limit } = paging(req);
  const result = await pool.query(
    "SELECT p.*,o.number,count(*) OVER() AS full_count FROM payments p JOIN orders o ON o.id=p.order_id WHERE (p.reference ILIKE $3 OR p.provider ILIKE $3 OR o.number::text ILIKE $3) AND ($4='' OR p.status=$4) ORDER BY p.verified_at DESC LIMIT $1 OFFSET $2",
    [
      limit,
      (page - 1) * limit,
      `%${text(req.query.q)}%`,
      text(req.query.status),
    ],
  );
  res.json({
    items: result.rows,
    total: Number(result.rows[0]?.full_count || 0),
    page,
    limit,
  });
});
admin.post(
  "/payments/confirm",
  requirePermission("payments", "update"),
  async (req, res) => {
    if (
      !uuid(req.body.orderId) ||
      String(req.body.reference || "").trim().length < 5 ||
      req.body.confirmed !== true
    )
      fail(
        422,
        "Real köçürmənin yoxlandığını təsdiq edin və bank istinadını daxil edin.",
      );
    const result = await transaction(async (client) => {
      const order = await orderDetails(req.body.orderId);
      return confirmPayment(
        client,
        order.id,
        {
          provider: "manual",
          reference: String(req.body.reference).trim().slice(0, 200),
          amount: order.total_cents,
          currency: order.currency,
        },
        req.admin,
      );
    });
    try {
      await transaction((client) => fulfill(client, req.body.orderId));
    } catch (error) {
      if (error.status !== 409) throw error;
    }
    changed();
    res.json(result);
  },
);
admin.post(
  "/payments/refund",
  requirePermission("payments", "update"),
  async (req, res) => {
    if (
      req.body.confirmed !== true ||
      String(req.body.reference || "").trim().length < 5
    )
      fail(422, "Real geriödəmə təsdiqi və bank istinadı tələb olunur.");
    await transaction((client) =>
      refundPayment(
        client,
        req.body.orderId,
        String(req.body.reference).trim().slice(0, 200),
        req.admin,
      ),
    );
    changed();
    res.json({
      ok: true,
      message:
        "Real geriödəmə qeydə alındı. Bu əməliyyat bank köçürməsi etmir.",
    });
  },
);
admin.get("/inventory", requirePermission("inventory"), async (req, res) => {
  const { page, limit } = paging(req);
  const result = await pool.query(
    "SELECT c.id,c.product_id,e.data->>'name' AS name,c.state,c.order_id,c.created_at,c.delivered_at,right(c.fingerprint,8) AS fingerprint,count(*) OVER() AS full_count FROM inventory_codes c LEFT JOIN entities e ON e.collection='products' AND e.id=c.product_id WHERE ($1='' OR c.product_id=$1) AND ($2='' OR c.state=$2) AND (e.data->>'name' ILIKE $5 OR c.product_id ILIKE $5 OR right(c.fingerprint,8) ILIKE $5 OR c.id::text ILIKE $5) ORDER BY c.created_at DESC LIMIT $3 OFFSET $4",
    [
      text(req.query.productId),
      text(req.query.status),
      limit,
      (page - 1) * limit,
      `%${text(req.query.q)}%`,
    ],
  );
  res.json({
    items: result.rows,
    total: Number(result.rows[0]?.full_count || 0),
    page,
    limit,
  });
});
admin.post(
  "/inventory/import",
  requirePermission("inventory", "create"),
  async (req, res) => {
    const result = await transaction((client) =>
      importCodes(
        client,
        req.body.productId,
        req.body.codes,
        req.admin,
        req.body.variantSku || "",
      ),
    );
    changed();
    res.status(201).json(result);
  },
);
admin.post(
  "/inventory/:id/reveal",
  requirePermission("inventory", "update"),
  async (req, res) => {
    if (
      !can(req.admin, "inventory", "reveal") &&
      req.admin.role_id !== "super_admin"
    )
      fail(403, "Kodun açılması üçün ayrıca reveal səlahiyyəti tələb olunur.");
    if (String(req.body.reason || "").trim().length < 5)
      fail(422, "Kodun açılması üçün səbəb daxil edin.");
    const row = (
      await pool.query("SELECT ciphertext FROM inventory_codes WHERE id=$1", [
        req.params.id,
      ])
    ).rows[0];
    if (!row) fail(404, "Kod tapılmadı.");
    await audit(pool, req.admin, "code_revealed", "inventory", req.params.id, {
      reason: String(req.body.reason).slice(0, 500),
    });
    res.json({ code: decrypt(row.ciphertext) });
  },
);
admin.delete(
  "/inventory/:id",
  requirePermission("inventory", "delete"),
  async (req, res) => {
    await transaction(async (client) => {
      if (
        !(
          await client.query(
            "UPDATE inventory_codes SET state='revoked' WHERE id=$1 AND state='available'",
            [req.params.id],
          )
        ).rowCount
      )
        fail(409, "Yalnız istifadə edilməmiş kod ləğv edilə bilər.");
      await audit(
        client,
        req.admin,
        "code_revoked",
        "inventory",
        req.params.id,
      );
    });
    res.json({ ok: true });
  },
);
admin.get("/customers", requirePermission("customers"), async (req, res) => {
  const { page, limit } = paging(req);
  const rows = await pool.query(
    "SELECT c.id,c.name,c.email,c.phone,c.active,c.blocked_reason,c.created_at,(SELECT count(*) FROM orders o WHERE o.customer_id=c.id) AS order_count,(SELECT coalesce(sum(o.total_cents),0) FROM orders o WHERE o.customer_id=c.id AND o.payment_status='paid') AS spending,(SELECT coalesce(sum(amount),0) FROM bonus_ledger l WHERE l.customer_id=c.id) AS bonus_balance,count(*) OVER() AS full_count FROM customers c WHERE c.name ILIKE $1 OR c.email ILIKE $1 ORDER BY c.created_at DESC LIMIT $2 OFFSET $3",
    [`%${text(req.query.q)}%`, limit, (page - 1) * limit],
  );
  res.json({
    items: rows.rows,
    total: Number(rows.rows[0]?.full_count || 0),
    page,
    limit,
  });
});
admin.get(
  "/customers/:id",
  requirePermission("customers"),
  async (req, res) => {
    const row = (
      await pool.query(
        "SELECT id,name,email,phone,active,blocked_reason,created_at FROM customers WHERE id=$1",
        [req.params.id],
      )
    ).rows[0];
    if (!row) fail(404, "Müştəri tapılmadı.");
    row.orders = (
      await pool.query(
        "SELECT id,number,status,payment_status,total_cents,created_at FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
        [row.id],
      )
    ).rows;
    row.ledger = (
      await pool.query(
        "SELECT amount,reason,created_at FROM bonus_ledger WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
        [row.id],
      )
    ).rows;
    res.json(row);
  },
);
admin.patch(
  "/customers/:id",
  requirePermission("customers", "update"),
  async (req, res) => {
    if (
      typeof req.body.active !== "boolean" ||
      (!req.body.active && String(req.body.reason || "").trim().length < 5)
    )
      fail(422, "Hesab statusu və bloklama səbəbi tələb olunur.");
    await transaction(async (client) => {
      if (
        !(
          await client.query(
            "UPDATE customers SET active=$2,blocked_reason=$3 WHERE id=$1",
            [
              req.params.id,
              req.body.active,
              String(req.body.reason || "").slice(0, 1000),
            ],
          )
        ).rowCount
      )
        fail(404, "Müştəri tapılmadı.");
      if (!req.body.active)
        await client.query("DELETE FROM sessions WHERE customer_id=$1", [
          req.params.id,
        ]);
      await audit(
        client,
        req.admin,
        "account_status",
        "customers",
        req.params.id,
        { active: req.body.active, reason: req.body.reason },
      );
    });
    res.json({ ok: true });
  },
);
admin.post(
  "/customers/:id/bonus",
  requirePermission("bonus", "update"),
  async (req, res) => {
    await transaction((client) =>
      adjustBonus(
        client,
        req.params.id,
        req.body.amount,
        req.body.reason,
        req.admin,
      ),
    );
    res.json({ ok: true });
  },
);
admin.get("/bonus-ledger", requirePermission("bonus"), async (req, res) => {
  const { page, limit } = paging(req);
  const result = await pool.query(
    "SELECT b.id,b.amount,b.reason,b.created_at,c.name,c.email,count(*) OVER() AS full_count FROM bonus_ledger b JOIN customers c ON c.id=b.customer_id ORDER BY b.created_at DESC LIMIT $1 OFFSET $2",
    [limit, (page - 1) * limit],
  );
  res.json({
    items: result.rows,
    total: Number(result.rows[0]?.full_count || 0),
    page,
    limit,
  });
});
admin.get(
  "/notifications",
  requirePermission("notifications"),
  async (req, res) => {
    const { page, limit } = paging(req);
    const result = await pool.query(
      "SELECT n.*,coalesce(n.read_at,r.read_at) AS seen_at,count(*) OVER() AS full_count FROM notifications n LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.admin_id=$1 WHERE n.customer_id IS NULL AND (n.admin_id IS NULL OR n.admin_id=$1) AND (n.title ILIKE $4 OR n.message ILIKE $4) ORDER BY n.created_at DESC LIMIT $2 OFFSET $3",
      [req.admin.id, limit, (page - 1) * limit, `%${text(req.query.q)}%`],
    );
    res.json({
      items: result.rows,
      total: Number(result.rows[0]?.full_count || 0),
      unread: Number(
        (
          await pool.query(
            "SELECT count(*) FROM notifications n WHERE customer_id IS NULL AND (admin_id IS NULL OR admin_id=$1) AND NOT EXISTS(SELECT 1 FROM notification_reads r WHERE r.notification_id=n.id AND r.admin_id=$1)",
            [req.admin.id],
          )
        ).rows[0].count,
      ),
      page,
      limit,
    });
  },
);
admin.post(
  "/notifications/:id/read",
  requirePermission("notifications"),
  async (req, res) => {
    await pool.query(
      "INSERT INTO notification_reads(notification_id,admin_id) SELECT id,$2 FROM notifications WHERE id=$1 AND customer_id IS NULL AND (admin_id IS NULL OR admin_id=$2) ON CONFLICT DO NOTHING",
      [req.params.id, req.admin.id],
    );
    res.json({ ok: true });
  },
);
admin.get("/audit", requirePermission("audit"), async (req, res) => {
  const { page, limit } = paging(req);
  const r = await pool.query(
    "SELECT *,count(*) OVER() AS full_count FROM audit_logs WHERE actor_name ILIKE $1 OR action ILIKE $1 OR resource ILIKE $1 ORDER BY id DESC LIMIT $2 OFFSET $3",
    [`%${text(req.query.q)}%`, limit, (page - 1) * limit],
  );
  res.json({
    items: r.rows,
    total: Number(r.rows[0]?.full_count || 0),
    page,
    limit,
  });
});
admin.get(
  "/administrators",
  requirePermission("administrators"),
  async (req, res) => {
    const { page, limit } = paging(req);
    const result = await pool.query(
      "SELECT a.id,a.name,a.email,a.avatar,a.active,a.role_id,r.name AS role_name,(mfa_secret IS NOT NULL) AS mfa_enabled,a.created_at,count(*) OVER() AS full_count FROM administrators a JOIN roles r ON r.id=a.role_id WHERE (a.name ILIKE $3 OR a.email ILIKE $3 OR r.name ILIKE $3) ORDER BY a.created_at LIMIT $1 OFFSET $2",
      [limit, (page - 1) * limit, `%${text(req.query.q)}%`],
    );
    res.json({
      items: result.rows,
      total: Number(result.rows[0]?.full_count || 0),
      page,
      limit,
    });
  },
);
admin.post(
  "/administrators",
  requirePermission("administrators", "create"),
  async (req, res) => {
    if (
      !passwordValid(req.body.password) ||
      !/^\S+@\S+\.\S+$/.test(req.body.email || "") ||
      String(req.body.name || "").trim().length < 3
    )
      fail(422, "Ad, e-poçt və ən azı 14 simvolluq şifrə tələb olunur.");
    if (
      req.body.role_id === "super_admin" &&
      req.admin.role_id !== "super_admin"
    )
      fail(403, "Super Admin səlahiyyəti tələb olunur.");
    const password = await passwordHash(req.body.password);
    const row = await transaction(async (client) => {
      const r = (
        await client.query(
          "INSERT INTO administrators(name,email,password_hash,role_id) VALUES($1,$2,$3,$4) RETURNING id",
          [
            req.body.name.trim().slice(0, 120),
            req.body.email.trim().toLowerCase(),
            password,
            req.body.role_id,
          ],
        )
      ).rows[0];
      await audit(client, req.admin, "created", "administrators", r.id, {
        role: req.body.role_id,
      });
      return r;
    });
    res.status(201).json(row);
  },
);
admin.patch(
  "/administrators/:id",
  requirePermission("administrators", "update"),
  async (req, res) => {
    await transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(891075)");
      const target = (
        await client.query(
          "SELECT * FROM administrators WHERE id=$1 FOR UPDATE",
          [req.params.id],
        )
      ).rows[0];
      if (!target) fail(404, "Administrator tapılmadı.");
      const role = req.body.role_id || target.role_id;
      const active =
        typeof req.body.active === "boolean" ? req.body.active : target.active;
      if (
        (target.role_id === "super_admin" || role === "super_admin") &&
        req.admin.role_id !== "super_admin"
      )
        fail(403, "Super Admin səlahiyyəti tələb olunur.");
      if (
        target.role_id === "super_admin" &&
        (!active || role !== "super_admin") &&
        Number(
          (
            await client.query(
              "SELECT count(*) FROM administrators WHERE active AND role_id='super_admin'",
            )
          ).rows[0].count,
        ) <= 1
      )
        fail(409, "Son aktiv Super Admin deaktiv edilə bilməz.");
      await client.query(
        "UPDATE administrators SET name=$2,role_id=$3,active=$4,updated_at=now() WHERE id=$1",
        [
          target.id,
          String(req.body.name || target.name).slice(0, 120),
          role,
          active,
        ],
      );
      await client.query(
        "DELETE FROM sessions WHERE admin_id=$1 AND token_hash<>$2",
        [target.id, ""],
      );
      await client.query("DELETE FROM support_sessions WHERE admin_id=$1", [
        target.id,
      ]);
      await client.query(
        "DELETE FROM support_google_states WHERE admin_id=$1",
        [target.id],
      );
      await audit(client, req.admin, "updated", "administrators", target.id, {
        role,
        active,
      });
    });
    res.json({ ok: true });
  },
);
admin.delete(
  "/administrators/:id",
  requirePermission("administrators", "delete"),
  async (req, res) => {
    if (req.params.id === req.admin.id)
      fail(409, "Öz hesabınızı silə bilməzsiniz.");
    await transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(891075)");
      const target = (
        await client.query(
          "SELECT role_id,active FROM administrators WHERE id=$1 FOR UPDATE",
          [req.params.id],
        )
      ).rows[0];
      if (!target) fail(404, "Administrator tapılmadı.");
      if (
        target.role_id === "super_admin" &&
        req.admin.role_id !== "super_admin"
      )
        fail(403, "Super Admin səlahiyyəti tələb olunur.");
      if (
        target.role_id === "super_admin" &&
        target.active &&
        Number(
          (
            await client.query(
              "SELECT count(*) FROM administrators WHERE active AND role_id='super_admin'",
            )
          ).rows[0].count,
        ) <= 1
      )
        fail(409, "Son Super Admin silinə bilməz.");
      await client.query("UPDATE administrators SET active=false WHERE id=$1", [
        req.params.id,
      ]);
      await client.query("DELETE FROM sessions WHERE admin_id=$1", [
        req.params.id,
      ]);
      await client.query("DELETE FROM support_sessions WHERE admin_id=$1", [
        req.params.id,
      ]);
      await client.query(
        "DELETE FROM support_google_states WHERE admin_id=$1",
        [req.params.id],
      );
      await audit(
        client,
        req.admin,
        "deactivated",
        "administrators",
        req.params.id,
      );
    });
    res.json({ ok: true });
  },
);
admin.get("/roles", requirePermission("administrators"), async (req, res) =>
  res.json({
    items: (
      await pool.query("SELECT * FROM roles ORDER BY protected DESC,name")
    ).rows,
  }),
);
admin.put(
  "/roles/:id",
  requirePermission("administrators", "update"),
  async (req, res) => {
    if (req.admin.role_id !== "super_admin")
      fail(403, "Rolları yalnız Super Admin dəyişə bilər.");
    if (
      req.params.id === "super_admin" ||
      !/^[-a-z0-9_]{2,60}$/.test(req.params.id)
    )
      fail(422, "Bu rol dəyişdirilə bilməz.");
    const permissions = {};
    for (const [key, values] of Object.entries(req.body.permissions || {})) {
      if (
        !moduleMap.has(key) ||
        !Array.isArray(values) ||
        values.some(
          (v) => !["read", "create", "update", "delete", "reveal"].includes(v),
        )
      )
        fail(422, "Səlahiyyət siyahısı etibarlı deyil.");
      permissions[key] = [...new Set(values)];
    }
    await transaction(async (client) => {
      await client.query(
        "INSERT INTO roles(id,name,permissions) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=$2,permissions=$3",
        [
          req.params.id,
          String(req.body.name || req.params.id).slice(0, 120),
          permissions,
        ],
      );
      await audit(
        client,
        req.admin,
        "permissions_changed",
        "roles",
        req.params.id,
        { modules: Object.keys(permissions) },
      );
    });
    res.json({ ok: true });
  },
);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
});
admin.post(
  "/uploads",
  async (req, res, next) => {
    if (
      req.query.purpose !== "avatar" &&
      !modules.some(
        (m) =>
          can(req.admin, m.id, "create") &&
          m.fields.some((f) => f.type === "image"),
      )
    )
      return fail(403, "Şəkil yükləmə səlahiyyəti yoxdur.");
    next();
  },
  upload.single("image"),
  async (req, res) => {
    if (!req.file) fail(422, "PNG, JPG və ya WebP şəkli seçin.");
    let output, metadata;
    try {
      const input = sharp(req.file.buffer, {
        limitInputPixels: 40000000,
        animated: false,
      });
      metadata = await input.metadata();
      if (!["png", "jpeg", "webp", "avif"].includes(metadata.format))
        fail(422, "SVG və icra edilə bilən fayllara icazə verilmir.");
      output = await input
        .rotate()
        .resize({
          width: 2400,
          height: 2400,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 88 })
        .toBuffer({ resolveWithObject: true });
    } catch (error) {
      if (error.status) throw error;
      fail(422, "Şəkil oxuna bilmir və ya ölçüsü limitdən böyükdür.");
    }
    const filename = crypto.randomUUID() + ".webp";
    await fs.mkdir(uploadsRoot, { recursive: true });
    await fs.writeFile(path.join(uploadsRoot, filename), output.data);
    const url = "/uploads/" + filename;
    await transaction(async (client) => {
      await client.query(
        "INSERT INTO uploads(path,mime,bytes,width,height,admin_id) VALUES($1,$2,$3,$4,$5,$6)",
        [
          url,
          "image/webp",
          output.data.length,
          output.info.width,
          output.info.height,
          req.admin.id,
        ],
      );
      await audit(client, req.admin, "uploaded", "uploads", filename, {
        bytes: output.data.length,
      });
    });
    res
      .status(201)
      .json({ url, width: output.info.width, height: output.info.height });
  },
);
const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});
admin.post(
  "/audio",
  requirePermission("mood", "update"),
  (req, res, next) => {
    audioUpload.single("audio")(req, res, (error) => {
      next(
        error
          ? Object.assign(
              new Error("Bir MP3 faylı seçin. Maksimum ölçü: 20 MB."),
              { status: error.code === "LIMIT_FILE_SIZE" ? 413 : 422 },
            )
          : undefined,
      );
    });
  },
  async (req, res) => {
    if (!req.file || !isMp3(req.file.buffer))
      fail(422, "Fayl etibarlı MP3 formatında deyil.");
    const filename = crypto.randomUUID() + ".mp3",
      directory = path.join(uploadsRoot, "audio"),
      url = "/uploads/audio/" + filename;
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, filename), req.file.buffer);
    try {
      await transaction(async (client) => {
        await client.query(
          "INSERT INTO uploads(path,mime,bytes,width,height,admin_id) VALUES($1,'audio/mpeg',$2,0,0,$3)",
          [url, req.file.size, req.admin.id],
        );
        await audit(client, req.admin, "audio_uploaded", "mood", filename, {
          bytes: req.file.size,
        });
      });
    } catch (error) {
      await fs.unlink(path.join(directory, filename)).catch(() => {});
      throw error;
    }
    res.status(201).json({ url });
  },
);
// Separate admin sections share the storefront's category tree.
const entityCollection = (collection) =>
  collection === "subcategories" ? "categories" : collection;
const entityScope = (collection) =>
  collection === "categories"
    ? " AND coalesce(data->>'parentId','')=''"
    : collection === "subcategories"
      ? " AND coalesce(data->>'parentId','')<>''"
      : "";
async function entityRow(client, collection, id, lock = false) {
  const row = (
    await client.query(
      `SELECT * FROM entities WHERE collection=$1 AND id=$2 AND deleted_at IS NULL${entityScope(collection)}${lock ? " FOR UPDATE" : ""}`,
      [entityCollection(collection), id],
    )
  ).rows[0];
  if (!row) fail(404, "Qeyd bu bölmədə tapılmadı.");
  return row;
}
admin.get("/:collection", async (req, res, next) => {
  const collection = req.params.collection,
    module = moduleMap.get(collection);
  if (!module?.fields.length) return next();
  if (!can(req.admin, collection)) fail(403, "Baxmaq səlahiyyəti yoxdur.");
  const { page, limit } = paging(req);
  const q = `%${text(req.query.q)}%`;
  const status = text(req.query.status);
  const category = text(req.query.categoryId);
  const rating = /^[1-5]$/.test(req.query.rating || "") ? req.query.rating : "";
  const sortOrders = {
    position: "position,created_at,id",
    newest: "created_at DESC,id",
    oldest: "created_at,id",
    name: "coalesce(data->>'name',data->>'title',''),id",
    updated: "updated_at DESC,id",
  };
  const sort = String(req.query.sort || "position");
  if (!Object.hasOwn(sortOrders, sort)) fail(422, "Sıralama etibarlı deyil.");
  const r = await pool.query(
    `SELECT *,count(*) OVER() AS full_count FROM entities WHERE collection=$1 AND deleted_at IS NULL${entityScope(collection)} AND (data->>'name' ILIKE $2 OR data->>'title' ILIKE $2 OR data->>'question' ILIKE $2 OR data->>'text' ILIKE $2 OR data->>'subject' ILIKE $2 OR data->>'message' ILIKE $2 OR data->>'code' ILIKE $2 OR $2='%%') AND ($3='' OR data->>'status'=$3 OR data->>'active'=$3) AND ($4='' OR data->>'${collection === "subcategories" ? "parentId" : "categoryId"}'=$4) AND ($5='' OR data->>'rating'=$5) ORDER BY ${sortOrders[sort]} LIMIT $6 OFFSET $7`,
    [
      entityCollection(collection),
      q,
      status,
      category,
      rating,
      module.singleton ? 1 : limit,
      (page - 1) * limit,
    ],
  );
  let rows = r.rows;
  if (collection === "products" && rows.length) {
    const ids = rows.map((r) => r.id);
    const [sales, inventory] = await Promise.all([
      pool.query(
        "SELECT i.product_id,sum(i.quantity)::int AS count FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.product_id=ANY($1::text[]) AND o.payment_status='paid' GROUP BY i.product_id",
        [ids],
      ),
      pool.query(
        "SELECT product_id,count(*)::int AS count FROM inventory_codes WHERE product_id=ANY($1::text[]) AND state='available' GROUP BY product_id",
        [ids],
      ),
    ]);
    const counts = new Map(sales.rows.map((r) => [r.product_id, r.count])),
      codes = new Map(inventory.rows.map((r) => [r.product_id, r.count]));
    for (const row of rows) {
      row.salesCount = counts.get(row.id) || 0;
      row.availableCodes = codes.get(row.id) || 0;
    }
  }
  res.json({
    items: rows,
    total: Number(rows[0]?.full_count || 0),
    page,
    limit,
  });
});
async function entityChecks(client, collection, id, value) {
  if (collection === "products") {
    const target = (
      await client.query(
        "SELECT child.id FROM entities parent JOIN entities child ON child.collection='categories' AND child.data->>'parentId'=parent.id AND child.data->>'pubgSection'='id-yukleme' WHERE parent.collection='categories' AND parent.id=$1 AND parent.data->>'game'='pubg-mobile' AND coalesce(parent.data->>'parentId','')='' AND parent.deleted_at IS NULL AND child.deleted_at IS NULL LIMIT 1",
        [value.categoryId],
      )
    ).rows[0];
    if (target) value.categoryId = target.id;
  }
  if (
    collection === "products" &&
    !(
      await client.query(
        "SELECT 1 FROM entities WHERE collection='categories' AND id=$1 AND deleted_at IS NULL",
        [value.categoryId],
      )
    ).rowCount
  )
    fail(422, "Kateqoriya mövcud deyil.");
  if (collection === "subcategories") {
    const parent = (
      await client.query(
        "SELECT data FROM entities WHERE collection='categories' AND id=$1 AND deleted_at IS NULL",
        [value.parentId],
      )
    ).rows[0];
    if (!parent || parent.data.parentId)
      fail(422, "Alt kateqoriya üçün mövcud əsas kateqoriya seçin.");
  }
  if (["categories", "subcategories"].includes(collection) && value.parentId) {
    if (value.parentId === id)
      fail(422, "Kateqoriya özü özünün alt kateqoriyası ola bilməz.");
    let current = value.parentId;
    const seen = new Set([id]);
    while (current) {
      if (seen.has(current))
        fail(422, "Kateqoriya ağacında dövr yarana bilməz.");
      seen.add(current);
      const parent = (
        await client.query(
          "SELECT data->>'parentId' AS parent FROM entities WHERE collection='categories' AND id=$1 AND deleted_at IS NULL",
          [current],
        )
      ).rows[0];
      if (!parent) fail(422, "Üst kateqoriya mövcud deyil.");
      current = parent.parent;
    }
  }
  if (collection === "home" && value.kind === "shelf" && !value.categoryId)
    fail(422, "Kateqoriya bölməsi üçün kateqoriya seçin.");
  if (collection === "footer") {
    const supported = (process.env.SUPPORTED_PAYMENT_METHODS || "")
      .split(",")
      .map((x) => x.trim().toLowerCase());
    for (const method of value.paymentMethods || [])
      if (
        method.active &&
        method.supported &&
        !supported.includes(String(method.name).toLowerCase())
      )
        fail(422, "Bu ödəniş üsulu server inteqrasiyasında təsdiqlənməyib.");
  }
  if (
    collection === "coupons" &&
    (
      await client.query(
        "SELECT 1 FROM entities WHERE collection='coupons' AND id<>$1 AND upper(data->>'code')=$2 AND deleted_at IS NULL",
        [id, value.code],
      )
    ).rowCount
  )
    fail(409, "Bu promokod artıq mövcuddur.");
}
admin.post("/:collection/reorder", async (req, res) => {
  const collection = req.params.collection;
  if (
    !moduleMap.get(collection)?.sortable ||
    !can(req.admin, collection, "update")
  )
    fail(403, "Sıralama səlahiyyəti yoxdur.");
  const { ids, versions } = req.body;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 500 ||
    ids.some((id) => typeof id !== "string" || !id || id.length > 200) ||
    new Set(ids).size !== ids.length ||
    !versions ||
    typeof versions !== "object" ||
    ids.some((id) => !Number.isInteger(versions[id]))
  )
    fail(422, "Sıralama yanlışdır. Siyahını yeniləyin.");
  await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      "reorder:" + entityCollection(collection),
    ]);
    const rows = (
      await client.query(
        `SELECT id,position,version FROM entities WHERE collection=$1 AND deleted_at IS NULL${entityScope(collection)} ORDER BY position,created_at,id FOR UPDATE`,
        [entityCollection(collection)],
      )
    ).rows;
    const records = new Map(rows.map((row) => [row.id, row]));
    for (const id of ids) {
      if (!records.has(id))
        fail(422, "Sıralamada bu bölməyə aid olmayan qeyd var.");
      if (records.get(id).version !== versions[id])
        fail(
          409,
          "Siyahı başqa administrator tərəfindən dəyişdirilib. Səhifəni yeniləyin.",
        );
    }
    // Replace only the selected slots; filtered and other-page records keep their places.
    const selected = new Set(ids);
    let cursor = 0;
    const ordered = rows.map((row) =>
      selected.has(row.id) ? records.get(ids[cursor++]) : row,
    );
    for (let index = 0; index < ordered.length; index++) {
      const row = ordered[index],
        position = index * 10;
      if (row.position === position) continue;
      await client.query(
        "UPDATE entities SET position=$3,data=jsonb_set(data,'{order}',to_jsonb($3::int)),updated_at=now(),version=version+1 WHERE collection=$1 AND id=$2",
        [entityCollection(collection), row.id, position],
      );
    }
    await audit(client, req.admin, "reordered", collection, "", {
      count: ids.length,
    });
  });
  changed();
  res.json({ ok: true });
});
admin.post("/:collection/bulk", async (req, res) => {
  const collection = req.params.collection;
  const action = req.body.action;
  if (
    !["hide", "delete", "publish"].includes(action) ||
    !Array.isArray(req.body.ids) ||
    req.body.ids.length > 100 ||
    !moduleMap.get(collection)?.fields.length
  )
    fail(422, "Toplu əməliyyat yanlışdır.");
  if (!can(req.admin, collection, action === "delete" ? "delete" : "update"))
    fail(403, "Səlahiyyət yoxdur.");
  await transaction(async (client) => {
    for (const id of req.body.ids) {
      await entityRow(client, collection, id, true);
      if (action === "delete")
        await deleteEntity(client, collection, id, req.admin);
      else {
        await client.query(
          "UPDATE entities SET data=jsonb_set(data,'{active}',$3::jsonb),version=version+1,updated_at=now() WHERE collection=$1 AND id=$2 AND deleted_at IS NULL",
          [
            entityCollection(collection),
            id,
            JSON.stringify(action === "publish"),
          ],
        );
        await audit(client, req.admin, action, collection, id);
      }
    }
  });
  changed();
  res.json({ ok: true });
});
admin.post("/:collection", async (req, res) => {
  const collection = req.params.collection;
  if (
    !moduleMap.get(collection)?.fields.length ||
    moduleMap.get(collection).singleton
  )
    fail(404, "Bölmə tapılmadı.");
  if (!can(req.admin, collection, "create"))
    fail(403, "Əlavə etmək səlahiyyəti yoxdur.");
  const id = crypto.randomUUID();
  const data = validateEntity(collection, req.body.data || req.body);
  if (collection === "home") {
    if (!["shelf", "popular", "deals", "advantages"].includes(data.kind))
      fail(
        422,
        "Yeni bölmə üçün məhsul vitrini, kateqoriya və ya üstünlük paneli seçin.",
      );
    data.original = false;
  }
  if (collection === "reviews") {
    data.isSample = true;
    data.purchaseVerification = { verified: false };
  }
  await transaction(async (client) => {
    if (catalogCollection(collection)) await catalogLock(client);
    await entityChecks(client, collection, id, data);
    await client.query(
      "INSERT INTO entities(collection,id,data,position) VALUES($1,$2,$3,$4)",
      [entityCollection(collection), id, data, data.order || 0],
    );
    await audit(client, req.admin, "created", collection, id);
    if (catalogCollection(collection)) await syncCatalogUrls(client);
  });
  changed();
  res.status(201).json({ id });
});
admin.get("/:collection/:id", async (req, res) => {
  const collection = req.params.collection;
  if (!moduleMap.get(collection)?.fields.length || !can(req.admin, collection))
    fail(403, "Baxmaq səlahiyyəti yoxdur.");
  const row = await entityRow(pool, collection, req.params.id);
  res.json(row);
});
admin.put("/:collection/:id", async (req, res) => {
  const collection = req.params.collection;
  if (
    !moduleMap.get(collection)?.fields.length ||
    !can(req.admin, collection, "update")
  )
    fail(403, "Redaktə səlahiyyəti yoxdur.");
  await transaction(async (client) => {
    if (catalogCollection(collection)) await catalogLock(client);
    if (["header", "settings"].includes(collection))
      await client.query("SELECT pg_advisory_xact_lock(891076)");
    const row = await entityRow(client, collection, req.params.id, true);
    if (Number(req.body.version) !== row.version)
      fail(
        409,
        "Məlumat başqa administrator tərəfindən dəyişdirilib. Səhifəni yeniləyin.",
      );
    const value = validateEntity(collection, req.body.data, row.data);
    if (collection === "products") {
      const reserved = (
        await client.query(
          "SELECT DISTINCT i.variant_sku FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.product_id=$1 AND i.variant_sku<>'' AND o.status IN ('pending','payment_confirmed','preparing','delivering','refund_pending')",
          [row.id],
        )
      ).rows;
      if (
        reserved.some(
          (i) => !(value.variants || []).some((v) => v.sku === i.variant_sku),
        )
      )
        fail(409, "Açıq sifarişdə olan variant silinə bilməz.");
    }
    if (collection === "reviews" && !row.data.isSample)
      for (const k of [
        "name",
        "text",
        "rating",
        "date",
        "customerId",
        "productId",
        "productName",
        "avatar",
        "purchaseVerification",
      ])
        value[k] = row.data[k];
    if (collection === "home") value.original = false;
    await entityChecks(client, collection, row.id, value);
    if (
      collection === "support" &&
      value.reply &&
      value.reply !== row.data.reply &&
      value.customerId
    )
      await notification(client, {
        customerId: value.customerId,
        title: "Dəstək müraciətinə cavab",
        message: String(value.reply).slice(0, 4000),
      });
    await client.query(
      "UPDATE entities SET data=$3,position=$4,version=version+1,updated_at=now() WHERE collection=$1 AND id=$2",
      [entityCollection(collection), row.id, value, value.order || 0],
    );
    if (["header", "settings"].includes(collection)) {
      const branding = Object.fromEntries(
        ["name", "logo", "logoLight", "logoDark", "favicon"]
          .filter((key) => value[key] !== row.data[key])
          .map((key) => [key, value[key]]),
      );
      if (Object.keys(branding).length) {
        const target = collection === "header" ? "settings" : "header";
        await client.query(
          "UPDATE entities SET data=data||$2::jsonb,version=version+1,updated_at=now() WHERE collection=$1 AND id='main' AND deleted_at IS NULL",
          [target, JSON.stringify(branding)],
        );
        await audit(client, req.admin, "branding_synced", target, "main", {
          fields: Object.keys(branding),
        });
      }
    }
    await audit(client, req.admin, "updated", collection, row.id, {
      fields: Object.keys(req.body.data || {}).filter(
        (k) => !["bodyHtml"].includes(k),
      ),
    });
    if (catalogCollection(collection)) await syncCatalogUrls(client);
  });
  changed(collection);
  res.json({ ok: true });
});
admin.post("/:collection/:id/duplicate", async (req, res) => {
  const collection = req.params.collection;
  if (
    !moduleMap.get(collection)?.fields.length ||
    moduleMap.get(collection).singleton ||
    !can(req.admin, collection, "create")
  )
    fail(403, "Surət çıxarmaq səlahiyyəti yoxdur.");
  const id = crypto.randomUUID();
  await transaction(async (client) => {
    if (catalogCollection(collection)) await catalogLock(client);
    const row = await entityRow(client, collection, req.params.id, true);
    const data = {
      ...row.data,
      id,
      active: false,
      name: row.data.name ? row.data.name + " — surət" : undefined,
      title: row.data.title ? row.data.title + " — surət" : undefined,
    };
    if (collection === "coupons") data.code += "-COPY-" + id.slice(0, 5);
    if (catalogCollection(collection)) {
      delete data.slug;
      delete data.catalogPath;
    }
    await client.query(
      "INSERT INTO entities(collection,id,data,position) VALUES($1,$2,$3,$4)",
      [entityCollection(collection), id, data, row.position + 1],
    );
    await audit(client, req.admin, "duplicated", collection, id);
    if (catalogCollection(collection)) await syncCatalogUrls(client);
  });
  changed();
  res.status(201).json({ id });
});
async function deleteEntity(client, collection, id, actor) {
  if (moduleMap.get(collection).singleton) fail(409, "Bu bölmə silinə bilməz.");
  await entityRow(client, collection, id, true);
  if (
    ["categories", "subcategories"].includes(collection) &&
    (
      await client.query(
        "SELECT 1 FROM entities WHERE deleted_at IS NULL AND ((collection='products' AND data->>'categoryId'=$1) OR (collection='categories' AND data->>'parentId'=$1)) LIMIT 1",
        [id],
      )
    ).rowCount
  )
    fail(
      409,
      "Əvvəlcə kateqoriyanın məhsullarını və alt kateqoriyalarını köçürün.",
    );
  if (
    collection === "products" &&
    (
      await client.query(
        "SELECT 1 FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.product_id=$1 AND o.status IN ('pending','payment_confirmed','preparing','delivering','refund_pending') LIMIT 1",
        [id],
      )
    ).rowCount
  )
    fail(409, "Açıq sifarişdə olan məhsul silinə bilməz.");
  if (
    !(
      await client.query(
        "UPDATE entities SET deleted_at=now(),updated_at=now(),version=version+1 WHERE collection=$1 AND id=$2 AND deleted_at IS NULL",
        [entityCollection(collection), id],
      )
    ).rowCount
  )
    fail(404, "Qeyd tapılmadı.");
  await audit(client, actor, "deleted", collection, id);
}
admin.delete("/:collection/:id", async (req, res) => {
  const collection = req.params.collection;
  if (
    !moduleMap.get(collection)?.fields.length ||
    !can(req.admin, collection, "delete")
  )
    fail(403, "Silmək səlahiyyəti yoxdur.");
  await transaction((client) =>
    deleteEntity(client, collection, req.params.id, req.admin),
  );
  changed();
  res.json({ ok: true });
});
