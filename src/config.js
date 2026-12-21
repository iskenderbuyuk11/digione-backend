import "../env.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validAdminHostname } from "./admin-hostname.js";

export const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const sandboxMode = process.env.DIGIONE_ENV === "sandbox";
const database = sandboxMode ? process.env.SANDBOX_DATABASE_URL : process.env.DATABASE_URL;
if (database) {
  const name = decodeURIComponent(new URL(database).pathname.slice(1));
  if (sandboxMode !== /_sandbox$/i.test(name))
    throw new Error("Database environment mismatch: sandbox requires an isolated *_sandbox database.");
}
if (sandboxMode && !database) throw new Error("SANDBOX_DATABASE_URL required");
export const frontendRoot = path.resolve(
  root,
  process.env.FRONTEND_DIR || "../frontend",
);
export const uploadsRoot = path.resolve(
  root,
  sandboxMode ? "uploads-sandbox" : process.env.UPLOAD_DIR || "uploads",
);
export const backupsRoot = path.resolve(
  root,
  sandboxMode ? "backups-sandbox" : process.env.BACKUP_DIR || "backups",
);
export const config = {
  sandbox: sandboxMode,
  sandboxOverlay: sandboxMode && process.env.SANDBOX_DEVELOPER_OVERLAY === "true",
  sandboxOverlayKey: process.env.SANDBOX_OVERLAY_SHARED_KEY || "",
  production: process.env.NODE_ENV === "production",
  rewardsParticipation: process.env.REWARDS_PARTICIPATION_ENABLED === "true",
  frontendEdgeSecret: process.env.FRONTEND_EDGE_SECRET || "",
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 4173),
  origin: process.env.APP_ORIGIN || "http://127.0.0.1:4173",
  apiOrigin:
    process.env.API_ORIGIN || process.env.APP_ORIGIN || "http://127.0.0.1:4173",
  adminHostname: process.env.ADMIN_HOSTNAME || "",
  adminFrontendDir: path.resolve(root, process.env.ADMIN_FRONTEND_DIR || ".runtime/release/admin"),
  supportOrigin:
    process.env.SUPPORT_ORIGIN ||
    process.env.APP_ORIGIN ||
    "http://127.0.0.1:4173",
  database,
  streamerOrigin:
    process.env.STREAMER_ORIGIN ||
    process.env.APP_ORIGIN ||
    "http://127.0.0.1:4173",
  sessionSecret: sandboxMode ? process.env.SANDBOX_SESSION_SECRET : process.env.SESSION_SECRET,
  inventoryKey: sandboxMode ? process.env.SANDBOX_INVENTORY_KEY : process.env.INVENTORY_KEY,
  setupToken: sandboxMode ? process.env.SANDBOX_SETUP_TOKEN : process.env.SETUP_TOKEN,
  webhookSecret: sandboxMode ? process.env.SANDBOX_WEBHOOK_SECRET : process.env.PAYMENT_WEBHOOK_SECRET || "",
  sandboxAccessSecret: process.env.SANDBOX_ACCESS_SECRET || "",
  googleClientId: (process.env.GOOGLE_CLIENT_ID || "").trim(),
  googleClientSecret: (process.env.GOOGLE_CLIENT_SECRET || "").trim(),
};
export const trustedOrigins = () =>
  new Set([
    new URL(config.origin).origin,
    new URL(config.apiOrigin).origin,
    new URL(config.supportOrigin).origin,
    new URL(config.streamerOrigin).origin,
  ]);
