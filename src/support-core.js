import {validateLegal,pendingLegal,legalError} from './legal-core.js';
import { supportSettings, requireSupport } from "./support-settings.js";
import crypto from "node:crypto";
import { pool, transaction, fail } from "./db.js";
import { hash, hmac, equal } from "./security.js";
import { can } from "./modules.js";
import { config } from "./config.js";
import { publicData } from "./storefront.js";
import { attachProducts } from "./support-products.js";

export const uuid = (value) =>
  /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(
    value || "",
  );
export const cookieOptions = {
  httpOnly: true,
  secure: config.production,
  sameSite: "lax",
  path: "/",
};
export const welcome =
  "Salam! Digione süni intellekt dəstək assistentiyəm. Sizə necə kömək edə bilərəm?";
export const handoffText =
  "Sizi canlı dəstək operatorumuza yönləndirirəm. Zəhmət olmasa, bir qədər gözləyin.";
export const normalize = (text) =>
  String(text)
    .toLocaleLowerCase("az")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("ı", "i")
    .replaceAll("ə", "e");
export const wantsOperator = (text) =>
  /operatora baglan|canli destek|adminle danismaq isteyirem|real insanla danismaq isteyirem/.test(
    normalize(text),
  );
export function parseCookies(raw = "") {
  const out = {};
  for (const part of raw.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    try {
      out[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1));
    } catch {}
  }
  return out;
}
export async function supportIdentity(cookies = {}) {
  if (!/^[a-f\d]{64}$/i.test(cookies.dg_support || "")) return null;
  const actor = (
    await pool.query(
      `SELECT a.id,a.name,a.avatar,a.role_id,a.support_only,r.permissions,coalesce(o.status,'offline') AS status FROM support_sessions s JOIN administrators a ON a.id=s.admin_id JOIN roles r ON r.id=a.role_id LEFT JOIN support_operators o ON o.admin_id=a.id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.active AND a.deleted_at IS NULL`,
      [hash(cookies.dg_support)],
    )
  ).rows[0];
  return can(actor, "support") ? { ...actor, kind: "operator" } : null;
}
export async function visitorIdentity(req, res) {
  if (req.customer) return { ...req.customer, kind: "customer" };
  const token = req.cookies?.dg_chat;
  let visitor = /^[a-f\d]{64}$/i.test(token || "")
    ? (
        await pool.query(
          "SELECT id FROM chat_visitors WHERE token_hash=$1 AND expires_at>now()",
          [hash(token)],
        )
      ).rows[0]
    : null;
  if (!visitor && res) {
    const value = crypto.randomBytes(32).toString("hex");
    visitor = (
      await pool.query(
        "INSERT INTO chat_visitors(token_hash) VALUES($1) RETURNING id",
        [hash(value)],
      )
    ).rows[0];
    res.cookie("dg_chat", value, { ...cookieOptions, maxAge: 90 * 86400000 });
  }
  return visitor ? { ...visitor, name: "Qonaq", kind: "visitor" } : null;
}
export async function socketIdentity(cookies, kind) {
  if (kind === "operator") return supportIdentity(cookies);
  if (kind === "customer") {
    if (!/^[a-f\d]{64}$/i.test(cookies.dg_customer || "")) return null;
    const row = (
      await pool.query(
        "SELECT c.id,c.name,c.avatar FROM sessions s JOIN customers c ON c.id=s.customer_id WHERE s.token_hash=$1 AND s.expires_at>now() AND c.active",
        [hash(cookies.dg_customer)],
      )
    ).rows[0];
    return row ? { ...row, kind: "customer" } : null;
  }
  return visitorIdentity({ cookies });
}
export async function supportOnly(req, res, next) {
  try {
    req.support = await supportIdentity(req.cookies);
    if (!req.support) fail(401, "Dəstək panelinə daxil olun.");
    next();
  } catch (e) {
    next(e);
  }
}
export async function chatOnly(req, res, next) {
  try {
    req.chat = await visitorIdentity(req);
    if (!req.chat) fail(401, "Çat sessiyasını yenidən başladın.");
    next();
  } catch (e) {
    next(e);
  }
}
export function ticket(actor) {
  const value = Buffer.from(
    JSON.stringify({
      id: actor.id,
      kind: actor.kind,
      expires: Date.now() + 60000,
    }),
  ).toString("base64url");
  return value + "." + hmac("chat:" + value);
}
export function verifyTicket(value) {
  try {
    const [payload, signature] = String(value || "").split(".");
    if (!equal(signature, hmac("chat:" + payload))) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url"));
    return data.expires > Date.now() && data.expires < Date.now() + 65000
      ? data
      : null;
  } catch {
    return null;
  }
}
export function owns(actor, row) {
  return (
    actor?.kind === "operator" ||
    (actor?.kind === "customer"
      ? row.customer_id === actor.id
      : row.visitor_id === actor?.id)
  );
}
export async function conversation(
  actor,
  id,
  client = pool,
  { lock = false } = {},
) {
  if (!uuid(id)) fail(404, "Söhbət tapılmadı.");
  const row = (
    await client.query(
      "SELECT * FROM chat_conversations WHERE id=$1" +
        (lock ? " FOR UPDATE" : ""),
      [id],
    )
  ).rows[0];
  if (!row || !owns(actor, row)) fail(404, "Söhbət tapılmadı.");
  return row;
}
export function mayReply(actor, row) {
  if (
    actor.kind === "operator" &&
    (row.status !== "active" || row.assigned_to !== actor.id)
  )
    fail(409, "Əvvəlcə söhbəti qəbul edin.");
  if (row.status === "closed")
    fail(409, "Söhbət tamamlanıb. Yeni söhbət başladın.");
}
export async function publish(client, id, type = "changed") {
  const latest =
    type === "message" || type === "queued"
      ? (
          await client.query(
            "SELECT seq,sender FROM chat_messages WHERE conversation_id=$1 ORDER BY seq DESC LIMIT 1",
            [id],
          )
        ).rows[0]
      : null;
  await client.query("SELECT pg_notify('digione_support',$1)", [
    JSON.stringify({
      id,
      type,
      ...(latest ? { seq: latest.seq, sender: latest.sender } : {}),
    }),
  ]);
}
export async function addMessage(
  client,
  id,
  sender,
  body,
  { operatorId = null, nonce = crypto.randomUUID() } = {},
) {
  const row = (
    await client.query(
      "INSERT INTO chat_messages(conversation_id,sender,operator_id,body,nonce) VALUES($1,$2,$3,$4,$5) RETURNING *",
      [id, sender, operatorId, body, nonce],
    )
  ).rows[0];
  await client.query(
    "UPDATE chat_conversations SET updated_at=now() WHERE id=$1",
    [id],
  );
  return row;
}
export async function history(client, row, actor, action, details = {}) {
  await client.query(
    "INSERT INTO chat_history(conversation_id,operator_id,action,details) VALUES($1,$2,$3,$4)",
    [row.id, actor?.kind === "operator" ? actor.id : null, action, details],
  );
}
export async function onlineOperators(client = pool) {
  return (
    await client.query(
      `SELECT a.id,a.name,a.avatar,o.status FROM support_operators o JOIN administrators a ON a.id=o.admin_id JOIN roles r ON r.id=a.role_id WHERE a.active AND o.last_seen_at>now()-interval '75 seconds' AND o.status<>'offline' AND (a.role_id='super_admin' OR r.permissions->'support' ? 'read') ORDER BY a.name`,
    )
  ).rows;
}
export async function openConversation(actor) {
  return transaction(async (client) => {
    await validateLegal("support",{type:actor.kind==="customer"?"customer":"visitor",id:actor.id},{},client);
    const settings = await requireSupport(client);
    // One active thread per authenticated account or browser; concurrent tabs converge.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      actor.kind + actor.id,
    ]);
    const column = actor.kind === "customer" ? "customer_id" : "visitor_id";
    let row = (
      await client.query(
        `SELECT * FROM chat_conversations WHERE ${column}=$1 AND status<>'closed' ORDER BY created_at DESC LIMIT 1`,
        [actor.id],
      )
    ).rows[0];
    if (!row) {
      row = (
        await client.query(
          `INSERT INTO chat_conversations(${column},customer_seen_at) VALUES($1,now()) RETURNING *`,
          [actor.id],
        )
      ).rows[0];
      await addMessage(client, row.id, "system", settings.welcome);
      if (!settings.aiEnabled)
        await queueConversation(client, row, actor, { allowOffline: true });
      await history(client, row, actor, "created");
      await publish(client, row.id, "created");
    }
    return row;
  });
}
export async function sendMessage(actor, id, input = {}) {

  const body = String(input.text || "").trim();
  const files = input.fileIds || [];
  if (
    !uuid(input.nonce) ||
    body.length > 6000 ||
    (!body && !files.length) ||
    !Array.isArray(files) ||
    files.length > 3 ||
    files.some((x) => !uuid(x))
  )
    fail(422, "Mesaj və ya fayl seçimini yoxlayın.");
  return transaction(async (client) => {
  if(actor.kind!=="operator"){if(actor.kind==="customer"){const pending=await pendingLegal({type:"customer",id:actor.id},client);if(pending.length)throw legalError("Yenilənmiş hesab müqavilələrini təsdiqləyin.",pending);}await validateLegal("support",{type:actor.kind==="customer"?"customer":"visitor",id:actor.id},{},client);}
    const settings = await requireSupport(client, {
      operator: actor.kind === "operator",
    });
    const row = await conversation(actor, id, client, { lock: true });
    const sender = actor.kind === "operator" ? "operator" : "customer";
    const existing = (
      await client.query(
        "SELECT * FROM chat_messages WHERE conversation_id=$1 AND sender=$2 AND nonce=$3",
        [id, sender, input.nonce],
      )
    ).rows[0];
    if (existing) {
      if (sender === "operator" && existing.operator_id !== actor.id)
        fail(409, "Mesaj açarı artıq istifadə edilib.");
      return existing;
    }
    mayReply(actor, row);
    // DB-backed limits also apply to API clients and simultaneous requests.
    if (
      Number(
        (
          await client.query(
            "SELECT count(*) FROM chat_messages WHERE conversation_id=$1 AND sender=$2 AND created_at>now()-interval '1 minute'",
            [id, sender],
          )
        ).rows[0].count,
      ) >= 20
    )
      fail(429, "Mesaj limiti keçildi. Bir qədər gözləyin.");
    const attached = (
      await client.query(
        "SELECT id FROM chat_files WHERE id=ANY($1::uuid[]) AND conversation_id=$2 AND owner_kind=$3 AND owner_id=$4 AND message_seq IS NULL FOR UPDATE",
        [files, id, actor.kind, actor.id],
      )
    ).rows;
    if (attached.length !== new Set(files).size)
      fail(422, "Fayllar bu söhbətə aid deyil və ya artıq göndərilib.");
    const message = await addMessage(client, id, sender, body, {
      operatorId: actor.kind === "operator" ? actor.id : null,
      nonce: input.nonce,
    });
    await client.query(
      "UPDATE chat_files SET message_seq=$1 WHERE id=ANY($2::uuid[])",
      [message.seq, files],
    );
    if (sender === "customer") {
      await client.query(
        "UPDATE chat_conversations SET customer_seen_at=now(),ai_generation=ai_generation+1 WHERE id=$1",
        [id],
      );
      if (
        (wantsOperator(body) || !settings.aiEnabled) &&
        row.status === "ai" &&
        settings.operatorsEnabled &&
        settings.withinHours
      )
        await queueConversation(client, row, actor);
      else if (row.status === "ai" && settings.aiEnabled)
        await client.query(
          "INSERT INTO chat_ai_jobs(message_seq,conversation_id,generation) SELECT $1,id,ai_generation FROM chat_conversations WHERE id=$2",
          [message.seq, id],
        );
    }
    await publish(client, id, "message");
    return message;
  });
}
export async function queueConversation(
  client,
  row,
  actor,
  { allowOffline = false } = {},
) {
  const settings = await requireSupport(client, { operator: !allowOffline });
  if (row.status !== "ai") return;
  await client.query(
    "UPDATE chat_conversations SET status='waiting',assigned_to=NULL,waiting_at=now(),ai_generation=ai_generation+1 WHERE id=$1",
    [row.id],
  );
  row.status = "waiting";
  row.assigned_to = null;
  await addMessage(client, row.id, "ai", handoffText);
  if (
    !settings.operatorsEnabled ||
    !settings.withinHours ||
    !(await onlineOperators(client)).some((x) => x.status === "online")
  )
    await addMessage(client, row.id, "system", settings.offlineMessage);
  await history(client, row, actor, "queued");
  await publish(client, row.id, "queued");
}
export async function transition(actor, id, action, target) {
  return transaction(async (client) => {
    const row = await conversation(actor, id, client, { lock: true });
    if (action === "queue") {
      if (actor.kind === "operator") fail(403, "Bu əməliyyat müştəri üçündür.");
      if (row.status === "closed") fail(409, "Yeni söhbət başladın.");
      await queueConversation(client, row, actor);
      return;
    }
    if (actor.kind !== "operator")
      fail(403, "Operator səlahiyyəti tələb olunur.");
    if (!can(actor, "support", "update"))
      fail(403, "Söhbəti idarə etmək səlahiyyətin yoxdur.");
    if (action === "accept") {
      await requireSupport(client, { operator: true });
      if (row.status !== "waiting")
        fail(409, "Söhbət artıq qəbul edilib və ya növbədə deyil.");
      if (
        !(await onlineOperators(client)).some(
          (x) => x.id === actor.id && x.status === "online",
        )
      )
        fail(409, "Əvvəlcə statusunu Onlayn et.");
      await client.query(
        "UPDATE chat_conversations SET status='active',assigned_to=$2,accepted_at=now(),ai_generation=ai_generation+1 WHERE id=$1",
        [id, actor.id],
      );
      await addMessage(client, id, "system", actor.name + " söhbətə qoşuldu.");
    } else {
      if (row.status === "closed") fail(409, "Söhbət artıq tamamlanıb.");
      if (row.assigned_to !== actor.id && actor.role_id !== "super_admin")
        fail(403, "Yalnız öz söhbətini idarə edə bilərsən.");
      if (action === "transfer") {
        if (
          !uuid(target) ||
          !(await onlineOperators(client)).some(
            (x) => x.id === target && x.status === "online",
          )
        )
          fail(422, "Onlayn operator seçin.");
        await client.query(
          "UPDATE chat_conversations SET assigned_to=$2,ai_generation=ai_generation+1 WHERE id=$1",
          [id, target],
        );
        const to = (
          await client.query("SELECT name FROM administrators WHERE id=$1", [
            target,
          ])
        ).rows[0];
        await addMessage(
          client,
          id,
          "system",
          "Söhbət " + to.name + " operatoruna ötürüldü.",
        );
      } else if (action === "ai") {
        await requireSupport(client, { ai: true });
        await client.query(
          "UPDATE chat_conversations SET status='ai',assigned_to=NULL,ai_generation=ai_generation+1 WHERE id=$1",
          [id],
        );
        await addMessage(
          client,
          id,
          "system",
          "Söhbət AI dəstəyinə qaytarıldı. Sualını yaza bilərsən.",
        );
      } else if (action === "close") {
        await client.query(
          "UPDATE chat_conversations SET status='closed',closed_at=now(),ai_generation=ai_generation+1 WHERE id=$1",
          [id],
        );
        await addMessage(
          client,
          id,
          "system",
          "Söhbət tamamlandı. Yeni söhbətlə AI dəstəyinə yenidən keçə bilərsən.",
        );
      } else fail(422, "Əməliyyat düzgün deyil.");
    }
    await history(
      client,
      row,
      actor,
      action,
      action === "transfer" ? { target } : {},
    );
    await publish(client, id, action);
  });
}
export async function readConversation(actor, id, seq, deliveredOnly = false) {
  const value = Number(seq);
  if (!Number.isSafeInteger(value) || value < 0)
    fail(422, "Oxunma göstəricisi düzgün deyil.");
  await transaction(async (client) => {
    const row = await conversation(actor, id, client, { lock: true });
    if (actor.kind === "operator" && row.assigned_to !== actor.id) return;
    const max = Number(
      (
        await client.query(
          "SELECT coalesce(max(seq),0) AS seq FROM chat_messages WHERE conversation_id=$1",
          [id],
        )
      ).rows[0].seq,
    );
    const side = actor.kind === "operator" ? "operator" : "customer";
    const received = side + "_delivered_seq";
    const read = side + "_read_seq";
    const capped = Math.min(value, max);
    if (capped <= Number(row[deliveredOnly ? received : read])) return;
    await client.query(
      `UPDATE chat_conversations SET ${received}=greatest(${received},$2)
        ${deliveredOnly ? "" : `,${read}=$2`}
        ${side === "customer" ? ",customer_seen_at=now()" : ""} WHERE id=$1`,
      [id, capped],
    );
    await publish(client, id, deliveredOnly ? "delivered" : "read");
  });
}
export async function messages(actor, id, { before, after } = {}) {
  const row = await conversation(actor, id);
  const beforeSeq = Number(before) || Number.MAX_SAFE_INTEGER,
    afterSeq = Number(after) || 0;
  const result = (
    await pool.query(
      `SELECT m.*,a.name AS operator_name,a.avatar AS operator_avatar,coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'mime',f.mime,'bytes',f.bytes)) FROM chat_files f WHERE f.message_seq=m.seq),'[]') AS files FROM chat_messages m LEFT JOIN administrators a ON a.id=m.operator_id WHERE m.conversation_id=$1 AND m.seq<$2 AND m.seq>$3 ORDER BY m.seq DESC LIMIT 80`,
      [id, beforeSeq, afterSeq],
    )
  ).rows.reverse();
  if (result.some((m) => m.sender === "ai" && /\/(?:category|product)\//i.test(m.body))) {
    try {
      attachProducts(result, (await publicData()).products);
    } catch {
      // Keep the original text accessible if the catalogue is temporarily offline.
    }
  }
  const operator = row.assigned_to
    ? (
        await pool.query(
          "SELECT id,name,avatar FROM administrators WHERE id=$1",
          [row.assigned_to],
        )
      ).rows[0]
    : null;
  return {
    conversation: row,
    operator,
    messages: result,
    hasMore: result.length === 80,
    aiPending:
      row.status === "ai" &&
      (
        await pool.query(
          "SELECT 1 FROM chat_ai_jobs WHERE conversation_id=$1 AND generation=$2 AND status<>'done' AND attempts<3 LIMIT 1",
          [id, row.ai_generation],
        )
      ).rowCount > 0,
  };
}
