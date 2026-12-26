import {attachDevice,confirmDevice,knownDevice,after} from "./admin-center.js";
import { confirmRegistrationNewsletter } from "./newsletter.js";
import { recordLegal, pendingLegal } from "./legal-core.js";
import { attributeReferral } from "./reward-program.js";
import { emailVerification } from "./email-verification.js";
import { passwordReset } from "./password-reset.js";
import { Router } from "express";
import crypto from "node:crypto";
import { rateLimit } from "express-rate-limit";
import QRCode from "qrcode";
import { z } from "zod";
import { config } from "./config.js";
import { pool, transaction, audit, fail } from "./db.js";
import {
  adminMfaState,
  adminSessionCookie,
  adminTokenHash,
  adminMfaGuard,
  random,
  hmac,
  equal,
  passwordHash,
  passwordValid,
  verifyPassword,
  csrfToken,
  createSession,
  logout,
  encrypt,
  decrypt,
  base32,
  validTotp,
  confirmMfa,
  getConfig,
  requireOwnPassword,
} from "./security.js";
import { can, modules } from "./modules.js";
import { googleAuth, completeGoogleLink } from "./google-auth.js";
import { adminLoginState, clearAdminFailures, recordAdminSecurityEvent, registerAdminFailure } from "./admin-security.js";
export const auth = Router();
auth.use("/google", googleAuth);
auth.use("/customer", passwordReset);
auth.use("/customer", emailVerification);
const limit = rateLimit({
  windowMs: 900000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Çox sayda cəhd edildi. 15 dəqiqə sonra yenidən yoxlayın.",
  },
});
const dummy = passwordHash(random());
const credentials = z.object({
  email: z
    .email()
    .max(254)
    .transform((v) => v.trim().toLowerCase()),
  password: z.string().max(128),
});
const adminOnly = (req, res, next) =>
  req.admin
    ? next()
    : res.status(401).json({ error: "Administrator hesabına daxil olun." });
