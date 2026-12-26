import { Router } from "express";
import { randomUUID, createHash } from "node:crypto";
import multer from "multer";
import sharp from "sharp";
import { z } from "zod";
import { pool, transaction, audit, fail } from "./db.js";
import { requirePermission, can } from "./modules.js";
import { getConfig, hmac, equal } from "./security.js";
import { loyaltyTiers } from "./loyalty.js";
import {
  mailSettings,
  ready,
  checkProvider,
  getAssets,
  sample,
} from "./mail-worker.js";
import { cleanHtml, asText, variables } from "./mail-render.js";

export const mailAdmin = Router();
const permit = (action) => requirePermission("mail", action);
mailAdmin.use(permit("read"));
const line = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\r\n]+$/);
const email = z.email().max(254).toLowerCase();
const uuid = z.uuid();
const parse = (schema, value) => {
  const r = schema.safeParse(value);
  if (!r.success)
    fail(
      422,
      "Məlumatı yoxlayın — " + (r.error.issues[0]?.path.join(".") || "forma"),
    );
  return r.data;
};
const contentSchema = z
  .object({
    subject: line,
    html: z
      .string()
      .max(30000)
      .transform(cleanHtml)
      .refine((v) => !!asText(v)),
    button: line.optional(),
    url: z
      .union([
        z.literal("{{order_url}}"),
        z.url({ protocol: /^https$/ }).max(1500),
      ])
      .optional(),
    image: uuid.optional(),
    file: uuid.optional(),
  })
  .refine(
    (v) =>
      !!v.button === !!v.url &&
      !JSON.stringify(v)
        .match(/\{\{[^{}]+\}\}/g)
        ?.some((token) => !variables.includes(token.slice(2, -2))),
  );
const audienceSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("email"), email }),
  z.object({ mode: z.literal("ids"), ids: z.array(uuid).min(1).max(500) }),
  z.object({ mode: z.literal("product"), product: line }),
  z.object({
    mode: z.literal("loyalty"),
    tier: z.enum(["standard", "premium", "elite", "vip"]),
  }),
  z.object({ mode: z.enum(["all", "verified", "active", "inactive"]) }),
]);
const compose = z.object({
  content: contentSchema,
  audience: audienceSchema,
  category: z.enum(["campaign", "service"]),
  due: z.iso.datetime().optional(),
  draftId: uuid.optional(),
  requestId: uuid,
  orderNumber: z
    .string()
    .trim()
    .regex(/^(?:DGN-)?[1-9]\d{0,17}$/i)
    .optional(),
});
const log = (db, req, action, id, details) =>
  audit(db, req.admin, action, "mail", id, details);

mailAdmin.get("/", async (req, res) => {
  await log(pool, req, "mail_view", "center");
  const templates = (
    await pool.query("SELECT * FROM mail_templates ORDER BY builtin DESC,name")
  ).rows;
  const drafts = (
    await pool.query(
      "SELECT id,content,audience,category,due_at FROM mail_campaigns WHERE actor_id=$1 AND draft ORDER BY created_at DESC",
      [req.admin.id],
    )
  ).rows;
  const settings = await mailSettings();
  res.json({
    templates,
    drafts,
    variables,
    settings,
    configured: ready(settings),
    tracking: false,
    orders: can(req.admin, "orders"),
  });
});
mailAdmin.get("/options", permit("create"), async (req, res) => {
  await log(
    pool,
    req,
    "mail_lookup",
    req.query.type === "product" ? "products" : "customers",
  );
  const q = String(req.query.q || "").slice(0, 100);
  const sql =
    req.query.type === "product"
      ? `SELECT id,data->>'name' name FROM entities WHERE collection='products' AND deleted_at IS NULL
      AND (data->>'name' ILIKE $1 OR id=$2) ORDER BY name LIMIT 50`
      : `SELECT id,name,email,public_id FROM customers WHERE name ILIKE $1 OR email ILIKE $1 OR id::text=$2 OR public_id::text=ltrim($2,'#') ORDER BY name LIMIT 50`;
  res.json({ items: (await pool.query(sql, ["%" + q + "%", q])).rows });
});

