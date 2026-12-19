import { Router } from "express";
import { z } from "zod";
import { audit, fail, pool, transaction } from "./db.js";
import { can, requirePermission } from "./modules.js";
import { adjustBonus } from "./commerce.js";
import { queueReward, rewardConfig, rewardDashboard, rewardSignals } from "./reward-program.js";

export const rewardAdmin = Router();
rewardAdmin.use(requirePermission("rewards"));
const update = requirePermission("rewards", "update");
const groups = ["referrals", "daily", "achievements"];
const parse = (schema, body) => {
  const result = schema.safeParse(body);
  if (!result.success) fail(422, result.error.issues[0]?.message || "Məlumatları yoxlayın.");
  return result.data;
};
const settingsSchema = z.object({
  version: z.number().int().positive(),
  referrals: z.boolean(),
  daily: z.boolean(),
  achievements: z.boolean(),
  dailyLimit: z.number().int().min(1).max(10000),
  referralLimit: z.number().int().min(1).max(10000),
  referralsPerDay: z.number().int().min(1).max(100),
  sectionOrder: z.array(z.enum(groups)).length(3).refine((v) => new Set(v).size === 3),
});
const definitionSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  group_key: z.enum(groups),
  signal: z.string(),
  title: z.string().trim().min(2).max(100),
  description: z.string().trim().min(2).max(300),
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/),
  target: z.number().int().min(1).max(100000000),
  points: z.number().int().min(1).max(10000),
  position: z.number().int().min(0).max(10000),
  active: z.boolean(),
}).refine((d) => rewardSignals[d.group_key].includes(d.signal) &&
  (!["registration", "all"].includes(d.signal) || d.target === 1),
  "Hədəf seçilmiş şərtə uyğun deyil.");

rewardAdmin.get("/", async (req, res) => {
  const result = await rewardConfig();
  const stats = (await pool.query(`
    SELECT (SELECT count(*)::int FROM reward_referrals) AS referrals,
      (SELECT count(*)::int FROM reward_claims WHERE revoked_at IS NULL) AS claims,
      (SELECT coalesce(sum(points),0)::float8 FROM reward_claims WHERE revoked_at IS NULL) AS points,
      (SELECT count(*)::int FROM bonus_terms_acceptances) AS acceptances,
      (SELECT count(*)::int FROM reward_referrals WHERE blocked_reason IS NOT NULL) AS flagged
  `)).rows[0];
  res.json({
    ...result, stats, signals: rewardSignals,
    canAdjust: can(req.admin, "bonus", "update"),
    canBlockCustomer: can(req.admin, "customers", "update"),
  });
});

rewardAdmin.put("/settings", update, async (req, res) => {
  const { version, ...data } = parse(settingsSchema, req.body);
  await transaction(async (client) => {
    const result = await client.query(
      "UPDATE reward_program_settings SET data=$1,version=version+1 WHERE id AND version=$2",
      [data, version],
    );
    if (!result.rowCount) fail(409, "Parametrlər dəyişib. Səhifəni yeniləyin.");
    await client.query(`
      INSERT INTO reward_reconcile_queue(customer_id)
      SELECT r.invitee_id FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id WHERE c.email_verified_at IS NOT NULL AND r.blocked_reason IS NULL
      ON CONFLICT(customer_id) DO UPDATE SET queued_at=clock_timestamp()
    `);
    await audit(client, req.admin, "settings_updated", "rewards", "main", data);
  });
  res.json({ ok: true });
});

async function saveDefinition(req, res) {
  const data = parse(definitionSchema, req.body);
  if (req.params.id && req.params.id !== data.id) fail(422, "Tapşırıq ID-si dəyişdirilə bilməz.");
  await transaction(async (client) => {
    const existing = (await client.query(
      "SELECT * FROM reward_definitions WHERE id=$1 FOR UPDATE", [data.id],
    )).rows[0];
    if (req.params.id && (!existing || existing.deleted_at)) fail(404, "Tapşırıq tapılmadı.");
    if (!req.params.id && existing) fail(409, "Bu ID artıq istifadə olunub.");
    if (existing && existing.group_key !== data.group_key)
      fail(422, "Mövcud tapşırığın bölməsi dəyişdirilə bilməz.");
    await client.query(`
      INSERT INTO reward_definitions(id,group_key,signal,title,description,icon,target,points,position,active)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(id) DO UPDATE SET signal=excluded.signal,title=excluded.title,
        description=excluded.description,icon=excluded.icon,target=excluded.target,
        points=excluded.points,position=excluded.position,active=excluded.active
    `, [data.id,data.group_key,data.signal,data.title,data.description,data.icon,data.target,data.points,data.position,data.active]);
    if (data.group_key === "referrals")
      await client.query(`
        INSERT INTO reward_reconcile_queue(customer_id)
        SELECT r.invitee_id FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id WHERE c.email_verified_at IS NOT NULL AND r.blocked_reason IS NULL
        ON CONFLICT(customer_id) DO UPDATE SET queued_at=clock_timestamp()
      `);
    await audit(client, req.admin, existing ? "definition_updated" : "definition_created", "rewards", data.id, data);
  });
  res.status(req.params.id ? 200 : 201).json({ ok: true });
}
rewardAdmin.post("/definitions", requirePermission("rewards", "create"), saveDefinition);
rewardAdmin.put("/definitions/:id", update, saveDefinition);
rewardAdmin.delete("/definitions/:id", requirePermission("rewards", "delete"), async (req, res) => {
  await transaction(async (client) => {
    const result = await client.query(
      "UPDATE reward_definitions SET active=false,deleted_at=now() WHERE id=$1 AND deleted_at IS NULL",
      [req.params.id],
    );
    if (!result.rowCount) fail(404, "Tapşırıq tapılmadı.");
    await audit(client, req.admin, "definition_archived", "rewards", req.params.id);
  });
  res.json({ ok: true });
});

