import {recordLegal} from './legal-core.js';
import { supportCustomer } from "./support-customer.js";
import { supportSettings, requireSupport } from "./support-settings.js";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import multer from "multer";
import sharp from "sharp";
import { pool, transaction, fail, audit } from "./db.js";
import {
  config,
  root,
  frontendRoot,
  uploadsRoot,
  uploadUrl,
} from "./config.js";
import {
  hash,
  verifyPassword,
  passwordHash,
  random,
  csrfToken,
} from "./security.js";
import { can } from "./modules.js";
import { aiSettings, aiContext, aiReply } from "./support-ai.js";
import {
  uuid,
  cookieOptions,
  supportOnly,
  chatOnly,
  visitorIdentity,
  supportIdentity,
  ticket,
  conversation,
  openConversation,
  sendMessage,
  transition,
  readConversation,
  messages,
  publish,
  onlineOperators,
  history,
  mayReply,
} from "./support-core.js";
export const support = Router(),
  chat = Router();
const loginLimit = rateLimit({
  windowMs: 900000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Çox sayda giriş cəhdi. 15 dəqiqə sonra yoxlayın." },
});
const messageLimit = rateLimit({
  windowMs: 60000,
  limit: 50,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Çox sayda mesaj. Bir qədər gözləyin." },
});
const fileLimit = rateLimit({
  windowMs: 60000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Fayl limiti keçildi." },
});
const draftLimit = rateLimit({
  windowMs: 60000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "AI təklif limiti keçildi." },
});
const dummy = passwordHash(random());
support.get("/session", async (req, res) => {
  const actor = await supportIdentity(req.cookies);
  res.json({
    operator: actor
      ? {
          id: actor.id,
          name: actor.name,
          avatar: uploadUrl(actor.avatar),
          canWrite: can(actor, "support", "create"),
          isSuper: actor.role_id === "super_admin",
          status: actor.status,
          canManage: can(actor, "support", "update"),
        }
      : null,
    csrf: csrfToken(req, res),
    ai: { available: aiSettings().ready },
  });
});
support.post("/login", loginLimit, async (req, res) => {
  const email = String(req.body?.email || "")
      .trim()
      .toLowerCase(),
    password = String(req.body?.password || "");
  if (email.length > 254 || password.length > 128)
    fail(422, "Giriş məlumatlarını yoxlayın.");
  const row = (
    await pool.query(
      "SELECT a.*,r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.email=$1",
      [email],
    )
  ).rows[0];
  const valid = await verifyPassword(
    password,
    row?.password_hash || (await dummy),
  );
  if (!row?.active || !valid || !can(row, "support"))
    fail(401, "Giriş məlumatları yanlışdır və ya dəstək səlahiyyəti yoxdur.");
  const token = random();
  await transaction(async (client) => {
    const fresh = (
      await client.query(
        "SELECT a.*,r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=$1 FOR UPDATE OF a",
        [row.id],
      )
    ).rows[0];
    if (
      !fresh?.active ||
      fresh.deleted_at ||
      fresh.password_hash !== row.password_hash ||
      !can(fresh, "support")
    )
      fail(401, "Giriş məlumatları yanlışdır və ya dəstək səlahiyyəti yoxdur.");
    await client.query(
      "INSERT INTO support_sessions(token_hash,admin_id) VALUES($1,$2)",
      [hash(token), fresh.id],
    );
    await client.query(
      "INSERT INTO support_operators(admin_id,status) VALUES($1,'online') ON CONFLICT(admin_id) DO UPDATE SET status='online',last_seen_at=now()",
      [fresh.id],
    );
    await client.query("DELETE FROM support_google_states WHERE admin_id=$1", [
      fresh.id,
    ]);
    await audit(
      client,
      fresh,
      "support_password_login",
      "authentication",
      fresh.id,
    );
  });
  res.cookie("dg_support", token, { ...cookieOptions, maxAge: 8 * 3600000 });
  res.json({ ok: true });
});
// Retired operator OAuth callbacks never create a session.
support.get("/google/callback", (req, res) =>
  res.redirect(303, new URL("/support-admin/login", config.supportOrigin).href),
);

