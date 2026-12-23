import { exportQuery, sendTable } from "./table-export.js";
import { Router } from "express";
import { z } from "zod";
import multer from "multer";
import sanitizeHtml from "sanitize-html";
import { pool, transaction, fail } from "./db.js";
import { requirePermission, can } from "./modules.js";
import { categories } from "../legal/catalog.mjs";
import {
  digest,
  legalLock,
  legalAudit,
  legalSettings,
  campaignSnapshot,
  currentVersions,
} from "./legal-core.js";
import { legalPdf } from "./legal-pdf.js";
import { publishLegalVersion } from "./legal-publication.js";
const r = Router();
export const legalAdmin = r;
const perm = (action = "read", module = "legal-documents") =>
  action === "read" && module === "legal-documents"
    ? (req, res, next) =>
        ["legal-documents", "legal-contracts", "legal-versions"].some((m) =>
          can(req.admin, m, "read"),
        )
          ? next()
          : fail(403, "Hüquqi sənədlərə baxış səlahiyyəti tələb olunur.")
    : requirePermission(module, action);
const parse = (schema, value) => {
  const p = schema.safeParse(value);
  if (!p.success)
    fail(
      422,
      p.error.issues.map((i) => i.path.join(".") + ": " + i.message).join("; "),
    );
  return p.data;
};
const clean = (html) =>
  sanitizeHtml(html, {
    allowedTags: [
      "p",
      "h2",
      "h3",
      "h4",
      "ul",
      "ol",
      "li",
      "strong",
      "em",
      "u",
      "a",
      "blockquote",
      "br",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
    ],
    allowedAttributes: { a: ["href", "title"], h2: ["id"], h3: ["id"] },
    allowedSchemes: ["https", "http", "mailto"],
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }),
    },
  });