mailAdmin.put("/settings", permit("update"), async (req, res) => {
  const s = parse(
    z.object({
      sender_name: line,
      sender_email: email,
      reply_to: z.union([email, z.literal("")]),
      automatic: z.boolean(),
      campaigns: z.boolean(),
      per_minute: z.int().min(1).max(600),
      per_day: z.int().min(1).max(100000),
    }),
    req.body,
  );
  await transaction(async (db) => {
    await db.query(
      "UPDATE mail_settings SET sender_name=$1,sender_email=$2,reply_to=$3,automatic=$4,campaigns=$5,per_minute=$6,per_day=$7",
      [
        s.sender_name,
        s.sender_email,
        s.reply_to,
        s.automatic,
        s.campaigns,
        s.per_minute,
        s.per_day,
      ],
    );
    await log(db, req, "mail_settings", "main", {
      automatic: s.automatic,
      campaigns: s.campaigns,
      minute: s.per_minute,
      day: s.per_day,
    });
  });
  res.json({ ok: true });
});
mailAdmin.post("/check", permit("update"), async (req, res) => {
  await log(pool, req, "mail_provider_check", "smtp");
  res.json(await checkProvider(await mailSettings()));
});
mailAdmin.post("/templates", permit("update"), async (req, res) => {
  const t = parse(
    z.object({
      id: line.optional(),
      name: line,
      enabled: z.boolean(),
      content: contentSchema.refine((c) => !c.image && !c.file),
    }),
    req.body,
  );
  const id = t.id || randomUUID();
  await transaction(async (db) => {
    const r = t.id
      ? await db.query(
          "UPDATE mail_templates SET name=$2,enabled=$3,content=$4 WHERE id=$1",
          [id, t.name, t.enabled, t.content],
        )
      : await db.query(
          "INSERT INTO mail_templates(id,name,enabled,content) VALUES($1,$2,$3,$4)",
          [id, t.name, t.enabled, t.content],
        );
    if (!r.rowCount) fail(404, "Şablon tapılmadı.");
    await log(
      db,
      req,
      t.id ? "mail_template_update" : "mail_template_create",
      id,
      { enabled: t.enabled },
    );
  });
  res.json({ id });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
}).single("file");
mailAdmin.post(
  "/assets",
  permit("create"),
  (req, res, next) =>
    upload(req, res, (e) =>
      e
        ? res.status(422).json({ error: "Bir fayl seçin. Limit 5 MB." })
        : next(),
    ),
  async (req, res) => {
    let bytes = req.file?.buffer;
    if (!bytes?.length) fail(422, "Fayl seçin.");
    let ext, mime;
    if (
      bytes.subarray(0, 5).toString() === "%PDF-" &&
      bytes.includes(Buffer.from("%%EOF"))
    ) {
      ext = "pdf";
      mime = "application/pdf";
    } else if (
      req.file.originalname.toLowerCase().endsWith(".txt") &&
      !bytes.includes(0) &&
      !bytes.toString().includes("\ufffd")
    ) {
      ext = "txt";
      mime = "text/plain";
    } else {
      try {
        const img = sharp(bytes, { limitInputPixels: 20000000 });
        if (
          !["jpeg", "png", "webp", "gif"].includes(
            (await img.metadata()).format,
          )
        )
          throw new Error();
        bytes = await img
          .resize({
            width: 1200,
            height: 1200,
            fit: "inside",
            withoutEnlargement: true,
          })
          .jpeg({ quality: 85 })
          .toBuffer();
        ext = "jpg";
        mime = "image/jpeg";
      } catch {
        fail(422, "PDF, TXT, JPG, PNG, GIF və ya WebP faylı seçin.");
      }
    }
    const filename =
      req.file.originalname
        .replace(/\.[^.]*$/, "")
        .replace(/[^\p{L}\p{N}_ -]/gu, "_")
        .slice(0, 70) +
      "." +
      ext;
    const id = await transaction(async (db) => {
      const row = (
        await db.query(
          "INSERT INTO mail_assets(owner_id,filename,mime,bytes) VALUES($1,$2,$3,$4) RETURNING id",
          [req.admin.id, filename, mime, bytes],
        )
      ).rows[0];
      await log(db, req, "mail_attachment", row.id, {
        mime,
        size: bytes.length,
      });
      return row.id;
    });
    res.json({ id, filename, mime });
  },
);

