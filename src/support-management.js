import { Router } from "express";
import { z } from "zod";
import { pool, transaction, audit, fail } from "./db.js";
import { passwordHash, passwordValid } from "./security.js";
import { supportRoleIds } from "./modules.js";
import { lockStaffActor } from "./staff-admin.js";
export const supportManagement = Router();
supportManagement.use((req, res, next) =>
  req.admin?.role_id === "super_admin"
    ? next()
    : res.status(403).json({ error: "Yalnız Super Admin idarə edə bilər." }),
);
const fields = z.object({
  name: z.string().trim().min(3).max(120),
  email: z
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  active: z.boolean(),
  avatar: z
    .string()
    .max(2048)
    .refine((s) => !s || /^\/uploads\/[a-zA-Z0-9_.-]+$/.test(s)),
  password: z.string().max(128).optional(),
  role_id: z.enum(supportRoleIds).optional(),
});
async function lockSupportManager(client, req, action) {
  const actor = await lockStaffActor(client, req, action);
  if (actor.role_id !== "super_admin")
    fail(403, "Yalnız Super Admin idarə edə bilər.");
  return actor;
}

async function revokeSupportAccess(client, id) {
  await client.query("DELETE FROM support_sessions WHERE admin_id=$1", [id]);
  await client.query("DELETE FROM support_google_states WHERE admin_id=$1", [
    id,
  ]);
  await client.query("DELETE FROM sessions WHERE admin_id=$1", [id]);
}
supportManagement.get("/", async (req, res) => {
  const rows = (
    await pool.query(
      `SELECT a.id,a.name,a.email,a.avatar,a.active,a.created_at,o.last_seen_at,(a.google_subject IS NOT NULL) AS google_linked,(SELECT count(DISTINCT conversation_id)::int FROM chat_messages WHERE operator_id=a.id AND sender='operator') AS answered FROM administrators a LEFT JOIN support_operators o ON o.admin_id=a.id WHERE a.support_only AND a.deleted_at IS NULL ORDER BY a.created_at DESC`,
    )
  ).rows;
  res.json({ items: rows });
});
async function save(req, res) {
  const result = fields.safeParse(req.body);
  if (!result.success)
    fail(422, "Ad, Gmail ünvanı, status və profil şəklini yoxlayın.");
  const v = result.data;
  if (!/@gmail\.com$/.test(v.email))
    fail(422, "Operator üçün Gmail ünvanı daxil edin.");
  if ((!req.params.id || v.password) && !passwordValid(v.password || ""))
    fail(422, "Ən azı 14 simvolluq təhlükəsiz ilkin şifrə daxil edin.");
  const encrypted = v.password ? await passwordHash(v.password) : null;
  const id = await transaction(async (client) => {
    const actor = await lockSupportManager(
      client,
      req,
      req.params.id ? "update" : "create",
    );
    let id = req.params.id;
    if (id) {
      const old = (
        await client.query(
          "SELECT * FROM administrators WHERE id=$1 AND support_only AND deleted_at IS NULL FOR UPDATE",
          [id],
        )
      ).rows[0];
      if (!old) fail(404, "Operator tapılmadı.");
      await client.query(
        "UPDATE administrators SET name=$2,email=$3,avatar=$4,active=$5,password_hash=coalesce($6,password_hash),google_subject=CASE WHEN email=$3 THEN google_subject ELSE NULL END,role_id=coalesce($7,role_id),updated_at=now() WHERE id=$1",
        [
          id,
          v.name,
          v.email,
          v.avatar || null,
          v.active,
          encrypted,
          v.role_id ?? null,
        ],
      );
    } else {
      id = (
        await client.query(
          "INSERT INTO administrators(name,email,password_hash,role_id,avatar,active,support_only) VALUES($1,$2,$3,$4,$5,$6,true) RETURNING id",
          [
            v.name,
            v.email,
            encrypted,
            v.role_id ?? "support_operator",
            v.avatar || null,
            v.active,
          ],
        )
      ).rows[0].id;
    }
    await revokeSupportAccess(client, id);
    await audit(
      client,
      actor,
      "support_operator_saved",
      "support-operators",
      id,
    );
    return id;
  });
  res.json({ id });
}
supportManagement.post("/", save);
supportManagement.put("/:id", save);
supportManagement.patch("/:id", async (req, res) => {
  if (!z.uuid().safeParse(req.params.id).success)
    fail(404, "Operator tapılmadı.");
  if (typeof req.body.active !== "boolean")
    fail(422, "Hesabın statusunu seçin.");
  await transaction(async (client) => {
    const actor = await lockSupportManager(client, req, "update");
    const id = req.params.id;
    const row = await client.query(
      "UPDATE administrators SET active=$2,updated_at=now() WHERE id=$1 AND support_only AND deleted_at IS NULL RETURNING id",
      [id, req.body.active],
    );
    if (!row.rowCount) fail(404, "Operator tapılmadı.");
    await revokeSupportAccess(client, id);
    await audit(client, actor, "updated", "support-operators", id, {
      active: req.body.active,
    });
  });
  res.json({ ok: true });
});
supportManagement.delete("/:id", async (req, res) => {
  await transaction(async (client) => {
    const actor = await lockSupportManager(client, req, "delete");
    const row = await client.query(
      "UPDATE administrators SET active=false,deleted_at=now(),updated_at=now() WHERE id=$1 AND support_only AND deleted_at IS NULL RETURNING id",
      [req.params.id],
    );
    if (!row.rowCount) fail(404, "Operator tapılmadı.");
    await revokeSupportAccess(client, req.params.id);
    await audit(client, actor, "deleted", "support-operators", req.params.id);
  });
  res.json({ ok: true });
});
