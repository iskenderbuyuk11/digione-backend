import { Router } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { pool, transaction, fail, audit } from "./db.js";
import { customerOnly, random, hash } from "./security.js";
import { mailReady, sendMail } from "./mail.js";
import { config } from "./config.js";
import { queueReward } from "./reward-program.js";

export const emailVerification = Router();
const limit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Çox sayda sorğu. Bir qədər gözləyib yenidən cəhd edin." },
});

// Caller must hold the customer row lock (or have just inserted the customer).
// Preserve legacy referral timestamps for audit; current email is authoritative.
export async function markEmailVerified(client, id) {
  await client.query("UPDATE customers SET email_verified_at=coalesce(email_verified_at,now()) WHERE id=$1", [id]);
  await client.query("DELETE FROM customer_email_verifications WHERE customer_id=$1", [id]);
  const referral = await client.query(
    "UPDATE reward_referrals SET verified_at=coalesce(verified_at,now()) WHERE invitee_id=$1 AND blocked_reason IS NULL RETURNING invitee_id",
    [id],
  );
  if (referral.rowCount) await queueReward(client, id);
}

// Durable per-account quota (including failed SMTP attempts), in addition to
// the request IP limiter. All issuance/consumption/email edits lock the owner.
export async function issueEmailVerification(id) {
  const token = random();
  return transaction(async (client) => {
    const customer = (await client.query(
      "SELECT id,email,email_verified_at FROM customers WHERE id=$1 AND active FOR UPDATE", [id],
    )).rows[0];
    if (!customer) fail(403, "Hesab aktiv deyil.");
    if (customer.email_verified_at) return { verified: true };
    const recent = (await client.query(`
      SELECT count(*)::int AS attempts,
        coalesce(max(requested_at)>clock_timestamp()-interval '60 seconds',false) AS cooldown
      FROM customer_email_verification_requests
      WHERE customer_id=$1 AND requested_at>clock_timestamp()-interval '1 hour'
    `, [id])).rows[0];
    if (recent.cooldown) fail(429, "Yeni məktub üçün ən azı 60 saniyə gözləyin.");
    if (recent.attempts >= 5) fail(429, "Saatlıq məktub göndərmə limiti dolub. Daha sonra yenidən cəhd edin.");
    await client.query("INSERT INTO customer_email_verification_requests(customer_id) VALUES($1)", [id]);
    await client.query(`
      INSERT INTO customer_email_verifications(customer_id,email,token_hash)
      VALUES($1,$2,$3) ON CONFLICT(customer_id) DO UPDATE SET
      email=excluded.email,token_hash=excluded.token_hash,expires_at=excluded.expires_at
    `, [id, customer.email, hash(token)]);
    return { token, email: customer.email };
  });
}

export async function confirmEmail(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    fail(422, "E-mail təsdiqləmə linki etibarlı deyil.");
  await transaction(async (client) => {
    const key = hash(token);
    const owner = (await client.query(`
      SELECT c.id,c.email FROM customers c JOIN customer_email_verifications v ON v.customer_id=c.id
      WHERE v.token_hash=$1 AND v.email=c.email AND v.expires_at>now() AND c.active FOR UPDATE OF c
    `, [key])).rows[0];
    if (!owner) fail(404, "Linkin müddəti bitib, dəyişdirilib və ya artıq istifadə edilib. Profilinizdən yeni məktub istəyin.");
    const used = await client.query(`
      DELETE FROM customer_email_verifications WHERE customer_id=$1 AND token_hash=$2
        AND email=$3 AND expires_at>clock_timestamp() RETURNING customer_id
    `, [owner.id, key, owner.email]);
    if (!used.rowCount) fail(404, "Bu link artıq etibarlı deyil. Profilinizdən yeni məktub istəyin.");
    await markEmailVerified(client, owner.id);
    await audit(client, owner, "email_verified", "authentication", owner.id);
  });
}

emailVerification.post("/email-verification/send", customerOnly, limit, async (req, res) => {
  if (!mailReady()) fail(503, "E-mail xidməti hazırda aktiv deyil. Dəstək ilə əlaqə saxlayın.");
  const issued = await issueEmailVerification(req.customer.id);
  if (issued.verified) return res.json({ ok: true, verified: true, message: "E-mail artıq təsdiqlənib." });
  const link = new URL("/rewards", config.origin);
  link.hash = "verify-email=" + issued.token;
  const result = await sendMail(
    issued.email,
    "Digione — e-mail ünvanınızı təsdiqləyin",
    "E-mail ünvanınızı təsdiqləmək üçün bu linki açın: " + link.href +
    "\nLink birdəfəlikdir və 24 saat etibarlıdır. Sorğunu siz göndərməmisinizsə, məktubu nəzərə almayın.",
    { privateBody: "E-mail təsdiqləmə məktubu; təhlükəsiz link saxlanılmır." },
  );
  if (!result.sent) {
    // Do not remove a replacement token issued in a concurrent request.
    await pool.query("DELETE FROM customer_email_verifications WHERE customer_id=$1 AND token_hash=$2", [req.customer.id, hash(issued.token)]);
    fail(502, "Təsdiqləmə məktubu göndərilmədi. Bir qədər sonra yenidən cəhd edin.");
  }
  res.json({ ok: true, cooldownSeconds: 60, message: "Təsdiqləmə məktubu göndərildi. Spam qovluğunu da yoxlayın." });
});
emailVerification.post("/email-verification/confirm", limit, async (req, res) => {
  await confirmEmail(req.body?.token);
  res.json({ ok: true });
});