support.use(supportOnly);
support.post("/logout", async (req, res) => {
  await pool.query("DELETE FROM support_sessions WHERE token_hash=$1", [
    hash(req.cookies.dg_support),
  ]);
  await pool.query(
    "UPDATE support_operators SET status='offline',last_seen_at=now() WHERE admin_id=$1",
    [req.support.id],
  );
  res.clearCookie("dg_support", cookieOptions);
  res.json({ ok: true });
});
support.post("/socket-ticket", (req, res) =>
  res.json({ ticket: ticket(req.support) }),
);
support.patch("/presence", async (req, res) => {
  const status = req.body?.status;
  if (!["online", "busy", "offline"].includes(status))
    fail(422, "Status düzgün deyil.");
  await pool.query(
    "INSERT INTO support_operators(admin_id,status) VALUES($1,$2) ON CONFLICT(admin_id) DO UPDATE SET status=$2,last_seen_at=now()",
    [req.support.id, status],
  );
  res.json({ ok: true, operators: await onlineOperators() });
});
support.get("/overview", async (req, res) => {
  const counts = (
    await pool.query(
      `SELECT count(*) FILTER(WHERE status='waiting')::int AS waiting,count(*) FILTER(WHERE status='active')::int AS active,count(*) FILTER(WHERE status='ai')::int AS ai,count(*) FILTER(WHERE status='closed')::int AS closed,count(*) FILTER(WHERE assigned_to=$1 AND status='active')::int AS mine FROM chat_conversations`,
      [req.support.id],
    )
  ).rows[0];
  const average = (
    await pool.query(
      "SELECT round(avg(extract(epoch FROM accepted_at-waiting_at))) AS seconds FROM chat_conversations WHERE accepted_at IS NOT NULL AND waiting_at IS NOT NULL AND accepted_at>now()-interval '7 days'",
    )
  ).rows[0];
  res.json({
    counts,
    averageResponseSeconds:
      average.seconds === null ? null : Number(average.seconds),
    operators: await onlineOperators(),
    aiAvailable: aiSettings().ready,
  });
});
support.get("/conversations", async (req, res) => {
  const filter = String(req.query.filter || "all");
  if (!["all", "waiting", "active", "ai", "mine", "closed"].includes(filter))
    fail(422, "Filtr düzgün deyil.");
  const q = "%" + String(req.query.q || "").slice(0, 100) + "%",
    before = Number(req.query.offset) || 0;
  const rows = (
    await pool.query(
      `SELECT c.id,c.status,c.assigned_to,c.updated_at,c.created_at,c.customer_seen_at,coalesce(u.name,'Qonaq') AS customer_name,u.avatar,a.name AS operator_name,(SELECT body FROM chat_messages WHERE conversation_id=c.id ORDER BY seq DESC LIMIT 1) AS last_message,(SELECT count(*)::int FROM chat_messages WHERE conversation_id=c.id AND sender='customer' AND seq>c.operator_read_seq) AS unread,count(*) OVER()::int AS total FROM chat_conversations c LEFT JOIN customers u ON u.id=c.customer_id LEFT JOIN administrators a ON a.id=c.assigned_to WHERE ($1='all' OR c.status=$1 OR ($1='mine' AND c.assigned_to=$2 AND c.status='active')) AND (coalesce(u.name,'Qonaq') ILIKE $3 OR c.id::text ILIKE $3 ${can(req.support, "customers") ? "OR u.email ILIKE $3" : ""}) ORDER BY c.updated_at DESC LIMIT 40 OFFSET $4`,
      [filter, req.support.id, q, Math.max(0, Math.min(before, 100000))],
    )
  ).rows;
  res.json({
    items: rows.map((r) => ({ ...r, avatar: uploadUrl(r.avatar) })),
    total: rows[0]?.total || 0,
  });
});
support.get("/conversations/:id", async (req, res) => {
  const actor = req.support,
    data = await messages(actor, req.params.id, req.query),
    row = data.conversation;
  const notes = (
    await pool.query(
      "SELECT n.id,n.body,n.created_at,a.name AS author FROM chat_notes n JOIN administrators a ON a.id=n.operator_id WHERE n.conversation_id=$1 ORDER BY n.created_at DESC LIMIT 80",
      [row.id],
    )
  ).rows;
  const changes = (
    await pool.query(
      "SELECT h.action,h.details,h.created_at,a.name AS operator_name FROM chat_history h LEFT JOIN administrators a ON a.id=h.operator_id WHERE h.conversation_id=$1 ORDER BY h.id DESC LIMIT 40",
      [row.id],
    )
  ).rows;
  let customer = { name: "Qonaq", guest: true };
  if (row.customer_id) {
    const fields = can(actor, "customers")
      ? "id,name,email,phone,avatar,created_at"
      : "name,avatar";
    customer = (
      await pool.query(`SELECT ${fields} FROM customers WHERE id=$1`, [
        row.customer_id,
      ])
    ).rows[0];
    customer.avatar = uploadUrl(customer.avatar);
    if (can(actor, "payments")) {
      customer.walletCents = Number(
        (
          await pool.query(
            "SELECT coalesce(sum(amount_cents),0) AS n FROM customer_wallet_ledger WHERE customer_id=$1",
            [row.customer_id],
          )
        ).rows[0].n,
      );
      customer.bonusPoints = Number(
        (
          await pool.query(
            "SELECT coalesce(sum(amount),0) AS n FROM bonus_ledger WHERE customer_id=$1",
            [row.customer_id],
          )
        ).rows[0].n,
      );
    }
    if (can(actor, "orders")) {
      customer.orderCount = Number(
        (
          await pool.query("SELECT count(*) FROM confirmed_orders WHERE customer_id=$1", [
            row.customer_id,
          ])
        ).rows[0].count,
      );
      customer.orders = (
        await pool.query(
          "SELECT id,number,status,payment_status,total_cents,created_at FROM confirmed_orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 6",
          [row.customer_id],
        )
      ).rows;
    }
  }
  if (
    row.customer_id &&
    (actor.support_only || actor.role_id === "super_admin")
  ) {
    customer = await supportCustomer(row.customer_id);
    customer.avatar = uploadUrl(customer.avatar);
  }
  const previous = (
    await pool.query(
      "SELECT id,status,created_at FROM chat_conversations WHERE id<>$1 AND ((customer_id IS NOT NULL AND customer_id=$2) OR (visitor_id IS NOT NULL AND visitor_id=$3)) ORDER BY created_at DESC LIMIT 12",
      [row.id, row.customer_id, row.visitor_id],
    )
  ).rows;
  res.json({ ...data, customer, notes, changes, previous });
});
support.get("/conversations/:id/orders/:orderId", async (req, res) => {
  const row = await conversation(req.support, req.params.id);
  if (
    !row.customer_id ||
    !(req.support.support_only || can(req.support, "orders"))
  )
    fail(403, "Sifarişə baxmaq səlahiyyəti yoxdur.");
  const order = (
    await pool.query(
      "SELECT id,number,status,payment_status,payment_method,total_cents,created_at FROM confirmed_orders WHERE id=$1 AND customer_id=$2",
      [req.params.orderId, row.customer_id],
    )
  ).rows[0];
  if (!order) fail(404, "Sifariş tapılmadı.");
  const items = (
    await pool.query(
      "SELECT name,quantity,unit_cents,game_account FROM order_items WHERE order_id=$1",
      [order.id],
    )
  ).rows;
  res.json({ order, items });
});
support.get("/conversations/:id/search", async (req, res) => {
  await conversation(req.support, req.params.id);
  const q = String(req.query.q || "")
    .trim()
    .slice(0, 120);
  if (!q) return res.json({ messages: [] });
  res.json({
    messages: (
      await pool.query(
        "SELECT m.*,a.name AS operator_name FROM chat_messages m LEFT JOIN administrators a ON a.id=m.operator_id WHERE m.conversation_id=$1 AND m.body ILIKE $2 ORDER BY seq DESC LIMIT 60",
        [req.params.id, "%" + q + "%"],
      )
    ).rows.reverse(),
  });
});
support.post("/conversations/:id/messages", messageLimit, async (req, res) => {
  if (!can(req.support, "support", "create"))
    fail(403, "Mesaj göndərmək səlahiyyəti yoxdur.");
  res
    .status(201)
    .json({ message: await sendMessage(req.support, req.params.id, req.body) });
});
support.post("/conversations/:id/action", async (req, res) => {
  await transition(
    req.support,
    req.params.id,
    req.body?.action,
    req.body?.target,
  );
  res.json({ ok: true });
});
support.post("/conversations/:id/read", async (req, res) => {
  await readConversation(req.support, req.params.id, req.body?.seq, req.body?.deliveredOnly === true);
  res.json({ ok: true });
});
support.post("/conversations/:id/notes", messageLimit, async (req, res) => {
  if (!can(req.support, "support", "create"))
    fail(403, "Qeyd yazmaq səlahiyyəti yoxdur.");
  const body = String(req.body?.text || "").trim();
  if (!body || body.length > 4000) fail(422, "Qeyd 1–4000 simvol olmalıdır.");
  await transaction(async (client) => {
    const row = await conversation(req.support, req.params.id, client);
    await client.query(
      "INSERT INTO chat_notes(conversation_id,operator_id,body) VALUES($1,$2,$3)",
      [row.id, req.support.id, body],
    );
    await history(client, row, req.support, "note_added");
    await publish(client, row.id, "note");
  });
  res.status(201).json({ ok: true });
});
support.post("/conversations/:id/draft", draftLimit, async (req, res) => {
  await requireSupport(pool, { ai: true });
  await conversation(req.support, req.params.id);
  if (!aiSettings().ready)
    return res
      .status(503)
      .json({ error: "AI API açarı və model konfiqurasiya edilməyib." });
  try {
    const context = await aiContext(req.params.id);
    if (!can(req.support, "payments") || !can(req.support, "orders"))
      context.context.account = null;
    const reply = await aiReply(context, { draft: true });
    res.json({ draft: reply.text });
  } catch {
    fail(503, "AI təklifi hazırda əldə edilmir. Yenidən yoxlayın.");
  }
});
chat.get("/settings", async (req, res) => {
  const value = await supportSettings();
  res.json({ ...value, aiAvailable: value.aiEnabled && aiSettings().ready });
});
chat.get("/session", async (req, res) => {
  const settings = await supportSettings();
  const actor = await visitorIdentity(req, res);
  res.json({
    settings,
    identity: {
      id: actor.id,
      kind: actor.kind,
      name: actor.name,
      avatar: uploadUrl(actor.avatar),
    },
    csrf: csrfToken(req, res),
    ai: { available: aiSettings().ready },
    operatorsOnline: (await onlineOperators()).filter(
      (x) => x.status === "online",
    ).length,
  });
});
chat.use(chatOnly);
chat.post("/socket-ticket", (req, res) =>
  res.json({ ticket: ticket(req.chat) }),
);
chat.post("/conversations", messageLimit, async (req, res) => {
  await transaction(c=>recordLegal(c,"support",req.customer?{type:"customer",id:req.customer.id}:{type:"visitor",id:req.chat.id},req.body.legal));
  res.status(201).json({ conversation: await openConversation(req.chat) });
});
chat.get("/conversations", async (req, res) => {
  const col = req.chat.kind === "customer" ? "customer_id" : "visitor_id";
  res.json({
    items: (
      await pool.query(
        `SELECT id,status,created_at,updated_at,(SELECT count(*)::int FROM chat_messages WHERE conversation_id=c.id AND sender<>'customer' AND seq>c.customer_read_seq) AS unread FROM chat_conversations c WHERE ${col}=$1 ORDER BY created_at DESC LIMIT 40`,
        [req.chat.id],
      )
    ).rows,
  });
});
chat.get("/conversations/:id", async (req, res) =>
  res.json(await messages(req.chat, req.params.id, req.query)),
);
chat.post("/conversations/:id/messages", messageLimit, async (req, res) =>
  res
    .status(201)
    .json({ message: await sendMessage(req.chat, req.params.id, req.body) }),
);
chat.post("/conversations/:id/handoff", messageLimit, async (req, res) => {
  await transition(req.chat, req.params.id, "queue");
  res.json({ ok: true });
});
chat.post("/conversations/:id/read", async (req, res) => {
  await readConversation(req.chat, req.params.id, req.body?.seq, req.body?.deliveredOnly === true);
  res.json({ ok: true });
});
chat.post("/conversations/:id/presence", async (req, res) => {
  await conversation(req.chat, req.params.id);
  await pool.query(
    "UPDATE chat_conversations SET customer_seen_at=now() WHERE id=$1",
    [req.params.id],
  );
  res.json({ ok: true });
});

