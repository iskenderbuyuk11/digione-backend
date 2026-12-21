import net from "node:net";
import crypto from "node:crypto";
import { Router } from "express";
import { config } from "./config.js";
import { pool, fail, transaction, audit } from "./db.js";
import { requirePermission } from "./modules.js";
import { changed } from "./events.js";
import { equal } from "./security.js";
import { z } from "zod";
export const defaultMaintenanceMessage =
  "Sayt yenilənir. Daha yaxşı bir təcrübə üçün qısa fasilədəyik.";
export function canonicalIp(value) {
  if (typeof value !== "string") return null;
  const ip = value.trim();
  if (!net.isIP(ip) || ip.includes("%")) return null;
  if (net.isIP(ip) === 4) return ip;
  const normalized = new URL("http://[" + ip + "]/").hostname
    .slice(1, -1)
    .toLowerCase();
  const mapped = normalized.match(/^::ffff:([a-f0-9]+):([a-f0-9]+)$/);
  return mapped
    ? [
        parseInt(mapped[1], 16) >> 8,
        parseInt(mapped[1], 16) & 255,
        parseInt(mapped[2], 16) >> 8,
        parseInt(mapped[2], 16) & 255,
      ].join(".")
    : normalized;
}
export function publicIp(value) {
  const ip = canonicalIp(value);
  if (!ip) return false;
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return ip !== "::" && ip !== "::1" && !/^(?:fc|fd|fe[89ab])/i.test(ip);
}
export async function maintenanceConfig(client = pool) {
  const rows = (
    await client.query(
      "SELECT collection,data FROM entities WHERE collection IN ('settings','developer-access') AND id='main' AND deleted_at IS NULL",
    )
  ).rows;
  const settings = rows.find((r) => r.collection === "settings")?.data || {},
    access = rows.find((r) => r.collection === "developer-access")?.data || {};
  return {
    enabled: settings.maintenance === true,
    message: settings.maintenanceMessage || defaultMaintenanceMessage,
    version: Number(access.version || 0),
    sandboxOverlay: access.sandboxOverlay === true && settings.maintenance === true,
    sandboxOverlaySince: access.sandboxOverlaySince || null,
    overlayConfigured: !config.sandbox && config.sandboxOverlayKey.length >= 64,
    entries: Array.isArray(access.entries) ? access.entries : [],
  };
}
export async function maintenancePolicy(ip, client) {
  const s = await maintenanceConfig(client),
    normalized = canonicalIp(ip);
  return {
    ...s,
    clientIp: normalized,
    allowed:
      !s.enabled ||
      (!!normalized &&
        s.entries.some(
          (e) => e.active !== false && canonicalIp(e.ip) === normalized,
        )),
  };
}
let edgeLastSeen = 0;
const publicPolicy = (p) => ({
  enabled: p.enabled,
  allowed: p.allowed,
  message: p.message,
});
const edgeReady = () => config.frontendEdgeSecret.length >= 32;
export const maintenancePublic = Router();
export const localConnection = req => ["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
// Internal Nginx auth_request, not a browser-controlled mode flag.
maintenancePublic.get("/sandbox-route", async (req,res)=>{
  if(config.sandbox || config.sandboxOverlayKey.length<64 || !localConnection(req) ||
    !equal(req.get("x-digione-overlay-key"),config.sandboxOverlayKey))fail(403,"Forbidden.");
  const p=await maintenancePolicy(req.ip);
  const sandbox=p.enabled && p.allowed && p.sandboxOverlay;
  res.set({"Cache-Control":"no-store","X-Digione-Target":sandbox?"sandbox":"live"}).status(204).end();
});
maintenancePublic.get("/status", async (req, res) =>
  res
    .set("Cache-Control", "no-store")
    .json(publicPolicy(await maintenancePolicy(req.ip))),
);
maintenancePublic.get("/edge-status", async (req, res) => {
  const { ip, ts } = req.query,
    signature = req.get("x-developer-edge-signature") || "";
  if (
    !edgeReady() ||
    typeof ip !== "string" ||
    !canonicalIp(ip) ||
    typeof ts !== "string" ||
    !/^\d{10}$/.test(ts) ||
    Math.abs(Date.now() / 1000 - Number(ts)) > 30 ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    fail(403, "İcazə yoxdur.");
  const expected = crypto
    .createHmac("sha256", config.frontendEdgeSecret)
    .update(ts + "\n" + ip)
    .digest();
  if (!crypto.timingSafeEqual(expected, Buffer.from(signature, "hex")))
    fail(403, "İcazə yoxdur.");
  edgeLastSeen = Date.now();
  res
    .set("Cache-Control", "no-store")
    .json(publicPolicy(await maintenancePolicy(ip)));
});
export function maintenanceGuard(render) {
  return async (req, res, next) => {
    const path = req.path;
    const protectedApi =
      /^\/api\/(?:public$|events$|games(?:\/|$)|subscribe(?:\/|$)|storefront-data\.js$|products(?:\/|$)|customer(?:\/|$)|rewards(?:\/|$)|wheel(?:\/|$)|search(?:\/|$)|demo(?:\/|$)|auth\/(?:customer|google)(?:\/|$))/.test(
        path,
      );
    const protectedHtml =
      !path.startsWith("/api/") &&
      !/^\/(?:admin|support-admin|support-assets|streamer|streamer-assets|widget|assets|uploads|maintenance)(?:\/|$)/.test(
        path,
      );
    if (!protectedApi && !protectedHtml) return next();
    const p = await maintenancePolicy(req.ip);
    req.developerMaintenance = p;
    if (p.allowed) return next();
    res.status(503).set({
      "Cache-Control": "no-store",
      "Retry-After": "60",
      "X-Robots-Tag": "noindex, nofollow",
    });
    return protectedApi
      ? res.json({ error: p.message, code: "MAINTENANCE", maintenance: true })
      : render(req, res);
  };
}
const entrySchema = z.object({
  id: z.uuid().optional(),
  label: z.string().trim().max(80).default(""),
  ip: z.string().max(80),
  active: z.boolean().default(true),
});
export function validateDeveloperAccess(body) {
  const parsed = z
    .object({
      enabled: z.boolean(),
      sandboxOverlay: z.boolean().default(false),
      message: z.string().trim().min(1).max(500),
      version: z.number().int().nonnegative(),
      entries: z.array(entrySchema).max(100),
    })
    .safeParse(body);
  if (!parsed.success) fail(422, "Rejim, mesaj və IP siyahısını yoxlayın.");
  const value = parsed.data,
    seen = new Set(),
    ids = new Set();
  value.entries = value.entries.map((e) => {
    const ip = canonicalIp(e.ip);
    if (!ip) fail(422, `IP ünvanı düzgün deyil: ${e.ip}`);
    if (config.production && !publicIp(ip))
      fail(
        422,
        "Production üçün şəxsi/proxy ünvanı əvəzinə ictimai IP ünvanını daxil edin.",
      );
    if (seen.has(ip)) fail(422, "Eyni IP ünvanını iki dəfə əlavə etmək olmaz.");
    const id = e.id || crypto.randomUUID();
    if (ids.has(id)) fail(422, "IP qeydinin identifikatoru təkrar ola bilməz.");
    seen.add(ip);
    ids.add(id);
    return { ...e, id, ip };
  });
  return value;
}
export async function probeFrontendEdge() {
  if (!edgeReady())
    return {
      ok: false,
      reason: "Serverdə FRONTEND_EDGE_SECRET quraşdırılmayıb.",
    };
  try {
    const response = await fetch(
      new URL("/maintenance-gateway.php?health=1", config.origin),
      {
        signal: AbortSignal.timeout(5000),
        redirect: "error",
        headers: { Accept: "application/json" },
      },
    );
    const body = await response.json();
    return {
      ok:
        response.ok &&
        body.configured === true &&
        body.backendReachable === true,
      reason: body.configured ? "" : "cPanel giriş faylı hələ qoşulmayıb.",
    };
  } catch {
    return { ok: false, reason: "cPanel giriş faylı ilə əlaqə qurulmadı." };
  }
}
export const developerAdmin = Router();
developerAdmin.use(requirePermission("developer-access"));
developerAdmin.get("/", async (req, res) =>
  res.json({
    ...(await maintenanceConfig()),
    frontendOrigin: config.origin,
    currentIp: canonicalIp(req.ip),
    proxyConfigured: !!req.app.get("trust proxy"),
    edge: {
      required: config.production && config.origin !== config.apiOrigin,
      keyConfigured: edgeReady(),
      lastSeenAt: edgeLastSeen ? new Date(edgeLastSeen).toISOString() : null,
    },
  }),
);
developerAdmin.post(
  "/check-edge",
  requirePermission("developer-access", "update"),
  async (req, res) => res.json(await probeFrontendEdge()),
);
developerAdmin.put(
  "/",
  requirePermission("developer-access", "update"),
  async (req, res) => {
    const value = validateDeveloperAccess(req.body);
    if(value.sandboxOverlay && (!value.enabled || config.sandbox || config.sandboxOverlayKey.length<64))fail(422,"Test rejimi üçün texniki rejim və server overlay konfiqurasiyası tələb olunur.");
    if (
      value.enabled &&
      config.production &&
      config.origin !== config.apiOrigin
    ) {
      const probe = await probeFrontendEdge();
      if (!probe.ok)
        fail(
          422,
          "Texniki rejimi açmazdan əvvəl cPanel qorumasını qoşun. " +
            probe.reason,
        );
    }
    await transaction(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('digione-developer-access'))",
      );
      const current = await maintenanceConfig(client);
      if (current.version !== value.version)
        fail(409, "Ayarlar başqa sessiyada dəyişib. Səhifəni yeniləyin.");
      await client.query(
        "INSERT INTO entities(collection,id,data) VALUES('developer-access','main',$1) ON CONFLICT(collection,id) DO UPDATE SET data=$1,version=entities.version+1,updated_at=now()",
        [{ version: value.version + 1, entries: value.entries, sandboxOverlay:value.enabled && value.sandboxOverlay, sandboxOverlaySince:value.enabled && value.sandboxOverlay ? (current.sandboxOverlay&&current.sandboxOverlaySince || new Date().toISOString()) : null }],
      );
      await client.query(
        "UPDATE entities SET data=data||$1::jsonb,version=version+1,updated_at=now() WHERE collection='settings' AND id='main'",
        [
          JSON.stringify({
            maintenance: value.enabled,
            maintenanceMessage: value.message,
          }),
        ],
      );
      await audit(client, req.admin, "updated", "developer-access", "main", {
        enabled: value.enabled,
        sandboxOverlay: value.enabled && value.sandboxOverlay,
        entryCount: value.entries.length,
      });
    });
    changed();
    res.json({
      ok: true,
      ...(await maintenanceConfig()),
      currentIp: canonicalIp(req.ip),
    });
  },
);
