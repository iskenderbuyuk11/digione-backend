import "../env.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validAdminHostname } from "./admin-hostname.js";

export const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const frontendRoot = path.resolve(
  root,
  process.env.FRONTEND_DIR || "../frontend",
);
export const uploadsRoot = path.resolve(
  root,
  process.env.UPLOAD_DIR || "uploads",
);
export const backupsRoot = path.resolve(
  root,
  process.env.BACKUP_DIR || "backups",
);
export const config = {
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
  database: process.env.DATABASE_URL,
  streamerOrigin:
    process.env.STREAMER_ORIGIN ||
    process.env.APP_ORIGIN ||
    "http://127.0.0.1:4173",
  sessionSecret: process.env.SESSION_SECRET,
  inventoryKey: process.env.INVENTORY_KEY,
  setupToken: process.env.SETUP_TOKEN,
  webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || "",
  epointWidgetEnabled: process.env.EPOINT_WIDGET_ENABLED === "true",
  epointEnabled: process.env.EPOINT_ENABLED === "true",
  epointPublicKey: (process.env.EPOINT_PUBLIC_KEY || "").trim(),
  epointPrivateKey: (process.env.EPOINT_PRIVATE_KEY || "").trim(),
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
