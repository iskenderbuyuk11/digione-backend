import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolve configuration from the backend folder, independently of the shell cwd.
export const backendRoot = path.dirname(fileURLToPath(import.meta.url));
const sandbox = process.env.DIGIONE_ENV === "sandbox";
// Never load production credentials into the sandbox process.
dotenv.config({ path: path.join(backendRoot, sandbox ? ".env.sandbox" : ".env"), quiet: true });
if (!sandbox && process.env.DIGIONE_ENV === "sandbox") throw new Error("Start sandbox with npm run sandbox:start, not via LIVE .env.");
if (sandbox) {
  process.env.SUPPORT_FILE_DIR = "private/sandbox-support";
  for (const key of Object.keys(process.env))
    if (/^(SMTP_|TELEGRAM_|GOOGLE_|PUBG_LOOKUP_|IP_GEO_|OPENAI_|AI_|SUPPORT_AI_|PAYMENT_WEBHOOK_SECRET|FRONTEND_EDGE_SECRET)/.test(key))
      delete process.env[key];
}
