import { Router } from "express";
import { z } from "zod";
import { pool, transaction, audit, fail } from "./db.js";
import { can } from "./modules.js";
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
  gifts: `SELECT g.id,o.number,s.name AS sender,r.name AS recipient,g.mode,g.anonymous,g.status,o.payment_status,g.created_at,g.claimed_at FROM order_gifts g JOIN orders o ON o.id=g.order_id JOIN customers s ON s.id=g.sender_id LEFT JOIN customers r ON r.id=g.recipient_id WHERE (o.number::text ILIKE $1 OR s.name ILIKE $1 OR r.name ILIKE $1 OR g.id::text ILIKE $1) ORDER BY g.created_at DESC LIMIT $2 OFFSET $3`,
  upsell: `SELECT id,data->>'name' AS name,data->>'price' AS price,data->>'active' AS active FROM entities WHERE collection='products' AND deleted_at IS NULL AND (id ILIKE $1 OR data->>'name' ILIKE $1) ORDER BY position LIMIT $2 OFFSET $3`,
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
  if (section === "upsell" && data.productIds.length) {
    const known = (
      await pool.query(
        "SELECT id FROM entities WHERE collection='products' AND deleted_at IS NULL AND id=ANY($1::text[])",
        [data.productIds],
      )
    ).rows;
    if (known.length !== new Set(data.productIds).size)
      fail(422, "Məhsul ID-lərindən biri tapılmadı.");
    data.productIds = [...new Set(data.productIds)];
  }
  await transaction(async (client) => {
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