const privateRoot = path.resolve(
  root,
  process.env.SUPPORT_FILE_DIR || "private/support",
);
for (const publicRoot of [frontendRoot, uploadsRoot]) {
  const relative = path.relative(publicRoot, privateRoot);
  if (
    !relative ||
    (!relative.startsWith(".." + path.sep) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  )
    throw new Error("SUPPORT_FILE_DIR must be outside public directories");
}
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
}).single("file");
async function uploadFile(req, res, actor) {
  const row = await conversation(actor, req.params.id);
  mayReply(actor, row);
  await new Promise((resolve, reject) =>
    upload(req, res, (e) => (e ? reject(e) : resolve())),
  );
  const f = req.file;
  if (!f || !f.buffer.length) fail(422, "Fayl seçin.");
  let buffer = f.buffer,
    mime = "",
    extension = "";
  if (
    (buffer[0] === 0xff && buffer[1] === 0xd8) ||
    buffer
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    (buffer.subarray(0, 4).toString() === "RIFF" &&
      buffer.subarray(8, 12).toString() === "WEBP")
  ) {
    try {
      buffer = await sharp(buffer, {
        limitInputPixels: 16000000,
        animated: false,
      })
        .rotate()
        .resize({
          width: 2000,
          height: 2000,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 86 })
        .toBuffer();
      mime = "image/webp";
      extension = ".webp";
    } catch {
      fail(422, "Şəkil faylı etibarlı deyil.");
    }
  } else if (
    buffer.subarray(0, 5).toString() === "%PDF-" &&
    buffer.subarray(-1024).toString().includes("%%EOF")
  ) {
    mime = "application/pdf";
    extension = ".pdf";
  } else if (/\.txt$/i.test(f.originalname)) {
    try {
      const value = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error();
      mime = "text/plain";
      extension = ".txt";
    } catch {
      fail(422, "Mətn faylı UTF-8 formatında olmalıdır.");
    }
  } else fail(422, "Yalnız JPG, PNG, WebP, PDF və TXT faylları qəbul olunur.");
  const storage = crypto.randomUUID() + extension,
    name =
      path
        .basename(f.originalname)
        .replace(/[\x00-\x1f"<>\\/]/g, "")
        .slice(0, 110) || "fayl" + extension;
  await fs.mkdir(privateRoot, { recursive: true });
  await fs.writeFile(path.join(privateRoot, storage), buffer, {
    flag: "wx",
    mode: 0o600,
  });
  try {
    const result = await transaction(async (client) => {
      await conversation(actor, row.id, client, { lock: true });
      const used = Number(
        (
          await client.query(
            "SELECT coalesce(sum(bytes),0) AS n FROM chat_files WHERE conversation_id=$1",
            [row.id],
          )
        ).rows[0].n,
      );
      if (used + buffer.length > 50 * 1024 * 1024)
        fail(422, "Bu söhbətin fayl həcmi limiti dolub.");
      return (
        await client.query(
          "INSERT INTO chat_files(conversation_id,storage_name,name,mime,bytes,owner_kind,owner_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,name,mime,bytes",
          [row.id, storage, name, mime, buffer.length, actor.kind, actor.id],
        )
      ).rows[0];
    });
    res.status(201).json({ file: result });
  } catch (e) {
    await fs.unlink(path.join(privateRoot, storage)).catch(() => {});
    throw e;
  }
}
async function downloadFile(req, res, actor) {
  if (!uuid(req.params.fileId)) fail(404, "Fayl tapılmadı.");
  const row = (
    await pool.query("SELECT * FROM chat_files WHERE id=$1", [
      req.params.fileId,
    ])
  ).rows[0];
  if (!row) fail(404, "Fayl tapılmadı.");
  await conversation(actor, row.conversation_id);
  if (
    !row.message_seq &&
    (row.owner_kind !== actor.kind || row.owner_id !== actor.id)
  )
    fail(404, "Fayl tapılmadı.");
  res.set({
    "Content-Type": row.mime,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": `${row.mime.startsWith("image/") ? "inline" : "attachment"}; filename="download${path.extname(row.storage_name)}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
  });
  res.sendFile(path.join(privateRoot, row.storage_name), { dotfiles: "allow" });
}
chat.post("/conversations/:id/files", fileLimit, (req, res) =>
  uploadFile(req, res, req.chat),
);
chat.get("/files/:fileId", (req, res) => downloadFile(req, res, req.chat));
support.post("/conversations/:id/files", fileLimit, (req, res) => {
  if (!can(req.support, "support", "create"))
    fail(403, "Fayl göndərmək səlahiyyəti yoxdur.");
  return uploadFile(req, res, req.support);
});
support.get("/files/:fileId", (req, res) =>
  downloadFile(req, res, req.support),
);