mailAdmin.post("/drafts", permit("create"), async (req, res) => {
  const v = parse(
    compose.omit({ requestId: true }).extend({
      content: z.object({
        subject: z.string().max(200),
        html: z.string().max(30000).transform(cleanHtml),
        button: z.string().max(200).optional(),
        url: z.string().max(1500).optional(),
        image: uuid.optional(),
        file: uuid.optional(),
      }),
      audience: z.object({
        mode: line,
        ids: z.array(uuid).max(500).optional(),
        email: z.string().max(254).optional(),
        product: z.string().max(200).optional(),
        tier: line.optional(),
      }),
    }),
    req.body,
  );
  const id = v.draftId || randomUUID();
  await transaction(async (db) => {
    await getAssets(v.content, req.admin.id, db);
    const args = [
      id,
      req.admin.id,
      v.content,
      { ...v.audience, orderNumber: v.orderNumber },
      v.category,
      v.due || null,
    ];
    const r = v.draftId
      ? await db.query(
          "UPDATE mail_campaigns SET content=$3,audience=$4,category=$5,due_at=$6,created_at=now() WHERE id=$1 AND actor_id=$2 AND draft",
          args,
        )
      : await db.query(
          "INSERT INTO mail_campaigns(id,actor_id,content,audience,category,due_at) VALUES($1,$2,$3,$4,$5,$6)",
          args,
        );
    if (!r.rowCount) fail(404, "Qaralama tapılmadı.");
    await log(db, req, "mail_draft", id);
  });
  res.json({ id });
});

const example = z
  .enum([
    "paid",
    "accepted",
    "preparing",
    "completed",
    "cancelled",
    "refunded",
    "credit",
    "debit",
    "bonus",
    "message",
  ])
  .default("message");
mailAdmin.post("/preview", async (req, res) => {
  const v = parse(z.object({ content: contentSchema, example }), req.body);
  const { html, subject } = await sample(
    v.content,
    v.example,
    await getAssets(v.content, req.admin.id),
  );
  await log(pool, req, "mail_preview", v.example);
  res.json({ html, subject });
});
mailAdmin.post("/test", permit("create"), async (req, res) => {
  const v = parse(
    z.object({ email, content: contentSchema, example, requestId: uuid }),
    req.body,
  );
  await transaction(async (db) => {
    await getAssets(v.content, req.admin.id, db);
    await queueBatch(
      db,
      req,
      { ...v, category: "test", audience: { mode: "email", email: v.email } },
      [{ email: v.email }],
    );
  });
  res.json({ queued: 1 });
});