rewardAdmin.get("/records/:kind", async (req, res) => {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1));
  const query = {
    referrals: `SELECT r.invitee_id,r.inviter_id,r.created_at,r.blocked_reason,r.verified_at AS legacy_verified_at,c.email_verified_at AS verified_at,c.name AS customer,p.name AS inviter FROM reward_referrals r
      JOIN customers c ON c.id=r.invitee_id JOIN customers p ON p.id=r.inviter_id
      WHERE ($1='' OR c.name ILIKE '%'||$1||'%' OR p.name ILIKE '%'||$1||'%' OR c.id::text=$1)
      ORDER BY r.created_at DESC,r.invitee_id`,
    security: `SELECT r.*,c.name AS customer,c.active AS customer_active,p.name AS inviter FROM reward_referrals r
      JOIN customers c ON c.id=r.invitee_id JOIN customers p ON p.id=r.inviter_id
      WHERE r.blocked_reason IS NOT NULL AND ($1='' OR c.id::text=$1 OR c.name ILIKE '%'||$1||'%')
      ORDER BY r.created_at DESC,r.invitee_id`,
    history: `SELECT r.*,c.name,d.title FROM reward_claims r JOIN customers c ON c.id=r.customer_id
      JOIN reward_definitions d ON d.id=r.definition_id
      WHERE ($1='' OR c.name ILIKE '%'||$1||'%' OR c.id::text=$1 OR d.title ILIKE '%'||$1||'%')
      ORDER BY r.claimed_at DESC,r.id`,
    ledger: `SELECT l.id,l.customer_id,c.name,l.amount,l.reason,l.created_at
      FROM bonus_ledger l JOIN customers c ON c.id=l.customer_id
      WHERE ($1='' OR c.name ILIKE '%'||$1||'%' OR c.id::text=$1 OR l.reason ILIKE '%'||$1||'%')
      ORDER BY l.created_at DESC,l.id`,
  }[req.params.kind];
  if (!Object.hasOwn({ referrals: 1, security: 1, history: 1, ledger: 1 }, req.params.kind))
    fail(404, "Bölmə tapılmadı.");
  const result = await pool.query(query + " LIMIT 21 OFFSET $2", [String(req.query.q || "").slice(0, 100), (page - 1) * 20]);
  res.json({ page, more: result.rowCount > 20, items: result.rows.slice(0, 20) });
});

rewardAdmin.get("/progress/:id", async (req, res) => {
  const id = parse(z.uuid(), req.params.id);
  const customer = (await pool.query("SELECT id,name FROM customers WHERE id=$1", [id])).rows[0];
  if (!customer) fail(404, "Müştəri tapılmadı.");
  const program = await rewardDashboard(id, 1, { createInvite: false });
  res.json({ customer, daily: program.daily, achievements: program.achievements, totals: program.totals });
});

rewardAdmin.post("/adjustments", requirePermission("bonus","update"), async (req, res) => {
  const data = parse(z.object({
    customerId: z.uuid(),
    amount: z.number().int().min(-10000000).max(10000000),
    reason: z.string().trim().min(5).max(300),
  }), req.body);
  await transaction((client) => adjustBonus(client, data.customerId, data.amount, data.reason, req.admin));
  res.json({ ok: true });
});

rewardAdmin.patch("/referrals/:id", update, async (req, res) => {
  const id = parse(z.uuid(), req.params.id);
  const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(300) }), req.body);
  await transaction(async (client) => {
    await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [id]);
    const result = await client.query("UPDATE reward_referrals SET blocked_reason=$2 WHERE invitee_id=$1", [id, reason]);
    if (!result.rowCount) fail(404, "Referal tapılmadı.");
    await queueReward(client, id);
    await audit(client, req.admin, "referral_blocked", "rewards", id, { reason });
  });
  res.json({ ok: true });
});