const draftSchema = z.object({
  version: z.string().regex(/^\d+\.\d+(?:\.\d+)?$/),
  title: z.string().trim().min(5).max(180),
  summary: z.string().trim().min(10).max(600),
  body_html: z.string().min(300).max(250000),
  change_summary: z.string().max(3000).default(""),
  requires_reaccept: z.boolean().default(true),
  effective_at: z.iso.datetime({ offset: true }).nullable().optional(),
});
const documentSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/),
  title: z.string().trim().min(5).max(180),
  summary: z.string().trim().min(10).max(600),
  category: z.enum(categories),
  is_contract: z.boolean().default(false),
});
r.get("/documents", perm(), async (req, res) =>
  res.json({
    categories,
    permissions: {
      create: can(req.admin, "legal-documents", "create"),
      update: can(req.admin, "legal-documents", "update"),
      publish: can(req.admin, "legal-documents", "publish"),
    },
    items: (
      await pool.query(
        `SELECT d.*,coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'title',v.title,'version',v.version,'status',v.status,'effective_at',v.effective_at,'created_at',v.created_at) ORDER BY v.created_at DESC,v.id) FROM legal_document_versions v WHERE v.document_id=d.id),'[]') AS versions FROM legal_documents d ORDER BY d.category,d.title`,
      )
    ).rows,
  }),
);
r.post("/documents", perm("create"), async (req, res) => {
  const d = parse(documentSchema, req.body);
  const row = await transaction(async (c) => {
    const row = (
      await c.query(
        "INSERT INTO legal_documents(slug,title,summary,category,is_contract) VALUES($1,$2,$3,$4,$5) RETURNING *",
        [d.slug, d.title, d.summary, d.category, d.is_contract],
      )
    ).rows[0];
    await legalAudit(c, req.admin, "document-created", row.id, {
      slug: d.slug,
    });
    return row;
  });
  res.status(201).json({ document: row });
});
r.patch("/documents/:id", perm("update"), async (req, res) => {
  const d = parse(documentSchema, req.body);
  await transaction(async (c) => {
    const old = (
      await c.query("SELECT * FROM legal_documents WHERE id=$1 FOR UPDATE", [
        req.params.id,
      ])
    ).rows[0];
    if (!old) fail(404, "Sənəd tapılmadı.");
    if (old.slug !== d.slug)
      fail(422, "Daimi sənəd ünvanı dəyişdirilə bilməz.");
    await c.query(
      "UPDATE legal_documents SET title=$2,summary=$3,category=$4,is_contract=$5,updated_at=now() WHERE id=$1",
      [old.id, d.title, d.summary, d.category, d.is_contract],
    );
    await legalAudit(c, req.admin, "document-metadata", old.id, {
      category: d.category,
    });
  });
  res.json({ ok: true });
});
r.get("/versions/:id", perm(), async (req, res) => {
  const v = (
    await pool.query(
      "SELECT v.*,d.slug,d.category FROM legal_document_versions v JOIN legal_documents d ON d.id=v.document_id WHERE v.id=$1",
      [req.params.id],
    )
  ).rows[0];
  if (!v) fail(404, "Versiya tapılmadı.");
  const { attachment, ...safe } = v;
  res.json({ version: { ...safe, hasAttachment: !!attachment } });
});
r.get("/versions/:id/pdf", perm(), async (req, res) => {
  const v = (
    await pool.query(
      "SELECT v.*,d.slug FROM legal_document_versions v JOIN legal_documents d ON d.id=v.document_id WHERE v.id=$1",
      [req.params.id],
    )
  ).rows[0];
  if (!v) fail(404, "Versiya tapılmadı.");
  legalPdf(res, v);
});
async function saveVersion(req, client, id = null) {
  const d = parse(draftSchema, req.body),
    body = clean(d.body_html);
  if (body.replace(/<[^>]*>/g, "").trim().length < 250)
    fail(422, "Sənədin mətni çox qısadır.");
  if (id) {
    const old = (
      await client.query(
        "SELECT * FROM legal_document_versions WHERE id=$1 FOR UPDATE",
        [id],
      )
    ).rows[0];
    if (!old) fail(404, "Versiya tapılmadı.");
    if (old.status === "published")
      fail(409, "Yayımlanmış versiya dəyişməzdir. Yeni versiya yaradın.");
    await client.query(
      `UPDATE legal_document_versions SET version=$2,title=$3,summary=$4,body_html=$5,content_hash=$6,change_summary=$7,requires_reaccept=$8,effective_at=$9,status='draft',reviewed_at=NULL,reviewer_name=NULL,review_reference=NULL,updated_at=now() WHERE id=$1`,
      [
        id,
        d.version,
        d.title,
        d.summary,
        body,
        digest(body),
        d.change_summary,
        d.requires_reaccept,
        d.effective_at || null,
      ],
    );
  } else {
    id = (
      await client.query(
        `INSERT INTO legal_document_versions(document_id,version,title,summary,body_html,content_hash,change_summary,requires_reaccept,effective_at,created_by,sources) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE((SELECT sources FROM legal_document_versions WHERE document_id=$1 ORDER BY created_at DESC LIMIT 1),'[]'::jsonb)) RETURNING id`,
        [
          req.params.id,
          d.version,
          d.title,
          d.summary,
          body,
          digest(body),
          d.change_summary,
          d.requires_reaccept,
          d.effective_at || null,
          req.admin.id,
        ],
      )
    ).rows[0].id;
  }
  await legalAudit(client, req.admin, "draft-saved", id, {
    hash: digest(body),
  });
  return id;
}
r.post("/documents/:id/versions", perm("create"), async (req, res) =>
  res.status(201).json({ id: await transaction((c) => saveVersion(req, c)) }),
);
r.patch("/versions/:id", perm("update"), async (req, res) =>
  res.json({
    id: await transaction((c) => saveVersion(req, c, req.params.id)),
  }),
);
r.delete("/versions/:id", perm("delete"), async (req, res) => {
  await transaction(async (c) => {
    const v = (
      await c.query(
        "DELETE FROM legal_document_versions WHERE id=$1 AND status<>'published' RETURNING id",
        [req.params.id],
      )
    ).rows[0];
    if (!v) fail(409, "Yayımlanmış versiya silinə bilməz.");
    await legalAudit(c, req.admin, "draft-deleted", v.id);
  });
  res.json({ ok: true });
});
const requiredCompany = [
  "legalName",
  "status",
  "taxId",
  "address",
  "email",
  "phone",
  "rightsEmail",
  "retentionSchedule",
  "processingRegistry",
  "legalNoticeBasis",
];
function validateCompany(data) {
  if (
    data.earlyPerformanceRequired &&
    (!data.earlyPerformanceText?.trim() ||
      !data.earlyPerformanceLegalBasis?.trim())
  )
    fail(
      422,
      "Ayrıca rəqəmsal icra razılığının mətni və hüquqi əsası tələb olunur.",
    );
  for (const key of requiredCompany)
    if (typeof data[key] !== "string" || !data[key].trim())
      fail(
        422,
        "Sahibkar rekvizitləri və hüquqi reyestr tamamlanmalıdır: " + key,
      );
  if (data.confirmed !== true) fail(422, "Rekvizitlər təsdiqlənməyib.");
  if (
    !Number.isInteger(data.noticeDays) ||
    data.noticeDays < 0 ||
    data.noticeDays > 365
  )
    fail(422, "Bildiriş müddətini hüquqi əsasla müəyyən edin.");
}
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
r.post("/versions/:id/publish", perm("publish"), async (req, res) => {
  await transaction(c => publishLegalVersion(c, req.params.id, req.admin));
  res.json({ ok: true });
});
const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
}).single("file");
r.post(
  "/versions/:id/attachment",
  perm("update"),
  pdfUpload,
  async (req, res) => {
    if (
      !req.file ||
      req.file.mimetype !== "application/pdf" ||
      req.file.buffer.subarray(0, 5).toString() !== "%PDF-"
    )
      fail(422, "Etibarlı PDF faylı seçin.");
    await transaction(async (c) => {
      const v = (
        await c.query(
          `UPDATE legal_document_versions SET attachment=$2,attachment_name=$3,attachment_hash=$4,status='draft',reviewed_at=NULL,updated_at=now() WHERE id=$1 AND status<>'published' RETURNING id`,
          [
            req.params.id,
            req.file.buffer,
            req.file.originalname.slice(0, 150),
            digest(req.file.buffer),
          ],
        )
      ).rows[0];
      if (!v) fail(409, "Yayımlanmış əlavəni dəyişmək olmaz.");
      await legalAudit(c, req.admin, "pdf-attached", v.id, {
        hash: digest(req.file.buffer),
      });
    });
    res.json({ ok: true });
  },
);
r.get("/company", perm("read", "legal-company"), async (req, res) =>
  res.json({
    settings: await legalSettings(),
    campaign: await campaignSnapshot(),
    required: requiredCompany,
  }),
);
r.put("/company", perm("update", "legal-company"), async (req, res) => {
  const data = parse(
    z.record(
      z.string(),
      z.union([z.string().max(20000), z.number(), z.boolean()]),
    ),
    req.body.data,
  );
  if (data.publicDetailsConfirmed === true) {
    const requiredPublicFields = z.object({
      legalName: z.string().trim().min(1),
      status: z.literal("Fərdi sahibkar"),
      taxId: z.string().regex(/^\d{10}$/),
      address: z.string().trim().min(1),
      email: z.email(),
      phone: z.string().regex(/^\+?[\d ()-]{7,25}$/),
    });
    if (!requiredPublicFields.safeParse(data).success)
      fail(422, "Açıq rekvizitlər üçün ad, fərdi sahibkar statusu, 10 rəqəmli VÖEN, ünvan, e-poçt və telefon daxil edin.");
  }
  if (data.confirmed) validateCompany(data);
  await transaction(async (c) => {
    await legalLock(c);
    await c.query(
      "UPDATE company_legal_settings SET data=$1,updated_at=now() WHERE id=true",
      [JSON.stringify(data)],
    );
    await legalAudit(c, req.admin, "company-settings", "company", {
      confirmed: !!data.confirmed,
      publicDetailsConfirmed: data.publicDetailsConfirmed === true,
      fields: Object.keys(data),
    });
  });
  res.json({ ok: true });
});
r.post("/enforcement", perm("publish"), async (req, res) => {
  if (typeof req.body.enabled !== "boolean") fail(422, "Aktivlik seçin.");
  await transaction(async (c) => {
    await legalLock(c);
    const s = await legalSettings(c);
    if (req.body.enabled) {
      validateCompany(s.data);
      const all = await currentVersions(c),
        required = (
          await c.query(
            "SELECT DISTINCT document_slug FROM legal_acceptance_requirements",
          )
        ).rows;
      const missing = required.filter(
        (x) => !all.some((v) => v.slug === x.document_slug),
      );
      if (missing.length)
        fail(
          409,
          "Qüvvədə olan sənədlər çatışmır: " +
            missing.map((x) => x.document_slug).join(", "),
        );
    }
    await c.query(
      "UPDATE company_legal_settings SET enforcement_enabled=$1,updated_at=now() WHERE id=true",
      [req.body.enabled],
    );
    await legalAudit(c, req.admin, "enforcement", "company", {
      enabled: req.body.enabled,
    });
  });
  res.json({ ok: true });
});
r.post("/wheel-review", perm("publish"), async (req, res) => {
  const d = parse(
    z.object({
      approved: z.boolean(),
      reviewer: z.string().min(3).max(160),
      reference: z.string().min(20).max(2000),
      startsAt: z.iso.datetime({ offset: true }),
      endsAt: z.iso.datetime({ offset: true }),
      validity: z.string().min(5).max(300),
      mechanism: z.string().min(20).max(2000),
    }),
    req.body,
  );
  if (Date.parse(d.endsAt) <= Date.parse(d.startsAt))
    fail(422, "Kampaniyanın bitmə tarixi düzgün deyil.");
  await transaction(async (c) => {
    await legalLock(c);
    const actual = await campaignSnapshot(c);
    const review = {
      ...d,
      configHash: digest(JSON.stringify(actual)),
      approvedAt: new Date().toISOString(),
      adminId: req.admin.id,
    };
    await c.query(
      "UPDATE company_legal_settings SET wheel_review=$1,updated_at=now() WHERE id=true",
      [JSON.stringify(review)],
    );
    await legalAudit(c, req.admin, "wheel-legal-review", "wheel", review);
  });
  res.json({ ok: true });
});
r.get("/acceptances", perm("read", "legal-acceptances"), async (req, res) => {
  const pdf = req.query.format === "pdf";
  const request = req.query.format && !pdf ? exportQuery(req.query) : null;
  const query = request ? request.filters : req.query;
  const params = [
    String(query.actor || "").slice(0, 80),
    String(query.operation || "").slice(0, 100),
    String(query.context || "").slice(0, 60),
  ];
  const base =
    " FROM legal_acceptances a JOIN legal_document_versions v ON v.id=a.version_id JOIN legal_documents d ON d.id=a.document_id WHERE ($1='' OR a.actor_id=$1) AND ($2='' OR a.operation_id=$2) AND ($3='' OR a.context=$3)";
  const order = "a.accepted_at DESC,a.id";
  if (request)
    return sendTable(
      res,
      request,
      {
        file: "legal-acceptances",
        id: "a.id",
        order,
        values: params,
        sql:
          "SELECT a.id,a.actor_type,a.actor_id,v.title,a.version,a.content_hash,a.accepted_at,a.context,a.kind,a.page,a.operation_id" +
          base,
        columns: [
          ["id", "Qeyd ID-si", "text", 42],
          ["actor_type", "İstifadəçi növü"],
          ["actor_id", "İstifadəçi ID-si", "text", 42],
          ["title", "Sənəd", "text", 40],
          ["version", "Versiya"],
          ["content_hash", "Məzmun izi (content_hash)", "text", 60],
          ["accepted_at", "Qəbul vaxtı", "date"],
          ["context", "Kontekst"],
          ["kind", "Növ"],
          ["page", "Səhifə"],
          ["operation_id", "Əməliyyat ID-si", "text", 42],
        ],
      },
      (client, details) =>
        legalAudit(
          client,
          req.admin,
          "acceptances-export",
          "acceptances",
          details,
        ),
    );
  const page = pdf
    ? 1
    : Math.min(1000000, Math.max(1, parseInt(query.page) || 1));
  const limit = pdf ? 5000 : 30;
  const items = (
    await pool.query(
      "SELECT a.*,v.title,d.slug,count(*) OVER()::int full_count" +
        base +
        " ORDER BY " +
        order +
        " LIMIT $4 OFFSET $5",
      [...params, limit, (page - 1) * limit],
    )
  ).rows;
  await legalAudit(
    pool,
    req.admin,
    pdf ? "acceptances-export" : "acceptances-read",
    "acceptances",
    { count: items.length },
  );
  if (pdf)
    return legalPdf(
      res,
      { title: "Müqavilə qəbul tarixçəsi", status: "export" },
      { records: items },
    );
  res.json({ items, limit, page, total: items[0]?.full_count || 0 });
});
r.get("/audit", perm("read", "legal-audit"), async (req, res) =>
  res.json({
    items: (
      await pool.query(
        "SELECT * FROM legal_audit_logs ORDER BY id DESC LIMIT 500",
      )
    ).rows,
  }),
);
r.get("/cookies", perm("read", "legal-cookies"), async (req, res) =>
  res.json({
    version: (await legalSettings()).cookie_version,
    items: (
      await pool.query(
        "SELECT id,version,necessary,functional,analytics,marketing,created_at FROM cookie_consents ORDER BY created_at DESC LIMIT 500",
      )
    ).rows,
  }),
);
r.post(
  "/cookies/version",
  perm("update", "legal-cookies"),
  async (req, res) => {
    await transaction(async (c) => {
      const s = (
        await c.query(
          "UPDATE company_legal_settings SET cookie_version=cookie_version+1 WHERE id=true RETURNING cookie_version",
        )
      ).rows[0];
      await legalAudit(c, req.admin, "cookie-version", "cookies", {
        version: s.cookie_version,
      });
    });
    res.json({ ok: true });
  },
);
r.get("/requests", perm("read", "legal-acceptances"), async (req, res) =>
  res.json({
    items: (
      await pool.query(
        "SELECT * FROM legal_rights_requests ORDER BY created_at DESC LIMIT 500",
      )
    ).rows,
  }),
);
r.patch(
  "/requests/:id",
  perm("update", "legal-acceptances"),
  async (req, res) => {
    const d = parse(
      z.object({
        status: z.enum(["verifying", "processing", "completed", "declined"]),
        response: z.string().min(10).max(5000),
      }),
      req.body,
    );
    await transaction(async (c) => {
      const row = (
        await c.query(
          "UPDATE legal_rights_requests SET status=$2,response=$3,updated_at=now() WHERE id=$1 RETURNING id,customer_id",
          [req.params.id, d.status, d.response],
        )
      ).rows[0];
      if (!row) fail(404, "Müraciət tapılmadı.");
      await legalAudit(c, req.admin, "rights-response", row.id, {
        status: d.status,
      });
      await c.query(
        "INSERT INTO legal_notification_jobs(event_key,customer_id,kind,payload) VALUES($1,$2,'rights-response',$3)",
        [
          "response:" + row.id + ":" + Date.now(),
          row.customer_id,
          JSON.stringify({ requestId: row.id, response: d.response }),
        ],
      );
    });
    res.json({ ok: true });
  },
);