async function recipients(db, v) {
  const a = v.audience;
  const consent = v.category === "campaign";
  if (consent && !(await mailSettings(db)).campaigns)
    fail(409, "Kampaniyalar deaktivdir.");
  const args = [];
  const bind = (x) => {
    args.push(x);
    return "$" + args.length;
  };
  let where = "true";
  switch (a.mode) {
    case "email":
      where = "lower(c.email)=" + bind(a.email);
      break;
    case "ids":
      where = "c.id=ANY(" + bind(a.ids) + "::uuid[])";
      break;
    case "verified":
      where = "c.email_verified_at IS NOT NULL";
      break;
    case "active":
      where = "c.active";
      break;
    case "inactive":
      where = "NOT c.active";
      break;
    case "product":
      where = `EXISTS(SELECT 1 FROM orders o JOIN order_items i ON o.id=i.order_id WHERE o.customer_id=c.id AND o.payment_status='paid' AND i.product_id=${bind(a.product)})`;
      break;
    case "loyalty": {
      const tiers = loyaltyTiers(await getConfig("bonus", db));
      const i = tiers.findIndex((t) => t.id === a.tier);
      where = `coalesce((SELECT sum(total_cents) FROM orders o WHERE o.customer_id=c.id AND o.status='completed' AND o.payment_status='paid'),0)
        BETWEEN ${bind(tiers[i].thresholdCents)} AND ${bind((tiers[i + 1]?.thresholdCents ?? Number.MAX_SAFE_INTEGER) - 1)}`;
      break;
    }
  }
  const rows = (
    await db.query(
      `SELECT DISTINCT ON (lower(c.email)) c.id,c.name,lower(c.email) email FROM customers c WHERE ${where}
    ${consent ? "AND mail_consent(c.id,c.email)" : ""} ORDER BY lower(c.email),c.id`,
      args,
    )
  ).rows;
  if (
    a.mode === "email" &&
    !rows.length &&
    (!consent ||
      (
        await db.query(
          "SELECT NOT EXISTS(SELECT 1 FROM customers WHERE lower(email)=$1) AND mail_consent(NULL,$1) ok",
          [a.email],
        )
      ).rows[0].ok)
  )
    return [{ email: a.email }];
  return rows;
}
async function queueBatch(db, req, v, rows) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO mail_campaigns(id,actor_id,request_id,draft,content,audience,category,due_at)
    VALUES($1,$2,$3,false,$4,$5,$6,coalesce($7,now()))`,
    [
      id,
      req.admin.id,
      v.requestId,
      v.content,
      v.audience,
      v.category,
      v.due || null,
    ],
  );
  await db.query(
    `INSERT INTO email_outbox(recipient,customer_id,customer_name,subject,body,actor_id,actor_name,kind,campaign_id,due_at,payload,is_test,event_key,order_id)
    SELECT r.email,r.id,r.name,$2,'', $3,$4,$5,$6::uuid,coalesce($7,now()),$8,$9,$6::uuid::text||':'||r.email,$10
    FROM jsonb_to_recordset($1::jsonb) r(email text,id uuid,name text)`,
    [
      JSON.stringify(rows),
      v.content.subject,
      req.admin.id,
      req.admin.name,
      v.category,
      id,
      v.due || null,
      { example: v.example },
      v.category === "test",
      v.orderId || null,
    ],
  );
  if (v.draftId)
    await db.query(
      "DELETE FROM mail_campaigns WHERE draft AND actor_id=$1 AND id=$2",
      [req.admin.id, v.draftId],
    );
  await log(db, req, "mail_" + v.category, id, {
    count: rows.length,
    mode: v.audience.mode,
  });
}
for (const action of ["count", "send"])
  mailAdmin.post("/" + action, permit("create"), async (req, res) => {
    const v = parse(compose, req.body);
    const result = await transaction(async (db) => {
      await getAssets(v.content, req.admin.id, db);
      const rows = await recipients(db, v);
      if (v.orderNumber) {
        if (!can(req.admin, "orders"))
          fail(403, "Sifarişlərə baxış icazəsi tələb olunur.");
        if (v.category !== "service" || rows.length !== 1 || !rows[0].id)
          fail(422, "Sifariş üçün bir müştəri və xidmət məktubu seçin.");
        const order = await db.query(
          "SELECT id FROM confirmed_orders WHERE customer_id=$1 AND number=$2",
          [rows[0].id, v.orderNumber.replace(/^DGN-/i, "")],
        );
        if (!order.rowCount) fail(422, "Sifariş həmin müştəriyə aid deyil.");
        v.orderId = order.rows[0].id;
      }
      if (rows.length > 1 && !can(req.admin, "mail", "publish"))
        fail(403, "Toplu göndəriş icazəsi tələb olunur.");
      const digest = createHash("sha256")
        .update(JSON.stringify([req.admin.id, v, rows]))
        .digest("hex");
      const until =
        action === "count" ? Date.now() + 300000 : Number(req.body.until);
      const token = hmac("mail-confirm:" + digest + ":" + until);
      if (action === "count") {
        await log(db, req, "mail_count", v.requestId, { count: rows.length });
        return { count: rows.length, token, until };
      }
      if (
        !rows.length ||
        req.body.confirmed !== true ||
        req.body.count !== rows.length ||
        !(until > Date.now()) ||
        !equal(token, req.body.token)
      )
        fail(409, "Alıcı siyahısını yenidən yoxlayın və təsdiqləyin.");
      await queueBatch(db, req, v, rows);
      return { queued: rows.length };
    });
    res.json(result);
  });

mailAdmin.get("/history", async (req, res) => {
  await log(pool, req, "mail_view", "history");
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1));
  const q = String(req.query.q || "").slice(0, 120);
  const { rows } = await pool.query(
    `SELECT e.id,e.kind,e.recipient,e.subject,e.status,e.attempts,e.last_error,e.created_at,e.sent_at,e.due_at,e.is_test,
    coalesce(e.customer_name,c.name) customer_name,coalesce(e.customer_id,c.id) customer_id,c.public_id,e.actor_name,e.order_id,
    coalesce('DGN-'||o.number,'TST-'||s.number,'DMO-'||d.number) order_number
    FROM email_outbox e LEFT JOIN customers c ON c.id=e.customer_id OR (e.kind='legacy' AND c.email=e.recipient)
    LEFT JOIN orders o ON o.id=e.order_id LEFT JOIN sandbox_payments s ON s.id=e.order_id LEFT JOIN demo_orders d ON d.id=e.order_id
    WHERE ($1='' OR e.recipient ILIKE '%'||$1||'%' OR e.subject ILIKE '%'||$1||'%' OR e.customer_id::text=$1 OR c.public_id::text=ltrim($1,'#')
      OR e.order_id::text=$1 OR ('DGN-'||o.number) ILIKE $1)
    ORDER BY e.created_at DESC,e.sequence_no DESC LIMIT 31 OFFSET $2`,
    [q, (page - 1) * 30],
  );
  res.json({ items: rows.slice(0, 30), more: rows.length > 30 });
});
mailAdmin.post("/retry/:id", permit("create"), async (req, res) => {
  await transaction(async (db) => {
    const r = await db.query(
      `INSERT INTO email_outbox(recipient,subject,body,customer_id,customer_name,order_id,kind,actor_id,actor_name,payload,campaign_id,is_test,event_key)
      SELECT recipient,subject,body,customer_id,customer_name,order_id,kind,$2,$3,payload,campaign_id,is_test,'retry:'||id||':'||$4
      FROM email_outbox WHERE id=$1 AND kind<>'legacy' AND status IN ('failed','sent') RETURNING id`,
      [
        req.params.id,
        req.admin.id,
        req.admin.name,
        parse(uuid, req.body?.requestId),
      ],
    );
    if (!r.rowCount) fail(409, "Bu məktubu yenidən göndərmək olmur.");
    await log(db, req, "mail_retry", req.params.id, { newId: r.rows[0].id });
  });
  res.json({ queued: 1 });
});
const counters = `count(*)::int total,count(*) FILTER(WHERE status='sent')::int sent,
 count(*) FILTER(WHERE status IN ('blocked','failed'))::int failed,count(*) FILTER(WHERE status='queued')::int queued`;
mailAdmin.get("/stats", async (req, res) => {
  await log(pool, req, "mail_view", "stats");
  const unit = parse(z.enum(["day", "week", "month"]), req.query.unit || "day");
  const totals = (await pool.query("SELECT " + counters + " FROM email_outbox"))
    .rows[0];
  const periods = (
    await pool.query(
      `SELECT to_char(date_trunc($1,coalesce(sent_at,created_at) AT TIME ZONE 'Asia/Baku'),'YYYY-MM-DD') period,${counters}
    FROM email_outbox GROUP BY 1 ORDER BY 1 DESC LIMIT 31`,
      [unit],
    )
  ).rows;
  const campaigns = (
    await pool.query(`SELECT c.id,c.content->>'subject' subject,c.due_at,${counters} FROM email_outbox e JOIN mail_campaigns c ON c.id=e.campaign_id
    WHERE c.category='campaign' GROUP BY c.id ORDER BY c.created_at DESC LIMIT 100`)
  ).rows;
  res.json({ totals, periods, campaigns, delivered: null, opened: null });
});
