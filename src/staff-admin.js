import { Router } from "express";
import { z } from "zod";
import { audit, fail, pool, transaction } from "./db.js";
import { can, requirePermission, supportRoleIds } from "./modules.js";
import { passwordHash, passwordValid } from "./security.js";

export const staffAdmin = Router();
const supportRoles = new Set(supportRoleIds);
const account = z.object({
  name: z.string().trim().min(3).max(120),
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase()),
  role_id: z.string().min(1).max(60),
  active: z.boolean(),
  password: z.string().max(128).refine(passwordValid),
});
const adminColumns = `a.id,a.name,a.email,a.avatar,a.active,a.role_id,r.name AS role_name,
  (a.mfa_secret IS NOT NULL) AS mfa_enabled,a.created_at`;
const activeAdmin = "NOT a.support_only AND a.deleted_at IS NULL";
const pagination = (req) => {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
};
const searchTerm = (value) =>
  "%" +
  String(value || "")
    .trim()
    .slice(0, 120)
    .replace(/[\\%_]/g, "\\$&") +
  "%";
const isSuper = (actor) => actor?.role_id === "super_admin";
const canManageRole = (actor, roleId, permissions) =>
  !supportRoles.has(roleId) &&
  (isSuper(actor) ||
    (roleId !== "super_admin" &&
      Object.entries(permissions || {}).every(([module, actions]) =>
        actions.every(
          (action) =>
            !can({ role_id: roleId, permissions }, module, action) ||
            can(actor, module, action),
        ),
      )));

// Serialize role changes with account mutations and recheck the actor after waiting.
export async function lockStaffActor(client, req, action) {
  await client.query("SELECT pg_advisory_xact_lock(891075)");
  const {
    rows: [actor],
  } = await client.query(
    `SELECT a.id,a.name,a.role_id,r.permissions FROM administrators a
     JOIN roles r ON r.id=a.role_id WHERE a.id=$1 AND a.active AND ${activeAdmin}`,
    [req.admin.id],
  );
  if (!can(actor, "administrators", action))
    fail(403, "Bu əməliyyat üçün səlahiyyətiniz yoxdur.");
  return actor;
}

staffAdmin.get("/staff", async (req, res) => {
  const admins = can(req.admin, "administrators");
  const support = isSuper(req.admin);
  if (!admins && !support)
    fail(403, "Heyətə baxmaq üçün səlahiyyətiniz yoxdur.");
  const { page, limit, offset } = pagination(req);
  const q = searchTerm(req.query.q);
  const role = String(req.query.role || "").slice(0, 60);
  const status = ["active", "inactive"].includes(req.query.status)
    ? req.query.status
    : "";
  const kind = ["admin", "support"].includes(req.query.kind)
    ? req.query.kind
    : "";
  const scope = `a.deleted_at IS NULL AND ((a.support_only AND $1) OR (NOT a.support_only AND $2))`;
  const from = `FROM administrators a JOIN roles r ON r.id=a.role_id`;
  const where = `WHERE ${scope} AND (admin_search_text(a.name) LIKE admin_search_text($3)
    OR admin_search_text(a.email) LIKE admin_search_text($3) OR admin_search_text(r.name) LIKE admin_search_text($3))
    AND ($4='' OR a.role_id=$4) AND ($5='' OR a.active=($5='active'))
    AND ($6='' OR a.support_only=($6='support'))`;
  const args = [support, admins, q, role, status, kind];
  const [count, list, roles] = await Promise.all([
    pool.query(`SELECT count(*) ${from} ${where}`, args),
    pool.query(
      `SELECT ${adminColumns},a.support_only,r.permissions,
      (CASE WHEN a.support_only THEN (SELECT count(DISTINCT conversation_id)::int FROM chat_messages WHERE operator_id=a.id AND sender='operator') END) AS answered,
      o.last_seen_at ${from} LEFT JOIN support_operators o ON o.admin_id=a.id
      ${where} ORDER BY a.created_at DESC,a.id LIMIT $7 OFFSET $8`,
      [...args, limit, offset],
    ),
    pool.query(
      "SELECT id,name,permissions FROM roles ORDER BY protected DESC,name",
    ),
  ]);
  const assignable = roles.rows
    .filter((r) => canManageRole(req.admin, r.id, r.permissions))
    .map(({ id, name }) => ({ id, name }));
  const items = list.rows.map(({ permissions, ...member }) => {
    const manageable = canManageRole(req.admin, member.role_id, permissions);
    return {
      ...member,
      canUpdate: member.support_only
        ? support
        : manageable && (member.role_id !== "super_admin" || member.id === req.admin.id) && can(req.admin, "administrators", "update"),
      canDelete:
        member.id !== req.admin.id && member.role_id !== "super_admin" &&
        (member.support_only
          ? support
          : manageable && can(req.admin, "administrators", "delete")),
    };
  });
  res.json({
    items,
    page,
    limit,
    total: Number(count.rows[0].count),
    assignable,
    roles: roles.rows
      .filter((r) => support || !supportRoles.has(r.id))
      .map(({ id, name }) => ({ id, name, supportOnly: supportRoles.has(id) })),
  });
});

staffAdmin.get(
  "/administrators",
  requirePermission("administrators"),
  async (req, res) => {
    const { page, limit, offset } = pagination(req);
    const result = await pool.query(
      `SELECT ${adminColumns},count(*) OVER() AS full_count FROM administrators a
     JOIN roles r ON r.id=a.role_id WHERE ${activeAdmin} AND (a.name ILIKE $3 OR a.email ILIKE $3 OR r.name ILIKE $3)
     ORDER BY a.created_at LIMIT $1 OFFSET $2`,
      [limit, offset, searchTerm(req.query.q)],
    );
    res.json({
      items: result.rows,
      total: Number(result.rows[0]?.full_count || 0),
      page,
      limit,
    });
  },
);

