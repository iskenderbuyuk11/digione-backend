import crypto from "node:crypto";
import argon2 from "argon2";
import { config, trustedOrigins } from "./config.js";
import { pool, transaction, audit, HttpError, fail } from "./db.js";

export const random = () => crypto.randomBytes(32).toString("hex");
export const hash = (value) =>
  crypto.createHash("sha256").update(String(value)).digest("hex");
export const hmac = (value) =>
  crypto
    .createHmac("sha256", config.sessionSecret)
    .update(String(value))
    .digest("hex");
export function equal(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export const passwordHash = (password) =>
  argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });
export const passwordValid = (password) =>
  typeof password === "string" &&
  password.length >= 14 &&
  password.length <= 128;
export function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    Buffer.from(config.inventoryKey, "hex"),
    iv,
  );
  const encrypted = Buffer.concat([
    cipher.update(String(value), "utf8"),
    cipher.final(),
  ]);
  return [
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    encrypted.toString("base64"),
  ].join(".");
}
export function decrypt(value) {
  const [iv, tag, data] = value.split(".").map((x) => Buffer.from(x, "base64"));
  const cipher = crypto.createDecipheriv(
    "aes-256-gcm",
    Buffer.from(config.inventoryKey, "hex"),
    iv,
  );
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString("utf8");
}
const cookieOptions = {
  httpOnly: true,
  secure: config.production,
  sameSite: "lax",
  path: "/",
};
const adminCsrfCookie = "__Host-dg_admin_csrf";
export const adminSessionCookie = (req) =>
  req.adminSite ? "__Host-dg_admin" : "dg_admin";
export const adminTokenHash = (req, value) =>
  hash(req.adminSite ? `admin:${config.adminHostname}:${value}` : value);
const csrfSignature = (req, payload) =>
  hmac(req.adminSite ? `admin-csrf:${config.adminHostname}:${payload}` : payload);

