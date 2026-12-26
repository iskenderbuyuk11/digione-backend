import { Router } from "express";
import { z } from "zod";
import { pool, transaction, audit, fail } from "./db.js";
import { can } from "./modules.js";
import { offerList, checkOfferCosts } from "./upsell.js";
import { giftFilters } from "./sales-filters.js";
import {
  extensionSections,
  extensionPolicy,
  uuidPattern,
} from "./commerce-extensions.js";

const percent = z.number().finite().min(0).max(100);
const schemas = {
  families: z.object({
    enabled: z.boolean(),
    maxMembers: z.number().int().min(2).max(50),
  }),
  "family-bonuses": z.object({
    enabled: z.boolean(),
    earnPercent: percent,
    maxSpendPercent: percent,
    spendRole: z.enum(["owner", "all"]),
  }),
  gifts: z.object({ enabled: z.boolean() }),
  upsell: z
    .object({
      enabled: z.boolean(),
      minPrice: z.number().finite().min(0.01).max(1000),
      maxPrice: z.number().finite().min(0.01).max(1000),
      productIds: z.array(z.string().min(1).max(200)).max(200),
      offers: offerList.optional(),
      automatic: z.boolean().optional(),
    })
    .refine((p) => p.maxPrice >= p.minPrice, "Qiymət aralığı düzgün deyil."),
  "telegram-catalog": z.object({
    enabled: z.boolean(),
    stockOut: z.boolean(),
    restock: z.boolean(),
    newProduct: z.boolean(),
    priceChange: z.boolean(),
    campaign: z.boolean(),
  }),
  "telegram-orders": z.object({
    enabled: z.boolean(),
    newOrder: z.boolean(),
    statusChange: z.boolean(),
    commands: z.boolean(),
  }),
};
const queries = {
  families: `SELECT f.id,f.name,f.active,f.balance_points,f.debt_points,f.created_at,c.name AS owner,(SELECT count(*) FROM family_members m WHERE m.family_id=f.id) AS member_count FROM families f JOIN customers c ON c.id=f.owner_id WHERE (f.name ILIKE $1 OR f.id::text ILIKE $1 OR c.name ILIKE $1) ORDER BY f.created_at DESC LIMIT $2 OFFSET $3`,
  "family-bonuses": `SELECT l.id,f.name AS family,c.name AS customer,o.number,l.amount,l.kind,l.balance_after,l.debt_after,l.created_at FROM family_bonus_ledger l JOIN families f ON f.id=l.family_id LEFT JOIN customers c ON c.id=l.customer_id LEFT JOIN orders o ON o.id=l.order_id WHERE (f.name ILIKE $1 OR c.name ILIKE $1 OR o.number::text ILIKE $1) ORDER BY l.id DESC LIMIT $2 OFFSET $3`,
  "telegram-catalog": `SELECT id,event_type,status,attempts,last_error,created_at,sent_at FROM telegram_outbox WHERE bot='catalog' AND (event_type ILIKE $1 OR status ILIKE $1) ORDER BY id DESC LIMIT $2 OFFSET $3`,
  "telegram-orders": `SELECT id,event_type,status,attempts,last_error,created_at,sent_at FROM telegram_outbox WHERE bot='orders' AND (event_type ILIKE $1 OR status ILIKE $1) ORDER BY id DESC LIMIT $2 OFFSET $3`,
};
export const extensionsAdmin = Router();
extensionsAdmin.use("/:section", (req, res, next) => {
  if (!extensionSections.includes(req.params.section))
    fail(404, "Bölmə tapılmadı.");
  if (
    !can(
      req.admin,
      req.params.section,
      req.method === "GET" ? "read" : "update",
    )
  )
    fail(403, "İcazə yoxdur.");
  res.set("Cache-Control", "no-store");
  next();
});
const productSelect = `SELECT id,data->>'name' AS name,data->>'price' AS price,data->>'image' AS image,
  data->>'active' AS active FROM entities WHERE collection='products' AND deleted_at IS NULL`;
