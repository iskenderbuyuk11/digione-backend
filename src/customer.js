import { listCustomerSubscriptions } from "./product-subscriptions.js";
import { gameProfiles } from "./game-profiles.js";
import { loyaltyFor } from "./loyalty.js";
import { customerExtensions } from "./commerce-extensions.js";
import { favorites } from "./favorites.js";
import { bonusTermsFor } from "./bonus-terms.js";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, transaction, audit, fail } from "./db.js";
import {
  customerOnly,
  passwordHash,
  passwordValid,
  verifyPassword,
  hash,
  getConfig,
} from "./security.js";
export const customerDashboard = Router();
customerDashboard.use(customerOnly);
customerDashboard.patch("/leaderboard-visibility", async (req, res) => {
  if (typeof req.body?.visible !== "boolean") fail(422, "Seçimi yoxlayın.");
  const visible = req.body.visible;
  await transaction(async (client) => {
    await client.query("UPDATE customers SET leaderboard_visible=$2 WHERE id=$1", [req.customer.id, visible]);
    await audit(client, req.customer, "leaderboard_visibility_updated", "customers", req.customer.id, { visible });
  });
  res.set("Cache-Control", "no-store").json({ visible });
});
customerDashboard.use("/extensions", customerExtensions);
customerDashboard.use("/game-accounts", gameProfiles);
customerDashboard.get("/loyalty", async (req, res) => res.set("Cache-Control", "no-store").json(await loyaltyFor(req.customer.id)));
customerDashboard.get("/subscriptions", async (req, res) =>
  res
    .set("Cache-Control", "no-store")
    .json({ rows: await listCustomerSubscriptions(req.customer.id) }),
);
customerDashboard.use("/favorites", favorites);
const securityLimit = rateLimit({
  windowMs: 900000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Çox sayda dəyişiklik cəhdi edildi. Bir az sonra yenidən yoxlayın.",
  },
});
const pageArgs = (req) => ({
  page: Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
  limit: 12,
});
customerDashboard.get("/bonuses", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const terms = await bonusTermsFor(req.customer.id);
  if (!terms.acceptedAt) return res.json({ terms });
  const { page, limit } = pageArgs(req),
    type = String(req.query.type || "all");
  if (!["all", "earned", "spent"].includes(type))
    fail(422, "Bonus əməliyyatı filtri düzgün deyil.");
  const [totals, count, records, config] = await Promise.all([
    pool.query(
      "SELECT coalesce(sum(amount),0) AS balance,coalesce(sum(amount) FILTER (WHERE amount>0),0) AS credited,coalesce(-sum(amount) FILTER (WHERE amount<0),0) AS debited FROM bonus_ledger WHERE customer_id=$1",
      [req.customer.id],
    ),
    pool.query(
      "SELECT count(*) FROM bonus_ledger WHERE customer_id=$1 AND ($2='all' OR ($2='earned' AND amount>0) OR ($2='spent' AND amount<0))",
      [req.customer.id, type],
    ),
    pool.query(
      "SELECT l.id,l.amount,l.reason,l.created_at,o.number AS order_number FROM bonus_ledger l LEFT JOIN orders o ON o.id=l.order_id AND o.customer_id=l.customer_id WHERE l.customer_id=$1 AND ($2='all' OR ($2='earned' AND l.amount>0) OR ($2='spent' AND l.amount<0)) ORDER BY l.created_at DESC,l.id DESC LIMIT $3 OFFSET $4",
      [req.customer.id, type, limit, (page - 1) * limit],
    ),
    getConfig("bonus"),
  ]);
  res.json({
    terms,
    balance: Number(totals.rows[0].balance),
    creditedPoints: Number(totals.rows[0].credited),
    debitedPoints: Number(totals.rows[0].debited),
    items: records.rows,
    total: Number(count.rows[0].count),
    page,
    limit,
    rules: {
      active: !!config.active,
      percent: Number(config.percent || 0),
      minimumSpend: Number(config.minimumSpend || 0),
      maxSpendPercent: Number(config.maxSpendPercent || 0),
      registrationBonus: Number(config.registrationBonus || 0),
      campaignBonus: Number(config.campaignBonus || 0),
    },
  });
});
function filters(req) {
  const { page, limit } = pageArgs(req),
    from = req.query.from
      ? new Date(String(req.query.from) + "T00:00:00+04:00")
      : null,
    to = req.query.to
      ? new Date(String(req.query.to) + "T23:59:59.999+04:00")
      : null;
  if (
    (from && !Number.isFinite(+from)) ||
    (to && !Number.isFinite(+to)) ||
    (from && to && from > to)
  )
    fail(422, "Tarix aralığı düzgün deyil.");
  return {
    page,
    limit,
    from,
    to,
    q:
      "%" +
      String(req.query.q || "")
        .trim()
        .slice(0, 100) +
      "%",
    status: String(req.query.status || "").slice(0, 30),
  };
}
customerDashboard.patch("/profile", securityLimit, async (req, res) => {
  const split = req.body?.firstName !== undefined || req.body?.lastName !== undefined;
  const part = z.string().trim().max(120).transform(v => v.replace(/\s+/g, " "));
  const schema = z.object({
    ...(split
      ? { firstName: part.pipe(z.string().min(1)), lastName: part }
      : { name: z.string().trim().min(3).max(120) }),
    avatarFrame: z.enum(["none", "strike", "orbit", "pixel", "royal"]).optional(),
    email: z.email().max(254).transform(v => v.toLowerCase()),
    phone: z.string().trim().regex(/^\+\d{7,15}$/).or(z.literal("")),
  }).superRefine((data, ctx) => {
    if (!split) return;
    const display = [data.firstName, data.lastName].filter(Boolean).join(" ");
    if (display.length < 3 || display.length > 120)
      ctx.addIssue({ code: "custom", path: ["firstName"], message: "name" });
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    const labels = {
      firstName: "Adı daxil edin. Ad və soyad birlikdə 3–120 simvol olmalıdır.",
      lastName: "Soyad 120 simvoldan uzun ola bilməz.",
      name: "Ad və soyad 3–120 simvol olmalıdır.",
      avatarFrame: "Etibarlı çərçivə seçin.",
      email: "Düzgün e-poçt daxil edin.",
      phone: "Telefonu ölkə kodu ilə daxil edin: +994501234567.",
    };
    return res.status(422).json({
      error: "Qeyd olunan sahələri yoxlayın.",
      fields: Object.fromEntries(
        parsed.error.issues.map((i) => [i.path[0], labels[i.path[0]]]),
      ),
    });
  }
  try {
    await transaction(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        ["customer-email:" + parsed.data.email],
      );
      const current = (
        await client.query(
          "SELECT email,phone,password_hash FROM customers WHERE id=$1 FOR UPDATE",
          [req.customer.id],
        )
      ).rows[0];
      if (!parsed.data.phone && current.phone)
        fail(422, "Telefon nömrəsini ölkə kodu ilə daxil edin.");
      if (
        parsed.data.email !== current.email &&
        !(await verifyPassword(req.body.currentPassword, current.password_hash))
      )
        fail(422, "E-poçtu dəyişmək üçün cari şifrənizi düzgün daxil edin.");
      if (
        parsed.data.email !== current.email &&
        (
          await client.query(
            "SELECT 1 FROM customers WHERE lower(email)=$1 AND id<>$2",
            [parsed.data.email, req.customer.id],
          )
        ).rowCount
      )
        fail(409, "Bu e-poçt artıq istifadə olunur.");
      const { firstName, lastName, name, email, phone, avatarFrame } = parsed.data;
      const display = split ? [firstName, lastName].filter(Boolean).join(" ") : name;
      await client.query(
        `UPDATE customers SET name=$2,email=$3,phone=$4,
           first_name=CASE WHEN $5 OR name<>$2 THEN $6 ELSE first_name END,
           last_name=CASE WHEN $5 OR name<>$2 THEN $7 ELSE last_name END,
           avatar_frame=COALESCE($8,avatar_frame)
         WHERE id=$1`,
        [req.customer.id, display, email, phone, split, firstName, lastName, avatarFrame],
      );
      if (email !== current.email)
        await client.query("DELETE FROM customer_password_resets WHERE customer_id=$1", [req.customer.id]);
      await audit(
        client,
        req.customer,
        "profile_updated",
        "customers",
        req.customer.id,
        { fields: ["name", "email", "phone", ...(avatarFrame ? ["avatar_frame"] : [])] },
      );
    });
  } catch (error) {
    if (
      error.code === "23505" ||
      (error.status === 409 && error.message.startsWith("Bu e-poçt"))
    )
      return res.status(409).json({
        error: "Bu e-poçt artıq istifadə olunur.",
        fields: { email: "Başqa e-poçt daxil edin." },
      });
    throw error;
  }
  res.json({ ok: true });
});
customerDashboard.post("/password", securityLimit, async (req, res) => {
  if (!passwordValid(req.body?.newPassword))
    fail(422, "Yeni şifrə 14–128 simvol olmalıdır.");
  if (req.body.newPassword !== req.body.confirmPassword)
    fail(422, "Yeni şifrələr eyni deyil.");
  await transaction(async (client) => {
    const c = (
      await client.query(
        "SELECT password_hash FROM customers WHERE id=$1 FOR UPDATE",
        [req.customer.id],
      )
    ).rows[0];
    if (!(await verifyPassword(req.body.currentPassword, c.password_hash)))
      fail(422, "Cari şifrə yanlışdır.");
    await client.query("UPDATE customers SET password_hash=$2 WHERE id=$1", [
      req.customer.id,
      await passwordHash(req.body.newPassword),
    ]);
    await client.query("DELETE FROM customer_password_resets WHERE customer_id=$1", [req.customer.id]);
    await client.query(
      "DELETE FROM sessions WHERE customer_id=$1 AND token_hash<>$2",
      [req.customer.id, hash(req.cookies.dg_customer)],
    );
    await audit(
      client,
      req.customer,
      "password_changed",
      "customers",
      req.customer.id,
    );
  });
  res.json({ ok: true });
});
customerDashboard.get("/orders", async (req, res) => {
  const f = filters(req);
  const result = await pool.query(
    `SELECT o.id,o.number,o.total_cents,o.status,o.payment_status,o.payment_method,o.created_at,
 coalesce((SELECT jsonb_agg(jsonb_build_object('name',i.name,'quantity',i.quantity,'image',e.data->>'image')) FROM order_items i LEFT JOIN entities e ON e.collection='products' AND e.id=i.product_id WHERE i.order_id=o.id),'[]'::jsonb) AS items,count(*) OVER() AS full_count
 FROM confirmed_orders o WHERE o.customer_id=$1 AND ($2='' OR o.status=$2) AND ($3::timestamptz IS NULL OR o.created_at>=$3) AND ($4::timestamptz IS NULL OR o.created_at<=$4)
 AND ((o.number::text ILIKE $5 OR ('DGN-'||o.number)::text ILIKE $5) OR EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.name ILIKE $5)) ORDER BY o.created_at DESC LIMIT $6 OFFSET $7`,
    [
      req.customer.id,
      f.status,
      f.from,
      f.to,
      f.q,
      f.limit,
      (f.page - 1) * f.limit,
    ],
  );
  res.json({
    items: result.rows,
    total: Number(result.rows[0]?.full_count || 0),
    page: f.page,
    limit: f.limit,
  });
});
customerDashboard.get("/payments", async (req, res) => {
  const f = filters(req);
  const result = await pool.query(
    `SELECT p.id,p.order_id,o.number,p.provider,p.reference,p.amount_cents,p.status,p.verified_at,count(*) OVER() AS full_count FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.customer_id=$1 AND ($2='' OR p.status=$2) AND ($3::timestamptz IS NULL OR p.verified_at>=$3) AND ($4::timestamptz IS NULL OR p.verified_at<=$4) ORDER BY p.verified_at DESC LIMIT $5 OFFSET $6`,
    [req.customer.id, f.status, f.from, f.to, f.limit, (f.page - 1) * f.limit],
  );
  const totals = (
    await pool.query(
      "SELECT coalesce(sum(p.amount_cents) FILTER(WHERE p.status='paid'),0)::bigint AS paid,coalesce(sum(p.amount_cents) FILTER(WHERE p.status='refunded'),0)::bigint AS refunded,count(*)::int AS count FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.customer_id=$1",
      [req.customer.id],
    )
  ).rows[0];
  res.json({
    items: result.rows,
    total: Number(result.rows[0]?.full_count || 0),
    totals: {
      paid: Number(totals.paid),
      refunded: Number(totals.refunded),
      count: totals.count,
    },
    page: f.page,
    limit: f.limit,
  });
});
customerDashboard.get("/notifications", async (req, res) => {
  const { page, limit } = pageArgs(req),
    status = String(req.query.status || ""),
    type = String(req.query.type || "");
  const result = await pool.query(
    `SELECT *,count(*) OVER() AS full_count FROM (SELECT id,title,message,read_at,created_at,CASE WHEN kind IN ('order','payment','campaign','system') THEN kind WHEN title ILIKE '%sifariş%' THEN 'order' WHEN title ILIKE '%ödəniş%' THEN 'payment' WHEN title ILIKE '%kampaniya%' THEN 'campaign' ELSE 'system' END AS type FROM notifications WHERE customer_id=$1) n WHERE ($2='' OR ($2='unread' AND read_at IS NULL) OR ($2='read' AND read_at IS NOT NULL)) AND ($3='' OR type=$3) ORDER BY created_at DESC LIMIT $4 OFFSET $5`,
    [req.customer.id, status, type, limit, (page - 1) * limit],
  );
  const unread = Number(
    (
      await pool.query(
        "SELECT count(*) FROM notifications WHERE customer_id=$1 AND read_at IS NULL",
        [req.customer.id],
      )
    ).rows[0].count,
  );
  res.json({
    items: result.rows,
    total: Number(result.rows[0]?.full_count || 0),
    unread,
    page,
    limit,
  });
});
customerDashboard.patch("/notifications/read", async (req, res) => {
  if (
    req.body?.all !== true &&
    (!Array.isArray(req.body?.ids) ||
      req.body.ids.length > 100 ||
      req.body.ids.some((id) => !z.uuid().safeParse(id).success))
  )
    fail(422, "Bildiriş seçimi düzgün deyil.");
  await pool.query(
    "UPDATE notifications SET read_at=coalesce(read_at,now()) WHERE customer_id=$1 AND ($2::boolean OR id=ANY($3::uuid[]))",
    [req.customer.id, req.body.all === true, req.body.ids || []],
  );
  res.json({ ok: true });
});
customerDashboard.delete("/notifications/:id", async (req, res) => {
  if (!z.uuid().safeParse(req.params.id).success)
    fail(422, "Bildiriş düzgün deyil.");
  const result = await pool.query(
    "DELETE FROM notifications WHERE id=$1 AND customer_id=$2 RETURNING id",
    [req.params.id, req.customer.id],
  );
  if (!result.rowCount) fail(404, "Bildiriş tapılmadı.");
  res.json({ ok: true });
});
