import { confirmRegistrationNewsletter } from "./newsletter.js";
import { recordLegal, validateLegal } from "./legal-core.js";
import crypto from "node:crypto";
import { attributeReferral, inviteCode, rewardConfig } from "./reward-program.js";
import { markEmailVerified } from "./email-verification.js";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { config } from "./config.js";
import { pool, transaction, audit, HttpError, fail } from "./db.js";
import {
  random,
  hash,
  equal,
  encrypt,
  decrypt,
  createSession,
  getConfig,
} from "./security.js";

export const googleReady = () =>
  /^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/.test(
    config.googleClientId,
  ) &&
  config.googleClientSecret.length >= 10 &&
  !/GENERATE|REPLACE/.test(config.googleClientSecret);
export const googleCallbackUrl = () =>
  new URL("/api/auth/google/callback", config.apiOrigin).href;
const stateCookie = () =>
  config.production ? "__Host-dg_google" : "dg_google";
const pendingCookie = () =>
  config.production ? "__Host-dg_google_link" : "dg_google_link";
const cookieOptions = () => ({
  httpOnly: true,
  secure: config.production,
  sameSite: "lax",
  path: config.production ? "/" : "/api/auth/google",
});
const linkCookieOptions = () => ({
  ...cookieOptions(),
  path: config.production ? "/" : "/api/auth",
});
export function googleNext(value) {
  if (
    typeof value !== "string" ||
    value.length > 1500 ||
    /[\\\x00-\x1f]/.test(value)
  )
    return "/";
  try {
    const url = new URL(value, config.origin);
    if (
      url.origin === new URL(config.origin).origin &&
      !url.username &&
      !url.password &&
      ([
        "/",
        "/profile",
        "/favorites",
        "/profil",
        "/balance",
        "/bonuses",
        "/rewards",
        "/rewards/wheel",
        "/cart",
        "/checkout",
        "/support",
      ].includes(url.pathname) ||
        /^\/category\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(url.pathname) ||
        /^\/product\/[a-zA-Z0-9%-]+$/.test(url.pathname))
    )
      return url.pathname + url.search + url.hash;
  } catch {
    /* Only known customer destinations may be used. */
  }
  return "/";
}
function frontUrl(code, next = "/", registered = false) {
  const url = new URL("/login", config.origin);
  url.searchParams.set("google", code);
  url.searchParams.set("next", googleNext(next));
  if (registered) url.searchParams.set("registered", "1");
  return url.href;
}
export function googleClient(redirectUri = googleCallbackUrl()) {
  return new OAuth2Client({
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    redirectUri,
    transporterOptions: { timeout: 12000, retry: false },
  });
}
function avatar(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      /^lh\d+\.googleusercontent\.com$/.test(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export function identity(payload, nonceHash) {
  if (
    !payload ||
    typeof payload.sub !== "string" ||
    !/^[\w-]{1,255}$/.test(payload.sub) ||
    payload.email_verified !== true ||
    !z.email().max(254).safeParse(payload.email).success ||
    typeof payload.nonce !== "string" ||
    !equal(hash(payload.nonce), nonceHash)
  )
    fail(401, "Google hesabını təsdiqləmək mümkün olmadı.");
  const email = payload.email.trim().toLowerCase();
  return {
    subject: payload.sub,
    email,
    name:
      String(payload.name || email.split("@")[0] || "Google istifadəçisi")
        .trim()
        .slice(0, 120) || "Google istifadəçisi",
    avatar: avatar(payload.picture),
  };
}

// Existing email/password accounts are linked only after their password is verified.
// Matching a Google email alone never grants access to a pre-existing account.
export async function completeGoogleLink(client, req, res, customer) {
  const token = req.cookies[pendingCookie()];
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return false;
  const pending = (
    await client.query(
      "DELETE FROM google_pending_links WHERE token_hash=$1 AND customer_id=$2 AND expires_at>now() RETURNING *",
      [hash(token), customer.id],
    )
  ).rows[0];
  if (!pending) {
    res.clearCookie(pendingCookie(), linkCookieOptions());
    return false;
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    "google:" + pending.google_subject,
  ]);
  const existing = (
    await client.query(
      "SELECT * FROM customer_google_accounts WHERE google_subject=$1 OR customer_id=$2 FOR UPDATE",
      [pending.google_subject, customer.id],
    )
  ).rows;
  if (
    existing.some(
      (row) =>
        row.customer_id !== customer.id ||
        row.google_subject !== pending.google_subject,
    )
  )
    fail(409, "Bu Google hesabı başqa hesaba bağlıdır.");
  if (!existing.length)
    await client.query(
      "INSERT INTO customer_google_accounts(google_subject,customer_id,email) VALUES($1,$2,$3)",
      [pending.google_subject, customer.id, pending.email],
    );
  const current = (await client.query("SELECT email,email_verified_at FROM customers WHERE id=$1 FOR UPDATE", [customer.id])).rows[0];
  if (current?.email === pending.email && !current.email_verified_at)
    await markEmailVerified(client, customer.id);
  await audit(client, customer, "google_linked", "authentication", customer.id);
  res.clearCookie(pendingCookie(), linkCookieOptions());
  return true;
}

export const googleAuth = Router();
const startLimit = rateLimit({
  windowMs: 900000,
  limit: 40,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Çox sayda giriş cəhdi edildi. Bir az sonra yenidən yoxlayın.",
  },
});
googleAuth.get("/status", (req, res) => res.json({ available: googleReady() }));
googleAuth.post("/start", startLimit, async (req, res) => {
  if (!googleReady())
    fail(503, "Google ilə giriş hələ konfiqurasiya edilməyib.");
  if (req.body.mode === "register" && req.body.terms !== true)
    return res.status(422).json({
      error: "Davam etmək üçün şərtləri qəbul edin.",
      fields: { terms: "İstifadə şərtlərini qəbul edin." },
    });
  if (req.body.mode === "register")
    await transaction((db) =>
      validateLegal("registration", null, req.body.legal, db),
    );
  if (req.body.referral && !inviteCode(req.body.referral)) fail(422, "Dəvət kodu etibarlı deyil.");
  if (req.body.mode === "register" && req.body.referral) {
    if (!(await rewardConfig()).settings.referrals) fail(409, "Dəvət proqramı hazırda aktiv deyil.");
    if (!(await pool.query(`
      SELECT 1 FROM reward_invite_codes w JOIN customers c ON c.id=w.customer_id
      WHERE w.code=$1 AND c.active
    `, [inviteCode(req.body.referral)])).rowCount) fail(422, "Dəvət kodu etibarlı deyil.");
  }
  const state = random(),
    browser = random(),
    nonce = random();
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = crypto
    .createHash("sha256")
    .update(verifier)
    .digest("base64url");
  await pool.query(
    "INSERT INTO google_login_states(state_hash,browser_hash,verifier_encrypted,nonce_hash,next_path,terms_accepted,legal_proof,expires_at,reward_invite) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '10 minutes',$8)",
    [
      hash(state),
      hash(browser),
      encrypt(verifier),
      hash(nonce),
      googleNext(req.body.next),
      req.body.terms === true,
      JSON.stringify(req.body.legal || {}),
      inviteCode(req.body.referral),
    ],
  );
  res.cookie(stateCookie(), browser, { ...cookieOptions(), maxAge: 600000 });
  const url = googleClient().generateAuthUrl({
    scope: ["openid", "email", "profile"],
    access_type: "online",
    prompt: "select_account",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  res.json({ url });
});
googleAuth.get("/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer");
  if (!googleReady()) return res.redirect(303, frontUrl("unavailable"));
  const state = req.query.state,
    browser = req.cookies[stateCookie()];
  if (
    typeof state !== "string" ||
    !/^[a-f0-9]{64}$/.test(state) ||
    typeof browser !== "string" ||
    !/^[a-f0-9]{64}$/.test(browser)
  )
    return res.redirect(303, frontUrl("expired"));
  const flow = (
    await pool.query(
      "DELETE FROM google_login_states WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now() RETURNING *",
      [hash(state), hash(browser)],
    )
  ).rows[0];
  if (!flow) return res.redirect(303, frontUrl("expired"));
  res.clearCookie(stateCookie(), cookieOptions());
  if (req.query.error)
    return res.redirect(
      303,
      frontUrl(
        req.query.error === "access_denied" ? "cancelled" : "failed",
        flow.next_path,
      ),
    );
  if (
    typeof req.query.code !== "string" ||
    !req.query.code ||
    req.query.code.length > 4096
  )
    return res.redirect(303, frontUrl("failed", flow.next_path));
  try {
    const client = googleClient();
    const { tokens } = await client.getToken({
      code: req.query.code,
      codeVerifier: decrypt(flow.verifier_encrypted),
      redirect_uri: googleCallbackUrl(),
    });
    if (!tokens.id_token) fail(401, "Google təsdiqi alınmadı.");
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: config.googleClientId,
    });
    const profile = identity(ticket.getPayload(), flow.nonce_hash);
    const result = await transaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        "google:" + profile.subject,
      ]);
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        "customer-email:" + profile.email,
      ]);
      const linked = (
        await db.query(
          "SELECT c.* FROM customer_google_accounts g JOIN customers c ON c.id=g.customer_id WHERE g.google_subject=$1 FOR UPDATE OF c",
          [profile.subject],
        )
      ).rows[0];
      if (linked) {
        if (!linked.active) return { error: "blocked" };
        if (linked.email === profile.email && !linked.email_verified_at) await markEmailVerified(db, linked.id);
        await createSession(db, res, "customer", linked.id);
        await audit(db, linked, "login_google", "authentication", linked.id);
        return { registered: false };
      }
      const existing = (
        await db.query(
          "SELECT * FROM customers WHERE lower(email)=$1 FOR UPDATE",
          [profile.email],
        )
      ).rows[0];
      if (existing) {
        if (!existing.active) return { error: "blocked" };
        const conflict = (
          await db.query(
            "SELECT 1 FROM customer_google_accounts WHERE customer_id=$1",
            [existing.id],
          )
        ).rowCount;
        if (conflict) return { error: "conflict" };
        const token = random();
        await db.query(
          "INSERT INTO google_pending_links(token_hash,customer_id,google_subject,email,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')",
          [hash(token), existing.id, profile.subject, profile.email],
        );
        res.cookie(pendingCookie(), token, {
          ...linkCookieOptions(),
          maxAge: 600000,
        });
        return { error: "link_required" };
      }
      const settings = await getConfig("settings", db);
      if (!settings.registrationActive)
        return { error: "registration_disabled" };
      if (!flow.terms_accepted) return { error: "terms_required" };
      const customer = (
        await db.query(
          "INSERT INTO customers(name,email,password_hash,avatar,email_verified_at) VALUES($1,$2,NULL,$3,now()) RETURNING id,name",
          [profile.name, profile.email, profile.avatar],
        )
      ).rows[0];
      await db.query(
        "INSERT INTO customer_google_accounts(google_subject,customer_id,email) VALUES($1,$2,$3)",
        [profile.subject, customer.id, profile.email],
      );
      await recordLegal(
        db,
        "registration",
        { type: "customer", id: customer.id },
        flow.legal_proof,
      );
      const bonus = await getConfig("bonus", db);
      if (bonus.active && bonus.registrationBonus > 0)
        await db.query(
          "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,$2,$3,$4)",
          [
            customer.id,
            bonus.registrationBonus,
            "Qeydiyyat bonusu",
            `registration:${customer.id}`,
          ],
        );
      try {
        await attributeReferral(db, customer.id, flow.reward_invite);
      } catch (error) {
        if (error instanceof HttpError && [409, 422].includes(error.status)) error.code = "REFERRAL_INVALID";
        throw error;
      }
      await createSession(db, res, "customer", customer.id);
      await audit(
        db,
        customer,
        "registered_google",
        "authentication",
        customer.id,
      );
      return { registered: true };
    });
    if (result.registered)
      confirmRegistrationNewsletter(profile.email, flow.legal_proof);
    return res.redirect(
      303,
      frontUrl(result.error || "success", flow.next_path, result.registered),
    );
  } catch (error) {
    // OAuth errors can contain access tokens and client credentials. Never log them.
    console.error(
      JSON.stringify({ requestId: req.requestId, code: "google_auth_failed" }),
    );
    return res.redirect(
      303,
      frontUrl(
        error.code === "REFERRAL_INVALID" ? "referral_invalid"
          : error instanceof HttpError && error.status === 409 ? "conflict" : "failed",
        flow.next_path,
      ),
    );
  }
});