extensionsAdmin.get("/upsell", async (req, res) => {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
    limit = 30;
  const { rows } = await pool.query(
    `${productSelect} AND (id ILIKE $1 OR data->>'name' ILIKE $1)
    ORDER BY position,id LIMIT $2 OFFSET $3`,
    [
      "%" + String(req.query.q || "").slice(0, 100) + "%",
      limit + 1,
      (page - 1) * limit,
    ],
  );
  const result = {
    rows: rows.slice(0, limit),
    page,
    hasMore: rows.length > limit,
  };
  if (req.query.picker === "1") return res.json(result);
  const settings = await extensionPolicy("upsell"),
    offers = settings.offers || [];
  const ids = [
    ...(settings.productIds || []),
    ...offers.flatMap((r) => [r.mainId, r.productId]),
  ];
  const [selected, stats] = await Promise.all([
    pool.query(`${productSelect} AND id=ANY($1::text[])`, [ids]),
    pool.query(
      `SELECT i.upsell_offer_id AS id,count(distinct o.id)::integer AS orders,
    sum(i.quantity)::integer AS units,sum(i.quantity::bigint*i.unit_cents) AS cents
    FROM order_items i JOIN orders o ON o.id=i.order_id
    WHERE i.upsell_offer_id=ANY($1::uuid[]) AND o.payment_status='paid'
    GROUP BY i.upsell_offer_id`,
      [offers.map((o) => o.id)],
    ),
  ]);
  res.json({ ...result, settings, selected: selected.rows, stats: stats.rows });
});
extensionsAdmin.get("/gifts", async (req, res) => {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
    limit = 25;
  const { where, values } = giftFilters(req.query);
  const { rows } = await pool.query(
    `SELECT g.id,g.order_id,o.number,o.total_cents,s.name AS sender,s.email AS sender_email,
    s.public_id AS sender_number,r.name AS recipient,r.email AS recipient_email,r.public_id AS recipient_number,
    g.mode,g.anonymous,g.status,o.payment_status,g.created_at,g.ready_at,g.claimed_at,
    count(*) FILTER (WHERE g.ready_at IS NOT NULL) OVER()::int AS sent_count,
    count(*) FILTER (WHERE g.claimed_at IS NOT NULL) OVER()::int AS received_count,
    sum(o.total_cents) FILTER (WHERE o.payment_status='paid') OVER() AS paid_value,
    (SELECT jsonb_agg(jsonb_build_object('name',i.name,'variant',i.variant_name,'quantity',i.quantity,'cents',i.unit_cents,'image',p.data->>'image') ORDER BY i.id)
       FROM order_items i LEFT JOIN entities p ON p.collection='products' AND p.id=i.product_id WHERE i.order_id=o.id) AS items,
    (SELECT jsonb_agg(jsonb_build_object('status',h.status,'time',h.created_at) ORDER BY h.id)
       FROM order_history h WHERE h.order_id=o.id) AS history, count(*) OVER() AS total_count
    FROM order_gifts g JOIN confirmed_orders o ON o.id=g.order_id JOIN customers s ON s.id=g.sender_id
    LEFT JOIN customers r ON r.id=g.recipient_id WHERE ${where} ORDER BY g.created_at DESC,g.id
    LIMIT 25 OFFSET $${values.length + 1}`,
    [...values, (page - 1) * limit],
  );
  const total = Number(rows[0]?.total_count || 0);
  res.json({
    rows,
    total,
    page,
    hasMore: page * limit < total,
    summary: { sent: rows[0]?.sent_count || 0, received: rows[0]?.received_count || 0, paid: rows[0]?.paid_value || 0 },
    settings: await extensionPolicy("gifts"),
  });
});
extensionsAdmin.get("/:section", async (req, res) => {
  const section = req.params.section,
    page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
    limit = 30;
  const rows = (
    await pool.query(queries[section], [
      `%${String(req.query.q || "").slice(0, 100)}%`,
      limit + 1,
      (page - 1) * limit,
    ])
  ).rows;
  const integrations = section.startsWith("telegram-")
    ? {
        tokenConfigured:
          section === "telegram-catalog"
            ? !!process.env.TELEGRAM_CATALOG_BOT_TOKEN
            : !!process.env.TELEGRAM_ADMIN_BOT_TOKEN,
        chatConfigured:
          section === "telegram-catalog"
            ? !!process.env.TELEGRAM_CATALOG_CHAT_ID
            : !!process.env.TELEGRAM_ADMIN_CHAT_ID,
        adminMappingConfigured:
          section === "telegram-orders"
            ? !!process.env.TELEGRAM_ADMIN_USERS
            : undefined,
      }
    : undefined;
  res.json({
    settings: await extensionPolicy(section),
    rows: rows.slice(0, limit),
    page,
    hasMore: rows.length > limit,
    integrations,
  });
});
extensionsAdmin.patch("/:section", async (req, res) => {
  const section = req.params.section,
    result = schemas[section].safeParse(req.body);
  if (!result.success) fail(422, "Parametrləri yoxlayın.");
  const data = result.data;
  await transaction(async (client) => {
    if (section === "upsell") {
      const before = (
        await client.query(
          "SELECT data FROM extension_settings WHERE section='upsell' FOR UPDATE",
        )
      ).rows[0].data;
      data.offers ??= before.offers || [];
      data.automatic ??= before.automatic ?? true;
      const previous = new Map((before.offers || []).map((o) => [o.id, o]));
      for (const rule of data.offers) {
        const prev = previous.get(rule.id);
        if (
          prev &&
          (prev.productId !== rule.productId || prev.mainId !== rule.mainId)
        )
          fail(422, "Məhsul dəyişdikdə yeni təklif yaradın.");
      }
      data.productIds = [...new Set(data.productIds)];
      const ids = new Set([
        ...data.productIds,
        ...data.offers.flatMap((o) => [o.mainId, o.productId]),
      ]);
      const { rows } = await client.query(
        "SELECT id,data FROM entities WHERE collection='products' AND deleted_at IS NULL AND id=ANY($1::text[])",
        [[...ids]],
      );
      if (ids.size !== rows.length)
        fail(422, "Silinmiş məhsulları təkliflərdən çıxarın.");
      checkOfferCosts(data.offers, rows);
    }
    if (section === "telegram-catalog")
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('telegram-catalog-scan',0))",
      );
    await client.query(
      "UPDATE extension_settings SET data=$2,updated_at=now() WHERE section=$1",
      [section, data],
    );
    if (section === "telegram-catalog" && !data.enabled)
      await client.query(
        "DELETE FROM telegram_catalog_snapshot WHERE entity_key='__initialized'",
      );
    // Explicitly disable already queued work; an in-flight request is never replayed.
    if (section.startsWith("telegram-") && !data.enabled)
      await client.query(
        "UPDATE telegram_outbox SET status='skipped',last_error='disabled' WHERE bot=$1 AND status='queued'",
        [section === "telegram-catalog" ? "catalog" : "orders"],
      );
    await audit(
      client,
      req.admin,
      "extension_settings_updated",
      section,
      "main",
      { settings: data },
    );
  });
  res.json({ ok: true, settings: data });
});
extensionsAdmin.get("/families/:id/members", async (req, res) => {
  if (!uuidPattern.test(req.params.id)) fail(404, "Ailə tapılmadı.");
  res.json({
    rows: (
      await pool.query(
        "SELECT c.id,c.name,m.joined_at FROM family_members m JOIN customers c ON c.id=m.customer_id WHERE m.family_id=$1 ORDER BY m.joined_at",
        [req.params.id],
      )
    ).rows,
  });
});
extensionsAdmin.patch("/families/:id", async (req, res) => {
  if (!uuidPattern.test(req.params.id) || typeof req.body.active !== "boolean")
    fail(422, "Məlumat düzgün deyil.");
  await transaction(async (client) => {
    if (
      !(
        await client.query("UPDATE families SET active=$2 WHERE id=$1", [
          req.params.id,
          req.body.active,
        ])
      ).rowCount
    )
      fail(404, "Ailə tapılmadı.");
    await audit(
      client,
      req.admin,
      "family_status_changed",
      "families",
      req.params.id,
      { active: req.body.active },
    );
  });
  res.json({ ok: true });
});
