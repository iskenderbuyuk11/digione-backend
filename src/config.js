import "../env.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 4173),
  origin: process.env.APP_ORIGIN || "http://127.0.0.1:4173",
  database: process.env.DATABASE_URL,
  sessionSecret: process.env.SESSION_SECRET,
  inventoryKey: process.env.INVENTORY_KEY,
  setupToken: process.env.SETUP_TOKEN,
  webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || "",
};
export function checkConfig() {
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
}
