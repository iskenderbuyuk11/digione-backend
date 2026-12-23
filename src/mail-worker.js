import { Resolver } from "node:dns/promises";
import { z } from "zod";
import { pool, transaction, fail } from "./db.js";
import { config } from "./config.js";
import { equal, hmac } from "./security.js";
import { smtpTransport } from "./mail.js";
import { renderMail } from "./mail-render.js";
import { receiptData, sellerDetails } from "./mail-receipt.js";
import { walletAmount } from "./wallet.js";

export async function mailSettings(db = pool) {
  const { singleton, ...s } = (await db.query("SELECT * FROM mail_settings"))
    .rows[0];
  s.sender_email ||=
    process.env.SMTP_FROM?.match(/<([^<>]+)>/)?.[1] ||
    process.env.SMTP_FROM ||
    "";
  return s;
}
export const ready = (s) =>
  !!process.env.SMTP_HOST && z.email().safeParse(s.sender_email).success;
export async function checkProvider(s) {
  const domain = s.sender_email.split("@")[1];
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  async function txt(prefix, test) {
    if (!domain) return "unknown";
    try {
      const values = (await resolver.resolveTxt(prefix + domain))
        .map((r) => r.join(""))
        .filter((v) => test.test(v));
      return values.length === 1
        ? "present"
        : values.length
          ? "multiple"
          : "missing";
    } catch (e) {
      return ["ENOTFOUND", "ENODATA"].includes(e.code) ? "missing" : "unknown";
    }
  }
  const selector =
    process.env.SMTP_DKIM_SELECTOR ||
    (domain === "digione.az" ? "spacemail" : null);
  const [spf, dmarc, dkim, smtp] = await Promise.all([
    txt("", /^v=spf1\b/i),
    txt("_dmarc.", /^v=DMARC1\s*;\s*p=(none|quarantine|reject)\b/i),
    selector
      ? txt(selector + "._domainkey.", /(?:^|;)\s*p=\s*[a-z0-9+/]+/i)
      : "selector",
    ready(s)
      ? smtpTransport()
          .verify()
          .then(
            () => "connected",
            () => "failed",
          )
      : "missing",
  ]);
  return { domain, spf, dmarc, dkim, selector, smtp };
}

function signature(job) {
  return hmac("unsubscribe:" + job.id + ":" + job.recipient);
}
export function unsubscribeUrl(job) {
  return new URL(
    "/api/mail/unsubscribe/" + job.id + "/" + signature(job),
    config.apiOrigin,
  ).href;
}
export async function unsubscribe(req, res) {
  const job = (
    await pool.query(
      "SELECT id,recipient,customer_id FROM email_outbox WHERE id=$1 AND kind='campaign'",
      [req.params.id],
    )
  ).rows[0];
  if (!job || !equal(signature(job), req.params.token))
    fail(404, "Keçid etibarsızdır.");
  res.set({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
  });
  const confirm = req.method === "POST";
  if (confirm)
    await transaction(async (db) => {
      await db.query(
        "UPDATE subscriptions SET status='unsubscribed',token_hash=NULL WHERE email=lower($1)",
        [job.recipient],
      );
      await db.query(
        `INSERT INTO legal_marketing_preferences(customer_id,allowed)
      SELECT id,false FROM customers WHERE lower(email)=lower($1) AND id=$2`,
        [job.recipient, job.customer_id],
      );
    });
  res
    .type("html")
    .send(
      `<!doctype html><html lang="az"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DIGIONE</title><main style="margin:10% auto;max-width:480px;font:16px Arial;padding:20px"><h1>DIGIONE</h1>${confirm ? "Kampaniya məktublarından imtina etdiniz." : '<form method="post"><button style="padding:16px;background:#ffda00;border:0;border-radius:12px">Kampaniya abunəliyindən çıx</button></form>'}<p>Əməliyyat bildirişləri davam edəcək.</p></main></html>`,
    );
}
export async function getAssets(content, owner, db = pool) {
  const ids = [content.image, content.file].filter(Boolean);
  if (!ids.length) return [];
  const { rows } = await db.query(
    "SELECT id,filename,mime,bytes FROM mail_assets WHERE id=ANY($1::uuid[]) AND ($2::uuid IS NULL OR owner_id=$2)",
    [ids, owner],
  );
  if (
    rows.length !== ids.length ||
    rows.some((a) => a.id === content.image && !a.mime.startsWith("image/"))
  )
    fail(422, "Əlavəni yenidən seçin.");
  return rows;
}
export async function sample(content, kind, assets, preview = true) {
  const order = [
    "accepted",
    "paid",
    "preparing",
    "completed",
    "cancelled",
    "refunded",
  ].includes(kind)
    ? {
        status:
          { paid: "payment_confirmed", accepted: "pending" }[kind] || kind,
        items: [
          {
            name: "PUBG Mobile",
            variantName: "660 UC",
            quantity: 1,
            unitCents: 1799,
            image: "/assets/brands/pubg-mobile.png",
          },
        ],
        method: "DIGIONE balansı",
        label: "TST-1048",
        url: config.origin,
        date: "23 dek 2026, 12:00 (Bakı)",
        subtotal_cents: 1799,
        discount_cents: 100,
        bonus_spent: 50,
        total_cents: 1649,
        personal: 33,
        cashback: 33,
        test: true,
        seller: await sellerDetails(),
      }
    : null;
  return renderMail({
    kind,
    content,
    assets,
    preview,
    test: true,
    name: "Aysel",
    customerId: "TEST-001",
    payload: { amount: 1649, balance: 5010, reward: "33 xal" },
    order,
  });
}

