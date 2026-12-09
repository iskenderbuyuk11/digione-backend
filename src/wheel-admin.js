import {legalLock} from './legal-core.js';
import { Router } from "express";
import { pool, transaction, audit, fail } from "./db.js";
import { requirePermission } from "./modules.js";
import { getWheelSettings, validateWheel } from "./wheel-settings.js";
import { changed } from "./events.js";
export const wheelAdmin = Router();
wheelAdmin.get("/", requirePermission("wheel"), async (req, res) => {
  const [settings, stats, history] = await Promise.all([
    getWheelSettings(),
    pool.query(
      "SELECT count(*)::int AS spins,count(*) FILTER(WHERE prize->>'kind'<>'empty')::int AS winners,coalesce(sum(bonus_points),0)::bigint AS bonus_points,coalesce(sum(coalesce((prize->>'valueCents')::numeric,CASE WHEN prize->>'kind'='bonus' THEN bonus_points ELSE 0 END)),0) AS valued_cents,count(*) FILTER(WHERE prize->>'kind' IN ('uc','coupon') AND NOT prize ? 'valueCents')::int AS unvalued FROM lucky_spins",
    ),
    pool.query(
      "SELECT s.id,s.prize,s.bonus_points,s.claim_status,s.created_at,c.name FROM lucky_spins s JOIN customers c ON c.id=s.customer_id ORDER BY s.created_at DESC LIMIT 100",
    ),
  ]);
  res.json({ settings, stats: stats.rows[0], items: history.rows });
});
wheelAdmin.put("/", requirePermission("wheel", "update"), async (req, res) => {
  const value = validateWheel(req.body);
  await transaction(async (client) => {
    await legalLock(client);
    await client.query(
      "INSERT INTO entities(collection,id,data) VALUES('wheel','main',$1) ON CONFLICT(collection,id) DO UPDATE SET data=$1,version=entities.version+1,updated_at=now()",
      [value],
    );
    await audit(client, req.admin, "updated", "wheel", "main");
  });
  changed();
  res.json({ ok: true });
});