export function csrfToken(req, res) {
  const name = req.adminSite ? adminCsrfCookie : "dg_csrf";
  let token = req.cookies?.[name];
  if (!verifyCsrf(req, token)) {
    const payload = `${Date.now()}.${random()}`;
    token = `${payload}.${csrfSignature(req, payload)}`;
    res.cookie(name, token, {
      ...cookieOptions,
      secure: req.adminSite || cookieOptions.secure,
      sameSite: "strict",
      maxAge: 7200000,
    });
  }
  return token;
}
function verifyCsrf(req, token) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  return (
    parts.length === 3 &&
    Date.now() - Number(parts[0]) < 7200000 &&
    Date.now() >= Number(parts[0]) &&
    equal(parts[2], csrfSignature(req, `${parts[0]}.${parts[1]}`))
  );
}
export function csrf(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.path === "/payments/webhook") return next();
  const origin = req.get("origin");
  if (req.adminSite ? origin !== "https://" + config.adminHostname :
      origin && !trustedOrigins().has(origin))
    return next(new HttpError(403, "Sorğunun mənbəyi etibarlı deyil."));
  const token = req.get("x-csrf-token");
  if (!verifyCsrf(req, token) || !equal(token, req.cookies[req.adminSite ? adminCsrfCookie : "dg_csrf"]))
    return res.status(403).json({
      error: "Sessiya yoxlamasının vaxtı bitib. Yenidən yoxlayın.",
      code: "CSRF_INVALID",
    });
  next();
}
export async function identities(req, res, next) {
  for (const kind of ["admin", "customer"]) {
    if (kind === "admin" ? req.adminAllowed === false : req.adminSite) continue;
    const token = req.cookies[kind === "admin" ? adminSessionCookie(req) : "dg_customer"];
    if (!token || token.length !== 64) continue;
    const query =
      kind === "admin"
        ? `SELECT a.id,a.name,a.email,a.role_id,a.avatar,s.mfa_verified,s.panel_id,
          least(s.expires_at,s.last_activity + (SELECT idle_minutes FROM panel_preferences)*interval '1 minute') AS lock_at,
          s.expires_at AS session_end,(a.mfa_secret IS NOT NULL) AS mfa_enabled,r.name AS role_name,r.permissions FROM sessions s JOIN administrators a ON a.id=s.admin_id JOIN roles r ON r.id=a.role_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.active AND NOT a.support_only
          AND s.last_activity > now() - (SELECT idle_minutes FROM panel_preferences)*interval '1 minute'`
        : `SELECT c.id,c.name,c.first_name,c.last_name,c.email,c.phone,c.avatar,c.avatar_frame,(c.password_hash IS NOT NULL) AS has_password,c.created_at,c.email_verified_at,c.public_id,c.leaderboard_visible FROM sessions s JOIN customers c ON c.id=s.customer_id WHERE s.token_hash=$1 AND s.expires_at>now() AND c.active`;
    const result = await pool.query(query, [kind === "admin" ? adminTokenHash(req, token) : hash(token)]);
    req[kind] = result.rows[0] || null;
    if (kind === "customer" && req.customer) {
      const [first, ...rest] = req.customer.name.trim().split(/\s+/);
      req.customer.first_name ??= first;
      req.customer.last_name ??= rest.join(" ");
      await pool.query(
        "UPDATE customers SET last_seen_at=now() WHERE id=$1 AND (last_seen_at IS NULL OR last_seen_at<now()-interval '1 minute')",
        [req.customer.id],
      );
    }
  }
  next();
}
export function customerOnly(req, res, next) {
  return req.customer
    ? next()
    : next(new HttpError(401, "Müştəri hesabına daxil olun."));
}
export async function createSession(
  client,
  res,
  kind,
  id,
  { remember = true, mfaVerified = false } = {},
) {
  const token = random();
  const days = kind === "admin" ? 1 / 3 : remember ? 14 : 1;
  await client.query(
    `INSERT INTO sessions(token_hash,${kind === "admin" ? "admin_id" : "customer_id"},expires_at,mfa_verified) VALUES($1,$2,now()+$3*interval '1 day',$4)`,
    [kind === "admin" ? adminTokenHash(res.req, token) : hash(token), id, days, kind === "admin" && mfaVerified],
  );
  if (kind === "admin") await client.query(
    "UPDATE sessions SET last_activity=now(),panel_id=gen_random_uuid(),device_id=$2 WHERE token_hash=$1",
    [adminTokenHash(res.req,token),res.req.panelDevice || null],
  );
  const privateAdmin = kind === "admin" && res.req.adminSite;
  res.cookie(kind === "admin" ? adminSessionCookie(res.req) : "dg_customer", token, {
    ...cookieOptions,
    ...(privateAdmin ? { secure: true, sameSite: "strict" } : {}),
    ...(kind === "admin" || remember ? { maxAge: days * 86400000 } : {}),
  });
  return token;
}
export async function logout(req, res, kind) {
  const name = kind === "admin" ? adminSessionCookie(req) : "dg_customer";
  if (req.cookies[name])
    await pool.query("DELETE FROM sessions WHERE token_hash=$1", [
      kind === "admin" ? adminTokenHash(req, req.cookies[name]) : hash(req.cookies[name]),
    ]);
  res.clearCookie(name, {
    ...cookieOptions,
    ...(kind === "admin" && req.adminSite ? { secure: true, sameSite: "strict" } : {}),
  });
}
export function adminMfaState(actor) {
  if (!actor || !config.production || (actor.mfa_enabled && actor.mfa_verified))
    return null;
  return actor.mfa_enabled ? "login" : "enroll";
}
export function adminMfaGuard(req, res, next) {
  const state = adminMfaState(req.admin);
  if (!state) return next();
  return res
    .status(403)
    .json({
      code: state === "enroll" ? "MFA_ENROLL_REQUIRED" : "MFA_LOGIN_REQUIRED",
      error:
        state === "enroll"
          ? "Admin panelinə keçməzdən əvvəl iki mərhələli təsdiqi aktivləşdir."
          : "İki mərhələli təsdiqlə yenidən daxil ol.",
    });
}
export const base32 = (buffer) => {
  let bits = 0,
    value = 0,
    out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits)
    out += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[(value << (5 - bits)) & 31];
  return out;
};
function fromBase32(text) {
  let bits = 0,
    value = 0,
    out = [];
  for (const char of text) {
    const n = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    if (n < 0) throw new Error("Invalid secret");
    value = (value << 5) | n;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
export function totp(secret, step = Math.floor(Date.now() / 30000)) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(step));
  const digest = crypto
    .createHmac("sha1", fromBase32(secret))
    .update(buffer)
    .digest();
  const offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    "0",
  );
}
export function validTotp(secret, code, lastStep = 0) {
  const step = Math.floor(Date.now() / 30000);
  for (const candidate of [step - 1, step, step + 1])
    if (candidate > Number(lastStep) && equal(totp(secret, candidate), code))
      return candidate;
  return null;
}
export async function confirmMfa(client, admin, code) {
  const step = validTotp(
    decrypt(admin.mfa_secret),
    String(code || ""),
    admin.mfa_last_step,
  );
  if (step) {
    await client.query(
      "UPDATE administrators SET mfa_last_step=$2 WHERE id=$1",
      [admin.id, step],
    );
    return true;
  }
  const digest = hmac(String(code || ""));
  const codes = admin.recovery_hashes || [];
  if (codes.includes(digest)) {
    await client.query(
      "UPDATE administrators SET recovery_hashes=$2 WHERE id=$1",
      [admin.id, JSON.stringify(codes.filter((x) => x !== digest))],
    );
    return true;
  }
  return false;
}
export async function verifyPassword(password, hashValue) {
  try {
    return await argon2.verify(hashValue, String(password || ""));
  } catch {
    return false;
  }
}
export async function getConfig(id, client = pool) {
  const result = await client.query(
    "SELECT data FROM entities WHERE collection=$1 AND id='main' AND deleted_at IS NULL",
    [id],
  );
  return result.rows[0]?.data || {};
}
export async function requireOwnPassword(req, password) {
  const r = await pool.query(
    "SELECT password_hash FROM administrators WHERE id=$1",
    [req.admin.id],
  );
  if (!(await verifyPassword(password, r.rows[0]?.password_hash)))
    fail(403, "Cari şifrə yanlışdır.");
}
