import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, transaction, fail, audit } from "./db.js";
import { random, hash, passwordHash, passwordValid } from "./security.js";
import { mailReady, sendMail } from "./mail.js";
import { config } from "./config.js";
export const passwordReset = Router();
const limit = rateLimit({
  windowMs: 900000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Çox sayda sorğu. 15 dəqiqə sonra yenidən cəhd edin." },
});
const generic = {
  ok: true,
  message:
    "Bu ünvanla aktiv hesab varsa, şifrə bərpa linki göndəriləcək. Spam qovluğunu da yoxlayın.",
};
export function resetEmail(link) {
  return `<!doctype html><html lang="az"><body style="margin:0;background:#f3f3f0;font-family:Arial,sans-serif;color:#191919"><table role="presentation" style="width:100%;padding:40px 16px"><tr><td align="center"><table role="presentation" style="max-width:560px;width:100%;background:#fff;border:1px solid #e8e8e3;border-radius:20px;padding:36px"><tr><td><p style="font-size:24px;font-weight:800">digione<span style="color:#ba8900">.az</span></p><h1 style="font-size:26px">Hesabınıza yenidən qayıdın.</h1><p style="font-size:16px;line-height:1.8;color:#555">Şifrənizi yeniləmək üçün aşağıdakı düyməyə klikləyin. Link yalnız bir dəfə istifadə edilə bilər və 15 dəqiqə etibarlıdır.</p><a href="${link}" style="display:inline-block;background:#f6cf32;color:#181818;text-decoration:none;padding:16px 24px;border-radius:12px;font-weight:bold">Şifrəni yenilə</a><p style="font-size:14px;line-height:1.8;color:#777;margin-top:30px">Sorğunu siz göndərməmisinizsə, bu məktubu nəzərə almayın. Şifrəniz dəyişməyəcək. Digione heç vaxt şifrənizi və ya təsdiq kodunuzu e-poçtla tələb etmir.</p></td></tr></table></td></tr></table></body></html>`;
}
passwordReset.post("/forgot-password", limit, async (req, res) => {
  const parsed = z
    .email()
    .max(254)
    .safeParse(
      String(req.body.email || "")
        .trim()
        .toLowerCase(),
    );
  if (!parsed.success) fail(422, "Düzgün e-poçt ünvanı daxil edin.");
  if (!mailReady())
    fail(
      503,
      "Şifrə bərpası üçün e-poçt xidməti hələ qoşulmayıb. Dəstək ilə əlaqə saxlayın.",
    );
  const token = random();
  const customer = await transaction(async (client) => {
    const row = (
      await client.query(
        "SELECT id,email FROM customers WHERE email=$1 AND active FOR UPDATE",
        [parsed.data],
      )
    ).rows[0];
    if (!row) return null;
    const recent = Number(
      (
        await client.query(
          "SELECT count(*) FROM customer_password_resets WHERE customer_id=$1 AND created_at>now()-interval '15 minutes'",
          [row.id],
        )
      ).rows[0].count,
    );
    if (recent >= 3) return null;
    await client.query(
      "INSERT INTO customer_password_resets(token_hash,customer_id) VALUES($1,$2)",
      [hash(token), row.id],
    );
    return row;
  });
  if (customer) {
    const link = new URL("/reset-password", config.origin);
    link.hash = "token=" + token;
    const result = await sendMail(
      customer.email,
      "Digione — şifrənizi yeniləyin",
      `Şifrənizi yeniləyin: ${link.href}\nLink 15 dəqiqə etibarlıdır.`,
      { html: resetEmail(link.href), privateBody: true },
    );
    if (!result.sent)
      await pool.query(
        "DELETE FROM customer_password_resets WHERE token_hash=$1",
        [hash(token)],
      );
  }
  res.json(generic);
});
passwordReset.post("/reset-password", limit, async (req, res) => {
  const { token, password, confirmPassword } = req.body || {};
  if (
    !/^[a-f0-9]{64}$/.test(token || "") ||
    !passwordValid(password) ||
    password !== confirmPassword
  )
    fail(
      422,
      "Linki yoxlayın; uyğun gələn ən azı 14 simvolluq yeni şifrə daxil edin.",
    );
  const encrypted = await passwordHash(password);
  await transaction(async (client) => {
    const owner = (
      await client.query(
        "SELECT c.id FROM customers c JOIN customer_password_resets r ON r.customer_id=c.id WHERE r.token_hash=$1 AND r.expires_at>now() AND c.active FOR UPDATE OF c",
        [hash(token)],
      )
    ).rows[0];
    if (!owner)
      fail(
        400,
        "Linkin müddəti bitib və ya artıq istifadə edilib. Yeni link istəyin.",
      );
    const used = await client.query(
      "DELETE FROM customer_password_resets WHERE token_hash=$1 AND expires_at>now() RETURNING customer_id",
      [hash(token)],
    );
    if (!used.rowCount) fail(400, "Link artıq istifadə edilib.");
    await client.query("UPDATE customers SET password_hash=$2 WHERE id=$1", [
      owner.id,
      encrypted,
    ]);
    await client.query(
      "DELETE FROM customer_password_resets WHERE customer_id=$1",
      [owner.id],
    );
    await client.query("DELETE FROM sessions WHERE customer_id=$1", [owner.id]);
    await audit(
      client,
      { id: owner.id },
      "password_reset",
      "authentication",
      owner.id,
    );
  });
  res.json({ ok: true });
});
