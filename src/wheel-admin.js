import { legalLock } from "./legal-core.js";
import { Router } from "express";
import { pool, transaction, audit, fail } from "./db.js";
import { requirePermission } from "./modules.js";
import { getWheelSettings, validateWheel } from "./wheel-settings.js";
import { changed } from "./events.js";
import { wheelRuntime } from "./wheel-settings.js";
import { selectWheelPrize } from "./lucky-wheel.js";
import { exportQuery, sendTable } from "./table-export.js";
export const wheelAdmin = Router();
wheelAdmin.get("/history", requirePermission("wheel"), async (req, res) => {
  const page = Number(req.query.page || 1),
    limit = 20;
  const request = req.query.format ? exportQuery(req.query) : null;
  const query = request ? request.filters : req.query;
  if (!Number.isInteger(page) || page < 1 || page > 100000)
    fail(422, "Səhifə düzgün deyil.");
  const values = [],
    where = [];
  const add = (sql, v) => {
    values.push(v);
    where.push(sql.replace("?", `$${values.length}`));
  };
  if (query.q) {
    if (String(query.q).length > 120) fail(422, "Axtarış çox uzundur.");
    add(
      "(c.name ILIKE ? OR c.email ILIKE $" +
        (values.length + 1) +
        " OR c.id::text ILIKE $" +
        (values.length + 1) +
        ")",
      "%" + String(query.q) + "%",
    );
  }
  if (query.prize) add("s.prize_key=?", String(query.prize).slice(0, 40));
  for (const [key, op] of [
    ["from", ">="],
    ["to", "<"],
  ])
    if (query[key]) {
      if (
        typeof query[key] !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(query[key]) ||
        !Number.isFinite(Date.parse(query[key])) ||
        new Date(query[key] + "T00:00:00Z").toISOString().slice(0, 10) !==
          query[key]
      )
        fail(422, "Tarix düzgün deyil.");
      add(
        `s.created_at ${op} (?::date${key === "to" ? "+interval '1 day'" : ""}) AT TIME ZONE 'Asia/Baku'`,
        query[key],
      );
    }
  const clause = where.length ? " WHERE " + where.join(" AND ") : "",
    base = " FROM lucky_spins s JOIN customers c ON c.id=s.customer_id";
  if (request)
    return sendTable(
      res,
      request,
      {
        file: "wheel-history",
        id: "s.id",
        order: "s.created_at DESC,s.id",
        values,
        sql:
          "SELECT s.id,s.customer_id,s.prize->>'name' prize,s.claim_status,s.created_at,s.campaign_version,c.name" +
          base +
          (clause || " WHERE TRUE"),
        columns: [
          ["name", "İstifadəçi", "text", 30],
          ["customer_id", "İstifadəçi ID-si", "text", 42],
          ["created_at", "İştirak tarixi", "date"],
          ["prize", "Mükafat", "text", 34],
          ["claim_status", "Status", "status", 25],
          ["campaign_version", "Kampaniya versiyası"],
          ["id", "Əməliyyat ID-si", "text", 42],
        ],
      },
      (client, details) =>
        audit(client, req.admin, "exported", "wheel", "history", details),
    );
  const count = (
    await pool.query("SELECT count(*)::int AS total" + base + clause, values)
  ).rows[0].total;
  const items = (
    await pool.query(
      "SELECT s.id,s.customer_id,s.prize,s.prize_key,s.claim_status,s.created_at,s.campaign_version,c.name" +
        base +
        clause +
        " ORDER BY s.created_at DESC,s.id LIMIT $" +
        (values.length + 1) +
        " OFFSET $" +
        (values.length + 2),
      [...values, limit, (page - 1) * limit],
    )
  ).rows;
  res.json({ items, total: count, page, pageSize: limit });
});
wheelAdmin.post(
  "/test-spin",
  requirePermission("wheel", "update"),
  async (req, res) => {
    const settings = validateWheel(
      req.body?.settings || (await getWheelSettings()),
    );
    res.json({
      simulated: true,
      prize: selectWheelPrize(undefined, settings.prizes),
      message:
        "Test nəticəsidir. Real mükafat və balans əməliyyatı yaradılmadı.",
    });
  },
);
wheelAdmin.get("/", requirePermission("wheel"), async (req, res) => {
  const [settings, stats, history] = await Promise.all([
    getWheelSettings(),
    pool.query(
      "SELECT count(*)::int AS spins,count(*) FILTER(WHERE created_at>=(date_trunc('day',now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku'))::int AS today,count(*) FILTER(WHERE prize->>'kind'<>'empty')::int AS winners,coalesce(sum(bonus_points),0)::bigint AS bonus_points,coalesce(sum(coalesce((prize->>'valueCents')::numeric,CASE WHEN prize->>'kind'='bonus' THEN bonus_points ELSE 0 END)),0) AS valued_cents,count(*) FILTER(WHERE prize->>'kind' IN ('uc','coupon') AND NOT prize ? 'valueCents')::int AS unvalued FROM lucky_spins",
    ),
    pool.query(
      "SELECT s.id,s.prize,s.bonus_points,s.claim_status,s.created_at,c.name FROM lucky_spins s JOIN customers c ON c.id=s.customer_id ORDER BY s.created_at DESC LIMIT 100",
    ),
  ]);
  res.json({
    settings,
    runtime: wheelRuntime(settings),
    stats: stats.rows[0],
    items: history.rows,
  });
});
wheelAdmin.put("/", requirePermission("wheel", "update"), async (req, res) => {
  const value = validateWheel(req.body);
  await transaction(async (client) => {
    await legalLock(client);
    const current = await getWheelSettings(client, true);
    if (
      req.body.campaignVersion !== undefined &&
      req.body.campaignVersion !== current.campaignVersion
    )
      fail(409, "Ayarlar başqa sessiyada dəyişib. Səhifəni yeniləyin.");
    await client.query(
      "INSERT INTO entities(collection,id,data) VALUES('wheel','main',$1) ON CONFLICT(collection,id) DO UPDATE SET data=$1,version=entities.version+1,updated_at=now()",
      [value],
    );
    await audit(client, req.admin, "updated", "wheel", "main");
  });
  changed();
  res.json({ ok: true, settings: await getWheelSettings() });
});