r.get("/requirements", perm(), async (req, res) =>
  res.json({
    items: (
      await pool.query(
        "SELECT * FROM legal_acceptance_requirements ORDER BY context,group_key,document_slug",
      )
    ).rows,
  }),
);
r.put("/requirements", perm("publish"), async (req, res) => {
  const d = parse(
    z.object({
      context: z.enum([
        "registration",
        "login",
        "checkout",
        "topup",
        "wheel",
        "streamer-registration",
        "streamer-login",
        "widget",
        "support",
      ]),
      document_slug: z.string().regex(/^[a-z0-9-]+$/),
      kind: z.enum(["contract", "acknowledgement", "consent"]),
      group_key: z.string().regex(/^[a-z0-9-]{1,60}$/),
      label: z.string().trim().min(10).max(600),
      reviewReference: z.string().trim().min(10).max(1000),
    }),
    req.body,
  );
  await transaction(async (c) => {
    await legalLock(c);
    const current = (await currentVersions(c)).find(
      (v) => v.slug === d.document_slug,
    );
    if (!current)
      fail(
        409,
        "Əvvəlcə məqsədi açıqlayan sənədin hüquqi yoxlanılmış versiyasını yayımlayın.",
      );
    await c.query(
      "INSERT INTO legal_acceptance_requirements(context,document_slug,kind,group_key,label,per_operation) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(context,document_slug) DO UPDATE SET kind=$3,group_key=$4,label=$5,per_operation=$6",
      [
        d.context,
        d.document_slug,
        d.kind,
        d.group_key,
        d.label,
        ["checkout", "topup"].includes(d.context),
      ],
    );
    await legalAudit(c, req.admin, "acceptance-requirement", d.context, d);
  });
  res.json({ ok: true });
});