// Serialize quota accounting only. Never hold a database connection during SMTP.
async function claim() {
  return transaction(async (db) => {
    const s = await mailSettings(db);
    const job = (
      await db.query(`SELECT * FROM email_outbox WHERE kind<>'legacy' AND status='queued'
      AND due_at<=now() AND (lease IS NULL OR claimed_at<now()-interval '5 minutes')
      ORDER BY (kind='campaign'),due_at,sequence_no FOR UPDATE SKIP LOCKED LIMIT 1`)
    ).rows[0];
    if (!job) return;
    await db.query("SELECT pg_advisory_xact_lock(891096)");
    await db.query(
      "DELETE FROM mail_attempts WHERE started_at<now()-interval '24 hours'",
    );
    const counts = (
      await db.query(
        "SELECT count(*) AS day,count(*) FILTER(WHERE started_at>now()-interval '1 minute') AS minute FROM mail_attempts",
      )
    ).rows[0];
    if (+counts.day >= s.per_day || +counts.minute >= s.per_minute) return;
    await db.query("INSERT INTO mail_attempts DEFAULT VALUES");
    const { lease, attempts } = (
      await db.query(
        "UPDATE email_outbox SET claimed_at=now(),lease=gen_random_uuid(),attempts=attempts+1 WHERE id=$1 RETURNING lease,attempts",
        [job.id],
      )
    ).rows[0];
    return { job: { ...job, lease, attempts }, s };
  });
}
async function dispatch(job, s) {
  const campaign = job.kind === "campaign";
  const auto = !job.campaign_id;
  if (
    auto &&
    (!s.automatic ||
      !(
        await pool.query(
          "SELECT 1 FROM mail_templates WHERE id=$1 AND enabled",
          [job.kind],
        )
      ).rowCount)
  )
    return "Bildiriş deaktiv edilib";
  if (!z.email().safeParse(job.recipient).success) return "Ünvan yanlışdır";
  const customer =
    job.customer_id &&
    (
      await pool.query(
        "SELECT public_id FROM customers WHERE id=$1 AND lower(email)=lower($2)",
        [job.customer_id, job.recipient],
      )
    ).rows[0];
  if (job.customer_id && !customer) return "Hesabın ünvanı dəyişib";
  if (
    campaign &&
    (!s.campaigns ||
      !(
        await pool.query("SELECT mail_consent($1,$2) ok", [
          job.customer_id,
          job.recipient,
        ])
      ).rows[0].ok)
  )
    return "Kampaniya deaktivdir və ya razılıq yoxdur";
  if (!ready(s)) throw Object.assign(new Error(), { code: "CONFIG" });
  const payload = job.payload || {};
  const content = auto
    ? payload.content
    : (
        await pool.query("SELECT content FROM mail_campaigns WHERE id=$1", [
          job.campaign_id,
        ])
      ).rows[0].content;
  const assets = await getAssets(content, null);
  const unsub = campaign ? unsubscribeUrl(job) : null;
  let message;
  if (job.kind === "test")
    message = await sample(content, payload.example, assets, false);
  else {
    const order = job.order_id
      ? await receiptData(job.order_id, job.customer_id, payload.source)
      : null;
    if (order && payload.status) order.status = payload.status;
    if (
      job.customer_id &&
      payload.balance == null &&
      JSON.stringify(content).includes("{{balance}}")
    )
      payload.balance = await walletAmount(job.customer_id);
    message = await renderMail({
      kind: job.kind,
      content,
      name: job.customer_name,
      customerId: customer?.public_id,
      order,
      payload,
      test: job.is_test || order?.test,
      unsubscribe: unsub,
      assets,
    });
  }
  await smtpTransport().sendMail({
    ...message,
    messageId: "<" + job.id + "@" + s.sender_email.split("@")[1] + ">",
    from: { name: s.sender_name, address: s.sender_email },
    replyTo: s.reply_to || undefined,
    to: job.recipient,
    ...(unsub
      ? {
          headers: {
            "List-Unsubscribe": "<" + unsub + ">",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        }
      : {}),
  });
  await pool.query(
    `UPDATE email_outbox SET status='sent',sent_at=now(),subject=$3,lease=NULL,last_error=NULL,is_test=is_test OR $3 LIKE '[TEST]%' WHERE id=$1 AND lease=$2`,
    [job.id, job.lease, message.subject],
  );
}
export async function processMail() {
  const item = await claim();
  if (!item) return false;
  const { job, s } = item;
  let reason,
    permanent = false;
  try {
    reason = await dispatch(job, s);
    if (!reason) return true;
    permanent = true;
  } catch (error) {
    const code = String(error.code || "");
    reason =
      {
        CONFIG: "SMTP sazlanmayıb",
        EAUTH: "SMTP giriş xətası",
        ETIMEDOUT: "SMTP vaxtı bitdi",
        ECONNECTION: "SMTP bağlantısı alınmadı",
        EENVELOPE: "SMTP ünvanı qəbul etmədi",
      }[code] || "Göndəriş xətası";
    if (Number.isInteger(error.responseCode))
      reason += " · SMTP " + error.responseCode;
  }
  await pool.query(
    `UPDATE email_outbox SET status=$3,last_error=$4,lease=NULL,
    due_at=now()+$5*interval '1 minute' WHERE id=$1 AND lease=$2`,
    [
      job.id,
      job.lease,
      permanent || job.attempts >= 5 ? "failed" : "queued",
      reason,
      Math.min(60, 2 ** (job.attempts - 1)),
    ],
  );
  return true;
}
let running = false;
export async function runMailQueue() {
  if (running) return;
  running = true;
  try {
    for (let i = 0; i < 25; i++) if (!(await processMail())) break;
  } finally {
    running = false;
  }
}
