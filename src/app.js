import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import crypto from "node:crypto";
import path from "node:path";
import { config, frontendRoot, uploadsRoot } from "./config.js";
import { pool, HttpError } from "./db.js";
import { identities, csrf, getConfig } from "./security.js";
import { auth } from "./auth.js";
import { admin } from "./admin.js";
import { store } from "./storefront.js";
import { integrations } from "./integrations.js";
import { customerDashboard } from "./customer.js";
import { luckyWheel } from "./lucky-wheel.js";
export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  if (process.env.TRUST_PROXY)
    app.set(
      "trust proxy",
      process.env.TRUST_PROXY.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.set("X-Request-ID", req.requestId);
    const hostname = new URL(config.origin).hostname;
    if (
      req.hostname !== hostname &&
      !(
        config.production === false &&
        ["127.0.0.1", "localhost"].includes(req.hostname)
      )
    )
      return res.status(421).json({ error: "Sorğunun ünvanı etibarlı deyil." });
    next();
  });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:", "https:"],
          mediaSrc: ["'self'", "https:"],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameSrc: ["'self'"],
          frameAncestors: ["'self'"],
          formAction: ["'self'"],
          upgradeInsecureRequests: config.production ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      hsts: config.production ? undefined : false,
    }),
  );
  app.use(
    "/assets",
    express.static(path.join(frontendRoot, "assets"), {
      dotfiles: "deny",
      maxAge: 3600000,
      index: false,
    }),
  );
  app.use(
    "/admin/assets",
    express.static(path.join(frontendRoot, "admin/assets"), {
      dotfiles: "deny",
      maxAge: 0,
      index: false,
    }),
  );
  app.use(
    "/uploads",
    express.static(uploadsRoot, {
      dotfiles: "deny",
      maxAge: 86400000,
      index: false,
      setHeaders: (res) => res.set("X-Content-Type-Options", "nosniff"),
    }),
  );
  app.use(
    express.json({
      limit: "512kb",
      verify: (req, res, buf) => {
        if (req.originalUrl === "/api/payments/webhook") req.rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());
  app.use(identities);
  app.use(
    "/api",
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    rateLimit({
      windowMs: 60000,
      limit: 600,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: {
        error: "Sorğu limiti keçildi. Bir az sonra yenidən cəhd edin.",
      },
    }),
    csrf,
  );
  app.use("/api/auth", auth);
  app.use("/api/admin/integrations", integrations);
  app.use("/api/admin", admin);
  app.use("/api/customer", customerDashboard);
  app.use("/api/wheel", luckyWheel);
  app.use("/api", store);
  app.get("/api/health", async (req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  });
  app.use("/api", (req, res) =>
    res.status(404).json({ error: "API ünvanı tapılmadı." }),
  );
  app.use("/admin", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use(["/pages", "/admin/pages", "/frontend", "/backend"], (req, res) =>
    res.status(404).end(),
  );
  app.get("/admin/login", (req, res) =>
    req.admin
      ? res.redirect("/admin")
      : res.sendFile(path.join(frontendRoot, "admin/pages/login.html")),
  );
  app.get(/^\/admin(?:\/.*)?$/, (req, res) =>
    req.admin
      ? res.sendFile(path.join(frontendRoot, "admin/pages/index.html"))
      : res.redirect("/admin/login"),
  );
  app.get(
    ["/balance", "/profile", "/profil", "/bonuses", "/checkout", "/support"],
    (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!req.customer)
        return res.redirect(
          "/login?next=" + encodeURIComponent(req.originalUrl),
        );
      res.sendFile(path.join(frontendRoot, "pages/customer.html"));
    },
  );
  app.get(["/hesab", "/hesab.html"], (req, res) => {
    const tab = String(
      req.query.tab ||
        (Object.hasOwn(req.query, "checkout") ? "checkout" : "profile"),
    );
    const target =
      {
        balance: "/balance",
        bonus: "/bonuses",
        checkout: "/checkout",
        support: "/support",
        orders: "/profile?tab=orders",
        payments: "/profile?tab=payments",
        notifications: "/profile?tab=notifications",
      }[tab] || "/profile";
    res.redirect(301, target);
  });
  app.get("/daxil-ol", (req, res) => res.redirect(301, "/login"));
  app.get("/qeydiyyat", (req, res) => res.redirect(301, "/register"));
  app.get(["/sebet", "/sebet.html"], (req, res) => res.redirect(301, "/cart"));
  app.get("/cart", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.sendFile(path.join(frontendRoot, "pages/customer.html"));
  });
  app.get(["/login", "/register"], (req, res) =>
    res.sendFile(path.join(frontendRoot, "pages/customer.html")),
  );
  const html = new Map([
    ["/", "index.html"],
    ...[
      "index",
      "endirimler",
      "populyar",
      "kateqoriya",
      "xeberler",
      "melumat",
    ].map((n) => ["/" + n + ".html", n + ".html"]),
  ]);
  for (const name of [
    "endirimler",
    "populyar",
    "kateqoriya",
    "xeberler",
    "melumat",
  ])
    html.set("/" + name, name + ".html");
  app.use(async (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method) || !html.has(req.path))
      return next();
    const settings = await getConfig("settings");
    if (settings.maintenance && !req.admin)
      return res
        .status(503)
        .set("Retry-After", "3600")
        .sendFile(path.join(frontendRoot, "pages/maintenance.html"));
    res.sendFile(path.join(frontendRoot, "pages", html.get(req.path)));
  });
  app.use((req, res) =>
    res
      .status(404)
      .type("html")
      .send(
        '<!doctype html><html lang="az"><meta charset="utf-8"><title>Səhifə tapılmadı</title><h1>Səhifə tapılmadı</h1><a href="/">Ana səhifə</a></html>',
      ),
  );
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    let status = error.status || 500,
      message = error.status
        ? error.message
        : "Sorğu tamamlanmadı. Bir az sonra yenidən cəhd edin.";
    if (error.code === "23505") {
      status = 409;
      message = "Bu qeyd artıq mövcuddur.";
    }
    if (["23503", "22P02", "23514"].includes(error.code)) {
      status = 422;
      message = "Məlumatın formatı və ya əlaqəli qeyd etibarlı deyil.";
    }
    if (error.code === "LIMIT_FILE_SIZE") {
      status = 413;
      message = "Şəkil maksimum 8 MB ola bilər.";
    }
    if (status >= 500)
      console.error(
        JSON.stringify({
          requestId: req.requestId,
          code: error.code || "internal",
          route: req.path,
        }),
      );
    res.status(status).json({ error: message, requestId: req.requestId });
  });
  return app;
}
