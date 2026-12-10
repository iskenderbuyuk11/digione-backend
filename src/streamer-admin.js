import { Router } from "express";
import { z } from "zod";
import { pool, transaction, audit, fail } from "./db.js";
import { requirePermission } from "./modules.js";
import { events } from "./events.js";
import {
  parse,
  contentSchemaFor,
  activity,
  streamerCatalog,
  widgetTypes,
  defaultTexts,
} from "./streamer-core.js";
import { config } from "./config.js";
export const streamerAdmin = Router();
streamerAdmin.get(
  "/streamers",
  requirePermission("streamers"),
  async (req, res) => {
    const q = String(req.query.q || "").slice(0, 100),
      page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
      limit = 25;
    const where =
      "WHERE ($1='' OR s.username ILIKE '%'||$1||'%' OR s.email ILIKE '%'||$1||'%' OR s.first_name ILIKE '%'||$1||'%')";
    const rows = (
      await pool.query(
        `SELECT s.id,s.customer_id,s.first_name,s.last_name,s.email,s.phone,s.platform,s.username,s.active,s.partnership_approved,s.email_verified_at,s.created_at,(SELECT count(*)::int FROM streamer_widgets w WHERE w.streamer_id=s.id) AS widgets,(SELECT count(*)::int FROM streamer_widgets w JOIN streamer_widget_types t ON t.id=w.type_id WHERE w.streamer_id=s.id AND w.active AND t.enabled AND s.active AND s.email_verified_at IS NOT NULL) AS active_widgets FROM streamers s ${where} ORDER BY s.created_at DESC LIMIT $2 OFFSET $3`,
        [q, limit, (page - 1) * limit],
      )
    ).rows;
    const total = Number(
      (await pool.query(`SELECT count(*) FROM streamers s ${where}`, [q]))
        .rows[0].count,
    );
    res.json({ items: rows, total, page, limit });
  },
);
streamerAdmin.get(
  "/streamers/:id",
  requirePermission("streamers"),
  async (req, res) => {
    const id = parse(z.uuid(), req.params.id);
    const row = (
      await pool.query(
        "SELECT id,customer_id,first_name,last_name,email,phone,platform,username,active,partnership_approved,email_verified_at,created_at FROM streamers WHERE id=$1",
        [id],
      )
    ).rows[0];
    if (!row) fail(404, "Yayımçı tapılmadı.");
    row.widgets = (
      await pool.query(
        "SELECT id,type_id,name,active,config,created_at,updated_at FROM streamer_widgets WHERE streamer_id=$1 ORDER BY created_at DESC",
        [id],
      )
    ).rows;
    res.json({ streamer: row });
  },
);
streamerAdmin.patch(
  "/streamers/:id",
  requirePermission("streamers", "update"),
  async (req, res) => {
    const id = parse(z.uuid(), req.params.id),
      data = parse(
        z
          .object({ active: z.boolean(), partnershipApproved: z.boolean() })
          .strict(),
        req.body,
      );
    await transaction(async (client) => {
      const r = await client.query(
        "UPDATE streamers SET active=$2,partnership_approved=$3,updated_at=now() WHERE id=$1",
        [id, data.active, data.partnershipApproved],
      );
      if (!r.rowCount) fail(404, "Yayımçı tapılmadı.");
      if (!data.active)
        await client.query(
          "DELETE FROM streamer_sessions WHERE streamer_id=$1",
          [id],
        );
      await activity(
        client,
        id,
        "Administrator hesab və tərəfdaşlıq statusunu yenilədi.",
      );
      await audit(client, req.admin, "updated", "streamers", id, data);
    });
    events.emit("streamer");
    res.json({ ok: true });
  },
);
streamerAdmin.get(
  "/streamer-widgets",
  requirePermission("streamer-widgets"),
  async (req, res) =>
    res.json({
      types: (
        await pool.query("SELECT * FROM streamer_widget_types ORDER BY id")
      ).rows.map((row) => ({
        ...row,
        ...widgetTypes.find((type) => type.id === row.id),
      })),
      catalog: await streamerCatalog(),
      defaultTexts,
      site: config.origin,
    }),
);
streamerAdmin.put(
  "/streamer-widgets/:id",
  requirePermission("streamer-widgets", "update"),
  async (req, res) => {
    const d = parse(
      z
        .object({
          enabled: z.boolean(),
          content: contentSchemaFor(req.params.id),
        })
        .strict(),
      req.body,
    );
    await transaction(async (client) => {
      const r = await client.query(
        "UPDATE streamer_widget_types SET enabled=$2,content=$3,updated_at=now() WHERE id=$1",
        [req.params.id, d.enabled, d.content],
      );
      if (!r.rowCount) fail(404, "Widget növü tapılmadı.");
      await audit(
        client,
        req.admin,
        "updated",
        "streamer-widgets",
        req.params.id,
      );
    });
    events.emit("streamer");
    res.json({ ok: true });
  },
);