export function uploadUrl(value) {
  if (typeof value !== "string") return value;
  const upload = value.replace(/^https?:\/\/(?:api\.|www\.)?buykon\.com(?=\/uploads\/)/i, "");
  if (!upload.startsWith("/uploads/")) return value;
  return config.apiOrigin === config.origin ? upload : new URL(upload, config.apiOrigin).href;
}
export function checkConfig() {
  if (config.sandbox) {
    if (!config.webhookSecret || config.webhookSecret.length < 64 || config.sandboxAccessSecret.length < 48 ||
        /GENERATE|REPLACE/i.test(config.webhookSecret + config.sandboxAccessSecret))
      throw new Error("Sandbox requires independent webhook and staff access secrets.");
    if (new Set([config.webhookSecret, config.sandboxAccessSecret, config.sessionSecret, config.setupToken, config.inventoryKey]).size !== 5)
      throw new Error("Sandbox secrets must be distinct.");
    if (process.env.SANDBOX_TELEGRAM_BOT_TOKEN || process.env.SANDBOX_TELEGRAM_TEST_CHAT_ID) {
      const liveIds=(process.env.SANDBOX_BLOCKED_LIVE_TELEGRAM_IDS||"").split(",").map(x=>x.trim()).filter(Boolean);
      if (!liveIds.length || liveIds.includes(process.env.SANDBOX_TELEGRAM_TEST_CHAT_ID))
        throw new Error("Sandbox Telegram requires known LIVE chat denylist and distinct test chat.");
    }
    if(config.production && (config.host!=="127.0.0.1" || config.port===4173))throw new Error("Sandbox must use a separate loopback port.");
    if (config.adminHostname || config.apiOrigin !== config.origin || config.supportOrigin !== config.origin || config.streamerOrigin !== config.origin)
      throw new Error("Sandbox requires a single isolated origin and no LIVE admin hostname.");
    const hostname = new URL(config.origin).hostname;
    if(config.sandboxOverlay){
      if(hostname !== "digione.az" || config.sandboxOverlayKey.length < 64 ||
          /GENERATE|REPLACE/i.test(config.sandboxOverlayKey) ||
          [config.webhookSecret,config.sessionSecret,config.inventoryKey,config.setupToken,config.sandboxAccessSecret].includes(config.sandboxOverlayKey))
        throw new Error("Developer overlay needs digione.az, a separate proxy key and isolated credentials.");
    } else if (["digione.az","www.digione.az","api.digione.az","supportadmin.digione.az","streamer.digione.az"].includes(hostname))
      throw new Error("Sandbox cannot use a LIVE hostname outside the explicit developer overlay.");
  }
  if (config.adminHostname && !validAdminHostname(config.adminHostname))
    throw new Error("ADMIN_HOSTNAME etibarlı deyil.");
  for (const value of [
    config.origin,
    config.apiOrigin,
    config.supportOrigin,
    config.streamerOrigin,
  ]) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error("Origin URL etibarlı deyil.");
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error("Origin yalnız protokol və domen ehtiva etməlidir.");
    if (config.production && url.protocol !== "https:")
      throw new Error("Production origin HTTPS tələb edir.");
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw new Error("PORT etibarlı deyil.");
  try {
    if (!/^postgres(?:ql)?:$/.test(new URL(config.database).protocol))
      throw new Error();
  } catch {
    throw new Error("PostgreSQL DATABASE_URL etibarlı deyil.");
  }
  if(config.production&&/_(?:test|qa|demo)$/i.test(new URL(config.database).pathname))throw new Error("Production test/demo bazasına qoşula bilməz.");
  for (const key of [
    "database",
    "sessionSecret",
    "inventoryKey",
    "setupToken",
  ]) {
    if (
      !config[key] ||
      config[key].includes("GENERATE") ||
      config[key].includes("REPLACE")
    )
      throw new Error(
        `${key}: .env tənzimlənməyib. npm run setup əmrini işə salın.`,
      );
  }
  if (
    !/^[a-f0-9]{64}$/i.test(config.inventoryKey) ||
    config.sessionSecret.length < 64 ||
    config.setupToken.length < 32
  )
    throw new Error("Təhlükəsizlik açarları etibarlı deyil.");
  if (config.production && !config.origin.startsWith("https://"))
    throw new Error("İstehsal mühiti HTTPS tələb edir.");
  if (config.production && !config.apiOrigin.startsWith("https://"))
    throw new Error("API üçün HTTPS tələb edilir.");
  if (config.production && !config.streamerOrigin.startsWith("https://"))
    throw new Error("Yayımçı paneli üçün HTTPS tələb edilir.");
}
