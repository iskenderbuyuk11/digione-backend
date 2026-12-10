import { Router } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import { pool, transaction, fail } from "./db.js";
import { config } from "./config.js";
import { csrfToken } from "./security.js";
import { streamerSession } from "./streamer-core.js";
import { visitorIdentity } from "./support-core.js";
import {
  legalSettings,
  currentVersions,
  legalRequirements,
  recordLegal,
  legalAudit,
  digest,
} from "./legal-core.js";
import { legalPdf } from "./legal-pdf.js";
export const legal = Router();
legal.use(streamerSession);
const cookieOptions = {
  httpOnly: true,
  secure: config.production,
  sameSite: "lax",
  path: "/",
  maxAge: 180 * 86400000,
};
export function visitorId(req, res) {
  let id = req.cookies.dg_consent_id;
  if (!/^[a-f0-9]{64}$/.test(id || "")) {
    id = crypto.randomBytes(32).toString("hex");
    res.cookie("dg_consent_id", id, cookieOptions);
    req.cookies.dg_consent_id = id;
  }
  return id;
}
export function legalActor(req, res, context = "login") {
  if (context === "support" && req.legalChatVisitor)
    return {
      type: req.legalChatVisitor.kind === "customer" ? "customer" : "visitor",
      id: req.legalChatVisitor.id,
    };
  if (context.startsWith("streamer") || context === "widget") {
    if (!req.streamer) fail(401, "Yayımçı hesabına daxil olun.");
    return { type: "streamer", id: req.streamer.id };
  }
  if (req.customer) return { type: "customer", id: req.customer.id };
  return { type: "visitor", id: visitorId(req, res) };
}
legal.get("/documents", async (req, res) =>
  res.json({
    items: (await currentVersions()).map(
      ({ body_html, sources, company_snapshot, campaign_snapshot, ...v }) => v,
    ),
  }),
);
async function versionFor(req) {
  const r = (
    await pool.query(
      `SELECT d.slug,d.category,v.* FROM legal_documents d JOIN legal_document_versions v ON v.document_id=d.id WHERE d.slug=$1 AND v.status='published' AND (v.effective_at<=now() OR $2::uuid IS NOT NULL) AND ($2::uuid IS NULL OR v.id=$2) ORDER BY v.effective_at DESC,v.published_at DESC LIMIT 1`,
      [req.params.slug, req.query.version || null],
    )
  ).rows[0];
  if (!r) fail(404, "Bu sənəd hələ yayımlanmayıb.");
  return r;
}
legal.get("/documents/:slug/versions", async (req, res) =>
  res.json({
    items: (
      await pool.query(
        `SELECT v.id,v.version,v.title,v.effective_at,v.published_at,v.content_hash,v.change_summary FROM legal_document_versions v JOIN legal_documents d ON d.id=v.document_id WHERE d.slug=$1 AND v.status='published' ORDER BY v.effective_at DESC`,
        [req.params.slug],
      )
    ).rows,
  }),
);
legal.get("/documents/:slug/pdf", async (req, res) =>
  legalPdf(res, await versionFor(req)),
);
legal.get("/documents/:slug/attachment", async (req, res) => {
  const v = await versionFor(req);
  if (!v.attachment) fail(404, "PDF əlavəsi yoxdur.");
  res
    .type("application/pdf")
    .set(
      "Content-Disposition",
      'attachment; filename="digione-legal-attachment.pdf"',
    )
    .send(v.attachment);
});
legal.get("/documents/:slug", async (req, res) => {
  const v = await versionFor(req);
  const fields = [
    "id",
    "slug",
    "category",
    "title",
    "summary",
    "version",
    "body_html",
    "content_hash",
    "status",
    "effective_at",
    "published_at",
    "updated_at",
    "change_summary",
    "sources",
  ];
  res.json({
    document: {
      ...Object.fromEntries(fields.map((k) => [k, v[k]])),
      hasAttachment: !!v.attachment,
    },
  });
});
legal.get("/requirements", async (req, res) => {
  const context = String(req.query.context || "login");
  if (context === "support")
    req.legalChatVisitor = await visitorIdentity(req, res);
  // Registration requirements are public; authenticated identities are never supplied by the caller.
  const actor =
    context === "registration" || context === "streamer-registration"
      ? null
      : legalActor(req, res, context);
  res.json(await legalRequirements(context, actor));
});
legal.post("/accept", async (req, res) => {
  const context = String(req.body.context || "login");
  if (context === "support")
    req.legalChatVisitor = await visitorIdentity(req, res);
  if (
    !["login", "streamer-login", "widget", "wheel", "support"].includes(context)
  )
    fail(422, "Bu təsdiq aid olduğu əməliyyat daxilində alınmalıdır.");
  const actor = legalActor(req, res, context);
  if (["login", "wheel"].includes(context) && actor.type === "visitor")
    fail(401, "Hesabınıza daxil olun.");
  await transaction((client) =>
    recordLegal(client, context, actor, req.body.legal),
  );
  res.json({ ok: true });
});
legal.get("/company", async (req, res) => {
  const [{ data, enforcement_enabled, cookie_version }, published] = await Promise.all([
    legalSettings(),
    pool.query(`SELECT d.slug FROM legal_documents d WHERE EXISTS (
      SELECT 1 FROM legal_document_versions v
      WHERE v.document_id=d.id AND v.status='published' AND v.effective_at<=now()
    )`),
  ]);
  const {
    legalName, patronymic, status, taxId, address, email, phone, fax,
    registrationInfo, licenseInfo, publicDetailsConfirmed, confirmed,
  } = data;
  res.json({
    company: (publicDetailsConfirmed ?? confirmed) === true
      ? { legalName, patronymic, status, taxId, address, email, phone, fax, registrationInfo, licenseInfo }
      : null,
    enforcementEnabled: enforcement_enabled,
    cookieVersion: cookie_version,
    documentSlugs: published.rows.map(({ slug }) => slug),
  });
});
legal.get("/cookies", async (req, res) => {
  const id = visitorId(req, res),
    settings = await legalSettings();
  const row = (
    await pool.query(
      "SELECT version,necessary,functional,analytics,marketing,created_at FROM cookie_consents WHERE visitor_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
      [id],
    )
  ).rows[0];
  res.json({
    version: settings.cookie_version,
    choices: row?.version === settings.cookie_version ? row : null,
    csrf: csrfToken(req, res),
    inventory: [
      {
        name: "dg_customer / dg_streamer / dg_admin",
        category: "necessary",
        purpose: "Tələb olunan hesab sessiyası",
        duration: "Sessiya növünə görə 8 saat–14 gün",
      },
      {
        name: "dg_csrf",
        category: "necessary",
        purpose: "Sorğuların təhlükəsizliyi",
        duration: "2 saat",
      },
      {
        name: "dg_consent_id",
        category: "necessary",
        purpose: "Cookie seçiminin əlaqələndirilməsi",
        duration: "180 gün",
      },
      {
        name: "digione-shop-v1",
        category: "necessary",
        purpose: "İstifadəçinin istədiyi səbət və seçilmiş məhsullar",
        duration: "Brauzer yaddaşı; istifadəçi silənədək",
      },
      {
        name: "digione-theme",
        category: "functional",
        purpose: "Seçilmiş görünüşün yadda saxlanması",
        duration: "Brauzer yaddaşı; seçim geri götürülənədək",
      },
    ],
    optionalServices: [],
  });
});
legal.post("/cookies", async (req, res) => {
  const schema = z.object({
    version: z.number().int(),
    functional: z.boolean(),
    analytics: z.boolean(),
    marketing: z.boolean(),
  });
  const p = schema.safeParse(req.body);
  if (!p.success) fail(422, "Cookie seçimlərini yoxlayın.");
  const id = visitorId(req, res);
  await transaction(async (client) => {
    const s = (
      await client.query(
        "SELECT * FROM company_legal_settings WHERE id=true FOR SHARE",
      )
    ).rows[0];
    if (p.data.version !== s.cookie_version)
      fail(409, "Cookie siyasəti yenilənib. Seçimi təkrarlayın.");
    await client.query(
      "INSERT INTO cookie_consents(visitor_id,customer_id,version,functional,analytics,marketing) VALUES($1,$2,$3,$4,$5,$6)",
      [
        id,
        req.customer?.id || null,
        s.cookie_version,
        p.data.functional,
        p.data.analytics,
        p.data.marketing,
      ],
    );
    await legalAudit(
      client,
      req.customer?.id || "visitor",
      "cookie-choice",
      digest(id),
      p.data,
    );
  });
  res.json({ ok: true });
});
legal.use("/me", (req, res, next) =>
  req.customer || req.streamer
    ? next()
    : res.status(401).json({ error: "Hesabınıza daxil olun." }),
);
legal.get("/me", async (req, res) => {
  const actor = legalActor(
    req,
    res,
    req.query.audience === "streamer" ? "streamer-login" : "login",
  );
  const items = (
    await pool.query(
      `SELECT a.*,d.slug,v.title,v.effective_at FROM legal_acceptances a JOIN legal_documents d ON d.id=a.document_id JOIN legal_document_versions v ON v.id=a.version_id WHERE a.actor_type=$1 AND a.actor_id=$2 ORDER BY a.accepted_at DESC LIMIT 500`,
      [actor.type, actor.id],
    )
  ).rows;
  const preferences =
    actor.type === "customer"
      ? (
          await pool.query(
            "SELECT allowed,created_at FROM legal_marketing_preferences WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1",
            [actor.id],
          )
        ).rows[0]
      : null;
  const requests =
    actor.type === "customer"
      ? (
          await pool.query(
            "SELECT id,kind,status,response,created_at FROM legal_rights_requests WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
            [actor.id],
          )
        ).rows
      : [];
  res.json({
    items,
    preferences,
    requests,
    requirements: await legalRequirements(
      actor.type === "streamer" ? "streamer-login" : "login",
      actor,
    ),
  });
});
legal.post("/me/marketing", async (req, res) => {
  if (!req.customer || typeof req.body.allowed !== "boolean")
    fail(422, "Marketinq seçimini yoxlayın.");
  await transaction(async (client) => {
    const version = (await currentVersions(client)).find(
      (v) => v.slug === "email-notification-policy",
    );
    if (req.body.allowed && !version)
      fail(409, "Marketinq barədə məlumat sənədi hələ yayımlanmayıb.");
    if (
      req.body.allowed &&
      (req.body.versionId !== version.version_id ||
        req.body.hash !== version.content_hash)
    )
      fail(409, "Yenilənmiş bildiriş sənədi ilə tanış olun.");
    await client.query(
      "INSERT INTO legal_marketing_preferences(customer_id,allowed,notice_version_id,notice_hash) VALUES($1,$2,$3,$4)",
      [
        req.customer.id,
        req.body.allowed,
        version?.version_id || null,
        version?.content_hash || null,
      ],
    );
    if (!req.body.allowed)
      await client.query(
        "UPDATE subscriptions SET status='unsubscribed',token_hash=NULL WHERE lower(email)=lower($1)",
        [req.customer.email],
      );
    await legalAudit(
      client,
      req.customer,
      "marketing-choice",
      req.customer.id,
      { allowed: req.body.allowed },
    );
  });
  res.json({ ok: true });
});
legal.post("/me/requests", async (req, res) => {
  if (!req.customer) fail(401, "Müştəri hesabına daxil olun.");
  const p = z
    .object({
      kind: z.enum(["access", "rectification", "erasure", "objection"]),
      message: z.string().trim().min(10).max(4000),
    })
    .safeParse(req.body);
  if (!p.success) fail(422, "Müraciətin növünü və izahını daxil edin.");
  const request = await transaction(async (client) => {
    const open = Number(
      (
        await client.query(
          "SELECT count(*) FROM legal_rights_requests WHERE customer_id=$1 AND status IN ('received','verifying','processing')",
          [req.customer.id],
        )
      ).rows[0].count,
    );
    if (open >= 5) fail(429, "Açıq müraciətləriniz araşdırılır.");
    const row = (
      await client.query(
        "INSERT INTO legal_rights_requests(customer_id,kind,message) VALUES($1,$2,$3) RETURNING id,status,created_at",
        [req.customer.id, p.data.kind, p.data.message],
      )
    ).rows[0];
    await legalAudit(client, req.customer, "rights-request", row.id, {
      kind: p.data.kind,
    });
    await client.query(
      "INSERT INTO legal_notification_jobs(event_key,customer_id,kind,payload) VALUES($1,$2,'rights-request',$3)",
      [
        "request:" + row.id,
        req.customer.id,
        JSON.stringify({ requestId: row.id, kind: p.data.kind }),
      ],
    );
    return row;
  });
  res.status(201).json({ request });
});
legal.post("/topups", async (req, res) => {
  if (process.env.NODE_ENV === "production")
    fail(503, "Demo balans artırılması yalnız sınaq mühitində mümkündür.");
  if (!req.customer) fail(401, "Müştəri hesabına daxil olun.");
  const p = z
    .object({
      amountCents: z.number().int().min(100).max(1000000),
      mode: z.literal("demo"),
      requestId: z.uuid(),
    })
    .safeParse(req.body);
  if (!p.success)
    fail(422, "Düzgün demo məbləği və əməliyyat açarı daxil edin.");
  const operation = await transaction(async (c) => {
    await c.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
      req.customer.id,
    ]);
    const old = (
      await c.query(
        "SELECT * FROM legal_topup_operations WHERE customer_id=$1 AND request_id=$2",
        [req.customer.id, p.data.requestId],
      )
    ).rows[0];
    if (old) {
      if (Number(old.amount_cents) !== p.data.amountCents)
        fail(409, "Əməliyyat açarı başqa məbləğ üçün istifadə edilib.");
      return old;
    }
    const row = (
      await c.query(
        "INSERT INTO legal_topup_operations(customer_id,amount_cents,mode,request_id) VALUES($1,$2,'demo',$3) RETURNING *",
        [req.customer.id, p.data.amountCents, p.data.requestId],
      )
    ).rows[0];
    await recordLegal(
      c,
      "topup",
      { type: "customer", id: req.customer.id },
      req.body.legal,
      row.id,
    );
    return row;
  });
  res.status(201).json({ operation, realPayment: false });
});