auth.get("/csrf", (req, res) => res.json({ csrf: csrfToken(req, res) }));
auth.use("/admin", (req, res, next) => {
  const state = adminMfaState(req.admin);
  const allowed = [
    "/session",
    "/login",
    "/mfa-login",
    "/logout",
    ...(state === "enroll" ? ["/mfa/setup", "/mfa/enable"] : []),
  ];
  if (!state || allowed.includes(req.path)) return next();
  return adminMfaGuard(req, res, next);
});
auth.get("/admin/session", async (req, res) =>
  res.json({
    admin: req.admin || null,
    serverTime: Date.now(),
    mfaEnrollmentRequired: adminMfaState(req.admin) === "enroll",
    mfaLoginRequired: adminMfaState(req.admin) === "login",
    modules:
      req.admin && !adminMfaState(req.admin)
        ? modules.filter((m) => can(req.admin, m.id))
        : [],
    csrf: csrfToken(req, res),
    needsSetup:
      Number(
        (await pool.query("SELECT count(*) FROM administrators")).rows[0].count,
      ) === 0,
  }),
);
auth.post("/admin/setup", limit, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (
    !parsed.success ||
    !passwordValid(req.body.password) ||
    String(req.body.name || "").trim().length < 3
  )
    fail(422, "Ad, düzgün e-poçt və ən azı 14 simvolluq şifrə daxil edin.");
  if (!equal(req.body.setupToken, config.setupToken))
    fail(403, "Birdəfəlik quraşdırma açarı yanlışdır.");
  const encrypted = await passwordHash(parsed.data.password);
  await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(891073)");
    if (
      Number(
        (await client.query("SELECT count(*) FROM administrators")).rows[0]
          .count,
      ) !== 0
    )
      fail(409, "İlkin quraşdırma artıq tamamlanıb.");
    const r = await client.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) VALUES($1,$2,$3,'super_admin') RETURNING id,name",
      [req.body.name.trim().slice(0, 120), parsed.data.email, encrypted],
    );
    await createSession(client, res, "admin", r.rows[0].id);
    await audit(client, r.rows[0], "setup", "administrators", r.rows[0].id);
  });
  res
    .status(201)
    .json({
      ok: true,
      mfaEnrollmentRequired: config.production,
      csrf: csrfToken(req, res),
    });
});
auth.post("/admin/login", limit, async (req, res) => {
  const guard = await adminLoginState(req);
  if (guard.locked_until && new Date(guard.locked_until) > new Date()) {
    const blocked = await recordAdminSecurityEvent(req, "login_blocked", "blocked", { failures: Number(guard.failures || 0) });
    const recent = await pool.query("SELECT count(*) FROM admin_security_events WHERE ip_key=$1 AND event_type='login_blocked' AND created_at>now()-interval '15 minutes'", [blocked.ipKey]);
    if (Number(recent.rows[0].count) >= 3) await recordAdminSecurityEvent(req, "suspicious_activity", "warning", { failures: Number(guard.failures || 0) });
    return res.status(429).json({ error: "Çoxsaylı uğursuz cəhdə görə giriş 15 dəqiqəlik bloklanıb." });
  }
  const parsed = credentials.safeParse({
    ...req.body,
    email: String(req.body.email || "").trim(),
  });
  if (!parsed.success) {
    await registerAdminFailure(req);
    return res.status(422).json({
      error: "Giriş məlumatlarını yoxlayın.",
      fields: { email: "Düzgün e-poçt və şifrə daxil edin." },
    });
  }
  const admin = (
    await pool.query("SELECT * FROM administrators WHERE email=$1", [
      parsed.data.email,
    ])
  ).rows[0];
  const valid = await verifyPassword(
    parsed.data.password,
    admin?.password_hash || (await dummy),
  );
  if (!admin?.active || admin.support_only || !valid) {
    await registerAdminFailure(req);
    fail(401, "E-poçt və ya şifrə yanlışdır.");
  }
  if (admin.mfa_secret) {
    const challenge = random();
    await pool.query(
      "INSERT INTO auth_challenges(token_hash,admin_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')",
      [adminTokenHash(req, challenge), admin.id],
    );
    return res.json({ mfaRequired: true, challenge, newDevice: !(await knownDevice(req,admin.id)) });
  }
  await transaction(async (client) => {
    await attachDevice(req,res,client,admin,true);
    await createSession(client, res, "admin", admin.id);
    await audit(client, admin, "login", "authentication", admin.id);
  });
  await clearAdminFailures(req);
  await recordAdminSecurityEvent(req, "login_success", "success", { adminId: admin.id, notify: true });
  res.json({
    ok: true,
    mfaEnrollmentRequired: config.production,
    csrf: csrfToken(req, res),
  });
});
auth.post("/admin/mfa-login", limit, async (req, res) => {
  const existingGuard = await adminLoginState(req);
  if (existingGuard.locked_until && new Date(existingGuard.locked_until) > new Date()) {
    const blocked = await recordAdminSecurityEvent(req, "login_blocked", "blocked", { failures: Number(existingGuard.failures || 0) });
    const recent = await pool.query("SELECT count(*) FROM admin_security_events WHERE ip_key=$1 AND event_type='login_blocked' AND created_at>now()-interval '15 minutes'", [blocked.ipKey]);
    if (Number(recent.rows[0].count) >= 3) await recordAdminSecurityEvent(req, "suspicious_activity", "warning", { failures: Number(existingGuard.failures || 0) });
    return res.status(429).json({ error: "Çoxsaylı uğursuz cəhdə görə giriş 15 dəqiqəlik bloklanıb." });
  }
  let accepted = false;
  let authenticatedAdminId = null;
  await transaction(async (client) => {
    const challenge = (
      await client.query(
        "SELECT * FROM auth_challenges WHERE token_hash=$1 AND expires_at>now() FOR UPDATE",
        [adminTokenHash(req, req.body.challenge)],
      )
    ).rows[0];
    if (!challenge || challenge.attempts >= 5) return;
    await client.query(
      "UPDATE auth_challenges SET attempts=attempts+1 WHERE token_hash=$1",
      [challenge.token_hash],
    );
    const admin = (
      await client.query(
        "SELECT * FROM administrators WHERE id=$1 AND active FOR UPDATE",
        [challenge.admin_id],
      )
    ).rows[0];
    if (
      admin?.support_only ||
      !admin?.mfa_secret ||
      !(await confirmDevice(req,client,admin)) ||
      !(await confirmMfa(client, admin, req.body.code))
    )
      return;
    if (!(await attachDevice(req,res,client,admin))) return;
    await client.query("DELETE FROM auth_challenges WHERE admin_id=$1", [
      admin.id,
    ]);
    await createSession(client, res, "admin", admin.id, { mfaVerified: true });
    await audit(client, admin, "login_mfa", "authentication", admin.id);
    authenticatedAdminId = admin.id;
    accepted = true;
  });
  if (!accepted) {
    const guard = await registerAdminFailure(req, "mfa_failed");
    if (guard.failures >= 5) await recordAdminSecurityEvent(req, "login_blocked", "blocked", { failures: guard.failures });
    fail(401, "Şifrəni və təsdiq kodunu yoxlayın. Yeni kodla təkrar cəhd edin.");
  }
  await clearAdminFailures(req);
  await recordAdminSecurityEvent(req, "mfa_success", "success", { adminId: authenticatedAdminId, notify: true });
  res.json({ ok: true, csrf: csrfToken(req, res) });
});
auth.post("/admin/logout", async (req, res) => {
  await logout(req, res, "admin");
  res.json({ ok: true });
});
auth.post("/admin/mfa/setup", adminOnly, async (req, res) => {
  await requireOwnPassword(req, req.body.password);
  const secret = base32(crypto.randomBytes(20));
  await pool.query("UPDATE administrators SET mfa_pending=$2 WHERE id=$1", [
    req.admin.id,
    encrypt(secret),
  ]);
  const uri = `otpauth://totp/Digione.az:${encodeURIComponent(req.admin.email)}?secret=${secret}&issuer=Digione.az&algorithm=SHA1&digits=6&period=30`;
  res.json({ secret, qr: await QRCode.toDataURL(uri), uri });
});
auth.post("/admin/mfa/enable", adminOnly, limit, async (req, res) => {
  const codes = Array.from({ length: 8 }, () =>
    crypto.randomBytes(10).toString("hex"),
  );
  await transaction(async (client) => {
    const admin = (
      await client.query(
        "SELECT * FROM administrators WHERE id=$1 FOR UPDATE",
        [req.admin.id],
      )
    ).rows[0];
    if (!admin.mfa_pending)
      fail(409, "Əvvəlcə iki mərhələli təsdiqi başladın.");
    const step = validTotp(decrypt(admin.mfa_pending), req.body.code);
    if (!step) fail(422, "Kod yanlışdır.");
    await client.query(
      "UPDATE administrators SET mfa_secret=mfa_pending,mfa_pending=NULL,mfa_last_step=$2,recovery_hashes=$3 WHERE id=$1",
      [admin.id, step, JSON.stringify(codes.map(hmac))],
    );
    await audit(client, admin, "mfa_enabled", "authentication", admin.id);
    await client.query(
      "DELETE FROM sessions WHERE admin_id=$1 AND token_hash<>$2",
      [admin.id, adminTokenHash(req, req.cookies[adminSessionCookie(req)])],
    );
    await client.query(
      "UPDATE sessions SET mfa_verified=true WHERE admin_id=$1 AND token_hash=$2",
      [admin.id, adminTokenHash(req, req.cookies[adminSessionCookie(req)])],
    );
  });
  res.json({ ok: true, recoveryCodes: codes });
});
auth.post("/admin/mfa/disable", adminOnly, limit, async (req, res) => {
  if (config.production)
    fail(409, "Production admin hesablarında iki mərhələli təsdiq məcburidir.");
  await requireOwnPassword(req, req.body.password);
  await transaction(async (client) => {
    const admin = (
      await client.query(
        "SELECT * FROM administrators WHERE id=$1 FOR UPDATE",
        [req.admin.id],
      )
    ).rows[0];
    if (!admin.mfa_secret || !(await confirmMfa(client, admin, req.body.code)))
      fail(403, "Təsdiq kodu yanlışdır.");
    await client.query(
      "UPDATE administrators SET mfa_secret=NULL,mfa_pending=NULL,recovery_hashes='[]',mfa_last_step=0 WHERE id=$1",
      [admin.id],
    );
    await client.query(
      "DELETE FROM sessions WHERE admin_id=$1 AND token_hash<>$2",
      [admin.id, adminTokenHash(req, req.cookies[adminSessionCookie(req)])],
    );
    await audit(client, admin, "mfa_disabled", "authentication", admin.id);
  });
  res.json({ ok: true });
});
auth.post("/admin/password", adminOnly, limit, async (req, res) => {
  await requireOwnPassword(req, req.body.currentPassword);
  if (!passwordValid(req.body.password))
    fail(422, "Yeni şifrə 14–128 simvol olmalıdır.");
  const value = await passwordHash(req.body.password);
  after(req,res,"Admin şifrəsi dəyişdirildi");
  await transaction(async (client) => {
    await client.query(
      "UPDATE administrators SET password_hash=$2,updated_at=now() WHERE id=$1",
      [req.admin.id, value],
    );
    await client.query(
      "DELETE FROM sessions WHERE admin_id=$1 AND token_hash<>$2",
      [req.admin.id, adminTokenHash(req, req.cookies[adminSessionCookie(req)])],
    );
    await client.query("UPDATE admin_devices SET trusted_until=NULL WHERE admin_id=$1",[req.admin.id]);
    await client.query("DELETE FROM auth_challenges WHERE admin_id=$1",[req.admin.id]);
    await audit(
      client,
      req.admin,
      "password_changed",
      "authentication",
      req.admin.id,
    );
  });
  res.json({ ok: true });
});
auth.post("/admin/profile", adminOnly, async (req, res) => {
  const name = String(req.body.name || "").trim();
  const avatar = String(req.body.avatar || "");
  if (
    name.length < 3 ||
    name.length > 120 ||
    (avatar && !/^\/(?:uploads|assets)\/[a-zA-Z0-9_./-]+$/.test(avatar))
  )
    fail(422, "Ad və ya profil şəkli yolu etibarlı deyil.");
  await transaction(async (client) => {
    await client.query(
      "UPDATE administrators SET name=$2,avatar=$3,updated_at=now() WHERE id=$1",
      [req.admin.id, name, avatar || null],
    );
    await audit(
      client,
      req.admin,
      "profile_updated",
      "administrators",
      req.admin.id,
    );
  });
  res.json({ ok: true });
});
auth.get("/customer/session", async (req, res) =>
  res.json({
    customer: req.customer
      ? {
          ...req.customer,
          legalOnly:
            (await pendingLegal({ type: "customer", id: req.customer.id }))
              .length > 0,
        }
      : null,
    csrf: csrfToken(req, res),
  }),
);
auth.post("/customer/register", limit, async (req, res) => {
  const settings = await getConfig("settings");
  if (!settings.registrationActive) fail(403, "Qeydiyyat hazırda bağlıdır.");
  const parsed = credentials.safeParse({
    ...req.body,
    email: String(req.body.email || "").trim(),
  });
  const fields = {};
  const splitName =
    Object.hasOwn(req.body, "firstName") || Object.hasOwn(req.body, "lastName");
  const firstName = String(req.body.firstName || "").trim(),
    lastName = String(req.body.lastName || "").trim();
  const fullName = splitName
    ? `${firstName} ${lastName}`
    : String(req.body.name || "").trim();
  if (splitName) {
    const validName = (v) =>
      v.length >= 2 &&
      v.length <= 60 &&
      /^[\p{L}\p{M}][\p{L}\p{M}' -]*$/u.test(v);
    if (!validName(firstName))
      fields.firstName = "Adınızı düzgün daxil edin (ən azı 2 hərf).";
    if (!validName(lastName))
      fields.lastName = "Soyadınızı düzgün daxil edin (ən azı 2 hərf).";
    if (req.body.terms !== true)
      fields.terms = "Davam etmək üçün şərtləri qəbul edin.";
  } else if (fullName.length < 3 || fullName.length > 120)
    fields.name = "Ad və soyadınızı daxil edin.";
  if (
    !z
      .email()
      .max(254)
      .safeParse(String(req.body.email || "").trim()).success
  )
    fields.email = "Düzgün e-poçt ünvanı daxil edin.";
  if (!passwordValid(req.body.password))
    fields.password = "Şifrə 14–128 simvoldan ibarət olmalıdır.";
  let phone = String(req.body.phone || "").trim();
  if (splitName) {
    const country = String(req.body.countryCode || "+994");
    const national = phone.replace(/[ ()-]/g, "");
    if (
      !["+994", "+90", "+1", "+44", "+49", "+7"].includes(country) ||
      !/^\d{7,12}$/.test(national) ||
      (country === "+994" && national.length !== 9) ||
      (country + national).length > 16
    )
      fields.phone =
        "Düzgün telefon nömrəsi daxil edin. Azərbaycan üçün 9 rəqəm yazın.";
    phone = country + national;
  } else if (phone.length > 40) fields.phone = "Telefon nömrəsi çox uzundur.";
  if (!parsed.success || Object.keys(fields).length)
    return res
      .status(422)
      .json({ error: "Zəhmət olmasa, qeyd olunan sahələri yoxlayın.", fields });
  const encrypted = await passwordHash(req.body.password);
  try {
    await transaction(async (client) => {
      // Same email lock as Google registration: legacy mixed-case addresses
      // must not be registered again under a normalized spelling.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["customer-email:" + parsed.data.email]);
      if ((await client.query("SELECT 1 FROM customers WHERE lower(email)=$1", [parsed.data.email])).rowCount)
        fail(409, "Bu e-poçt artıq qeydiyyatdan keçib. Giriş edin.");
      const r = await client.query(
        "INSERT INTO customers(name,email,phone,password_hash) VALUES($1,$2,$3,$4) RETURNING id",
        [fullName, parsed.data.email, phone, encrypted],
      );
      await recordLegal(
        client,
        "registration",
        { type: "customer", id: r.rows[0].id },
        req.body.legal,
      );
      const bonus = await getConfig("bonus", client);
      if (bonus.active && bonus.registrationBonus > 0)
        await client.query(
          "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,$2,$3,$4)",
          [
            r.rows[0].id,
            bonus.registrationBonus,
            "Qeydiyyat bonusu",
            `registration:${r.rows[0].id}`,
          ],
        );
      await attributeReferral(client, r.rows[0].id, req.body.referral);
      await createSession(client, res, "customer", r.rows[0].id);
    });
  } catch (error) {
    if (error.code === "23505" || (error.status === 409 && error.message.startsWith("Bu e-poçt")))
      return res.status(409).json({
        error: "Bu e-poçt artıq qeydiyyatdan keçib.",
        fields: { email: "Bu e-poçt artıq qeydiyyatdan keçib. Giriş edin." },
      });
    throw error;
  }
  confirmRegistrationNewsletter(parsed.data.email, req.body.legal);
  res.status(201).json({ ok: true });
});
auth.post("/customer/login", limit, async (req, res) => {
  const parsed = credentials.safeParse({
    ...req.body,
    email: String(req.body.email || "").trim(),
  });
  if (!parsed.success)
    return res.status(422).json({
      error: "Giriş məlumatlarını yoxlayın.",
      fields: { email: "Düzgün e-poçt və şifrə daxil edin." },
    });
  const customer = (
    await pool.query("SELECT * FROM customers WHERE email=$1", [
      parsed.data.email,
    ])
  ).rows[0];
  if (
    !(await verifyPassword(
      parsed.data.password,
      customer?.password_hash || (await dummy),
    )) ||
    !customer?.active
  )
    fail(401, "E-poçt və ya şifrə yanlışdır.");
  await transaction(async (client) => {
    await completeGoogleLink(client, req, res, customer);
    await createSession(client, res, "customer", customer.id, {
      remember: req.body.remember !== false,
    });
  });
  res.json({
    ok: true,
    legalOnly:
      (await pendingLegal({ type: "customer", id: customer.id })).length > 0,
  });
});
auth.post("/customer/logout", async (req, res) => {
  await logout(req, res, "customer");
  res.json({ ok: true });
});
