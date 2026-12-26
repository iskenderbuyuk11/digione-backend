import {after} from "./admin-center.js";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import fs from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";
import { root, config } from "./config.js";
import { pool, transaction, audit, fail } from "./db.js";
import { requirePermission } from "./modules.js";
import { requireOwnPassword, confirmMfa } from "./security.js";
import { changed } from "./events.js";
export const integrations = Router();
integrations.use(requirePermission("settings", "read"));
integrations.use(
  rateLimit({
    windowMs: 900000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "İnteqrasiya tənzimləməsi üçün cəhd limiti keçildi." },
  }),
);
integrations.get("/", (req, res) =>
  res.json({
    smtpHost: process.env.SMTP_HOST || "",
    smtpPort: Number(process.env.SMTP_PORT || 587),
    smtpUser: process.env.SMTP_USER || "",
    smtpFrom: process.env.SMTP_FROM || "",
    smtpPasswordConfigured: !!process.env.SMTP_PASS,
    webhookConfigured: !!config.webhookSecret,
    pubgLookupProvider: process.env.PUBG_LOOKUP_PROVIDER || "",
    pubgLookupKeyConfigured: !!process.env.PUBG_LOOKUP_API_KEY,
    supportedPaymentMethods: (process.env.SUPPORTED_PAYMENT_METHODS || "")
      .split(",")
      .filter(Boolean),
  }),
);
integrations.post(
  "/",
  requirePermission("settings", "update"),
  async (req, res) => {
    if (req.admin.role_id !== "super_admin")
      fail(403, "Məxfi inteqrasiyaları yalnız Super Admin dəyişə bilər.");
    after(req,res,"İnteqrasiya ayarları dəyişdirildi",req.admin,true);
    await requireOwnPassword(req, req.body.currentPassword);
    if (req.admin.mfa_enabled)
      await transaction(async (client) => {
        const a = (
          await client.query(
            "SELECT * FROM administrators WHERE id=$1 FOR UPDATE",
            [req.admin.id],
          )
        ).rows[0];
        if (!(await confirmMfa(client, a, req.body.code)))
          fail(403, "İki mərhələli təsdiq kodu yanlışdır.");
      });
    const body = req.body;
    if (
      typeof body.smtpHost !== "string" ||
      body.smtpHost.length > 253 ||
      !Number.isInteger(Number(body.smtpPort)) ||
      Number(body.smtpPort) < 1 ||
      Number(body.smtpPort) > 65535
    )
      fail(422, "SMTP hostu və portu etibarlı deyil.");
    const map = {
      SMTP_HOST: body.smtpHost,
      SMTP_PORT: String(body.smtpPort),
      SMTP_SECURE: String(Number(body.smtpPort) === 465),
      SMTP_USER: String(body.smtpUser || "").slice(0, 254),
      SMTP_FROM: String(body.smtpFrom || "").slice(0, 254),
    };
    const pubgProvider =
      body.pubgLookupProvider ?? process.env.PUBG_LOOKUP_PROVIDER ?? "";
    if (!["", "volsever"].includes(pubgProvider))
      fail(422, "PUBG Mobile provayderi düzgün deyil.");
    if (
      body.pubgLookupApiKey &&
      !/^pk_live_[a-z0-9_-]{16,128}$/i.test(body.pubgLookupApiKey)
    )
      fail(422, "Volsever API açarı düzgün deyil.");
    if (
      pubgProvider &&
      !body.pubgLookupApiKey &&
      !process.env.PUBG_LOOKUP_API_KEY
    )
      fail(422, "PUBG Mobile yoxlaması üçün API açarı tələb olunur.");
    map.PUBG_LOOKUP_PROVIDER = pubgProvider;
    if (body.pubgLookupApiKey) map.PUBG_LOOKUP_API_KEY = body.pubgLookupApiKey;
    if (body.smtpPassword)
      map.SMTP_PASS = String(body.smtpPassword).slice(0, 1024);
    if (body.webhookSecret) {
      if (String(body.webhookSecret).length < 32)
        fail(422, "Webhook açarı ən azı 32 simvol olmalıdır.");
      map.PAYMENT_WEBHOOK_SECRET = String(body.webhookSecret).slice(0, 1024);
    }
    const target = path.join(root, ".env");
    const values = dotenv.parse(await fs.readFile(target));
    for (const [key, value] of Object.entries(map)) values[key] = value;
    const serialized =
      Object.entries(values)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join("\n") + "\n";
    const temporary = path.join(root, ".env.pending");
    await fs.writeFile(temporary, serialized, { mode: 0o600 });
    await fs.rename(temporary, target);
    for (const [key, value] of Object.entries(map)) process.env[key] = value;
    config.webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET || "";
    changed();
    await audit(pool, req.admin, "integrations_updated", "settings", "main", {
      fields: Object.keys(map),
    });
    res.json({ ok: true });
  },
);