async function roleForAccount(client, actor, id) {
  const {
    rows: [role],
  } = await client.query("SELECT permissions FROM roles WHERE id=$1", [id]);
  if (!role || supportRoles.has(id))
    fail(422, "Administrator üçün uyğun rol seçin.");
  if (!canManageRole(actor, id, role.permissions))
    fail(403, "Bu rolu təyin etmək üçün səlahiyyətiniz yoxdur.");
}

staffAdmin.post(
  "/administrators",
  requirePermission("administrators", "create"),
  async (req, res) => {
    const result = account.safeParse({ active: true, ...req.body });
    if (!result.success)
      fail(422, "Adı, e-poçtu, rolu və ən azı 14 simvolluq şifrəni yoxlayın.");
    const v = result.data;
    const password = await passwordHash(v.password);
    const row = await transaction(async (client) => {
      const actor = await lockStaffActor(client, req, "create");
      await roleForAccount(client, actor, v.role_id);
      const {
        rows: [created],
      } = await client.query(
        "INSERT INTO administrators(name,email,password_hash,role_id,active) VALUES($1,$2,$3,$4,$5) RETURNING id",
        [v.name, v.email, password, v.role_id, v.active],
      );
      await audit(client, actor, "created", "administrators", created.id, {
        role: v.role_id,
      });
      return created;
    });
    res.status(201).json(row);
  },
);

async function lockTarget(client, actor, id) {
  if (!z.uuid().safeParse(id).success) fail(404, "Administrator tapılmadı.");
  const {
    rows: [target],
  } = await client.query(
    `SELECT a.id,a.name,a.email,a.active,a.role_id,r.permissions FROM administrators a
     JOIN roles r ON r.id=a.role_id WHERE a.id=$1 AND ${activeAdmin} FOR UPDATE OF a`,
    [id],
  );
  if (!target) fail(404, "Administrator tapılmadı.");
  if (!canManageRole(actor, target.role_id, target.permissions))
    fail(403, "Bu hesabı idarə etmək üçün səlahiyyətiniz yoxdur.");
  return target;
}

async function keepSuperAdmin(client, target) {
  if (!target.active || target.role_id !== "super_admin") return;
  const { rowCount } = await client.query(
    `SELECT 1 FROM administrators a WHERE ${activeAdmin} AND a.active AND a.role_id='super_admin' AND a.id<>$1 LIMIT 1`,
    [target.id],
  );
  if (!rowCount) fail(409, "Son aktiv Super Admin hesabı bağlana bilməz.");
}

async function revokeAccess(client, id) {
  await client.query("UPDATE admin_devices SET trusted_until=NULL WHERE admin_id=$1",[id]);
  await client.query("DELETE FROM sessions WHERE admin_id=$1", [id]);
  await client.query("DELETE FROM auth_challenges WHERE admin_id=$1", [id]);
  await client.query("DELETE FROM support_sessions WHERE admin_id=$1", [id]);
  await client.query("DELETE FROM support_google_states WHERE admin_id=$1", [
    id,
  ]);
}

staffAdmin.patch(
  "/administrators/:id",
  requirePermission("administrators", "update"),
  async (req, res) => {
    const result = account.partial().safeParse(req.body);
    if (!result.success) fail(422, "Administrator məlumatlarını yoxlayın.");
    const v = result.data;
    const password = v.password ? await passwordHash(v.password) : null;
    await transaction(async (client) => {
      const actor = await lockStaffActor(client, req, "update");
      const target = await lockTarget(client, actor, req.params.id);
      if (target.role_id === "super_admin" && target.id !== actor.id)
        fail(403, "Başqa Super Admin hesabını dəyişmək olmaz.");
      const role = v.role_id ?? target.role_id;
      const active = v.active ?? target.active;
      const email = v.email ?? target.email;
      const roleChanged = role !== target.role_id;
      if (target.id === actor.id && (!active || roleChanged))
        fail(
          409,
          "Öz hesabınızı deaktiv edə və ya rolunuzu dəyişə bilməzsiniz.",
        );
      if (roleChanged) await roleForAccount(client, actor, role);
      if (!active || roleChanged) await keepSuperAdmin(client, target);
      await client.query(
        `UPDATE administrators SET name=$2,email=$3,role_id=$4,active=$5,
       password_hash=coalesce($6,password_hash),updated_at=now() WHERE id=$1`,
        [target.id, v.name ?? target.name, email, role, active, password],
      );
      if (
        roleChanged ||
        active !== target.active ||
        email !== target.email ||
        password
      )
        await revokeAccess(client, target.id);
      await audit(client, actor, "updated", "administrators", target.id, {
        role,
        active,
      });
    });
    res.json({ ok: true });
  },
);

staffAdmin.delete(
  "/administrators/:id",
  requirePermission("administrators", "delete"),
  async (req, res) => {
    await transaction(async (client) => {
      const actor = await lockStaffActor(client, req, "delete");
      const target = await lockTarget(client, actor, req.params.id);
      if (target.id === actor.id) fail(409, "Öz hesabınızı silə bilməzsiniz.");
      if (target.role_id === "super_admin") fail(403, "Super Admin hesabı silinə bilməz.");
      await keepSuperAdmin(client, target);
      await client.query(
        "UPDATE administrators SET active=false,deleted_at=now(),updated_at=now() WHERE id=$1",
        [target.id],
      );
      await revokeAccess(client, target.id);
      await audit(client, actor, "deleted", "administrators", target.id);
    });
    res.json({ ok: true });
  },
);
