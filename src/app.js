import { legal } from "./legal.js";
import { customerLegalGate } from "./legal-core.js";
import { unsubscribe } from "./mail-worker.js";
import express from "express";
import compression from "compression";
import { renderSeo, categorySlug, sitemap, robots } from "./seo.js";
import { observeRequest } from "./operations.js";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import crypto from "node:crypto";
import path from "node:path";
import { config, frontendRoot, uploadsRoot, trustedOrigins } from "./config.js";
import fs from "node:fs/promises";
import { cors } from "./cors.js";
import { pool, HttpError } from "./db.js";
import {
  identities,
  csrf,
  getConfig,
  adminMfaState,
  adminMfaGuard,
} from "./security.js";
import { auth } from "./auth.js";
import { admin } from "./admin.js";
import { store, publicData, resolveCatalogRoute } from "./storefront.js";
import { fpayReturn, fpayWebhook } from "./fpay-orders.js";
import { epointCallback } from "./epoint-orders.js";
import { integrations } from "./integrations.js";
import { customerDashboard } from "./customer.js";
import { luckyWheel } from "./lucky-wheel.js";
import { rewards } from "./rewards.js";
import { support, chat } from "./support.js";
import { streamer } from "./streamer.js";
import {maintenancePublic,maintenanceGuard,maintenancePolicy} from './developer-access.js';
import { recordAdminSecurityEvent, trustedProxy, trustedProxyAddresses } from "./admin-security.js";
import { adminHostBoundary, adminSiteRouter, apiLimit } from "./admin-site.js";
export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(observeRequest);
  app.use((req, res, next) => {
    res.locals.cspNonce = crypto.randomBytes(18).toString("base64");
    if (
      /^\/(?:api|admin|support-admin|streamer|widget|profile|profil|balance|bonuses|cart|checkout|favorites|support|login|register|forgot-password|reset-password)(?:\/|$)/.test(
        req.path,
      )
    )
      res.set("X-Robots-Tag", "noindex, nofollow");
    next();
  });
  const trustedProxies = trustedProxyAddresses();
  if (trustedProxies.length)
    app.set("trust proxy", (address, index) => trustedProxy(address, index, trustedProxies));
  app.use(adminHostBoundary);
  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.set("X-Request-ID", req.requestId);
    if (req.adminSite) return next();
    const hostnames = [...trustedOrigins()].map(
      (origin) => new URL(origin).hostname,
    );
    if (
      !hostnames.includes(req.hostname) &&
      !(
        config.production === false &&
        ["127.0.0.1", "localhost"].includes(req.hostname)
      )
    )
      return res.status(421).json({ error: "Sorğunun ünvanı etibarlı deyil." });
    next();
  });
  app.use((req, res, next) => req.adminSite ? next() : cors(req, res, next));
  app.use((req, res, next) => {
    if (req.adminSite) return next();
    const isolated =
      config.supportOrigin !== config.origin &&
      config.supportOrigin !== config.apiOrigin &&
      req.hostname === new URL(config.supportOrigin).hostname;
    if (
      isolated &&
      !/^\/(?:$|login\/?$|support-admin(?:\/|$)|support-assets(?:\/|$)|assets(?:\/|$))/.test(
        req.path,
      )
    )
      return res.status(404).send("Səhifə tapılmadı.");
    next();
  });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            config.apiOrigin,
            (req, res) => `'nonce-${res.locals.cspNonce}'`,
          ],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:", "https:"],
          mediaSrc: ["'self'", "https:"],
          connectSrc: [
            "'self'",
            config.apiOrigin,
            config.apiOrigin.replace(/^http/, "ws"),
          ],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameSrc: ["'self'", "https://epoint.az"],
          frameAncestors: ["'self'"],
          formAction: ["'self'"],
          upgradeInsecureRequests: config.production ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: "same-site" },
      hsts: config.production ? undefined : false,
    }),
  );
  const privateAdmin = adminSiteRouter();
  app.use((req, res, next) => req.adminSite ? privateAdmin(req, res, next) : next());
  app.use(
    compression({
      threshold: 1024,
      filter: (req, res) =>
        req.method === "GET" &&
        /^\/(?:$|assets\/|product\/|category\/|kateqoriya|endirimler|populyar|siralama|xeberler|melumat|haqqimizda|sitemap\.xml|robots\.txt|api\/(?:public$|storefront-data\.js$))/.test(
          req.originalUrl.split("?")[0],
        ) &&
        compression.filter(req, res),
    }),
  );
  app.use(
    "/assets",
    express.static(path.join(frontendRoot, "assets"), {
      dotfiles: "deny",
      maxAge: 3600000,
      index: false,
      setHeaders: (res) => {
        if (/^[a-f0-9]{12,64}$/.test(String(res.req.query.v || "")))
          res.set("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
  );
  app.use(
    "/streamer-assets",
    express.static(path.join(frontendRoot, "streamer/assets"), {
      index: false,
      maxAge: 0,
    }),
  );
  app.use(
    ["/admin/assets", "/ui"],
    express.static(path.join(frontendRoot, "admin/assets"), {
      dotfiles: "deny",
      maxAge: 0,
      index: false,
    }),
  );
  app.use(
    "/support-assets",
    express.static(path.join(frontendRoot, "support/assets"), {
      dotfiles: "deny",
      index: false,
      maxAge: 0,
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
  app.get("/api/health/live", (req, res) =>
    res.set("Cache-Control", "no-store").json({ ok: true }),
  );
  app.use(identities);
  app.use((req, res, next) => {
    if (req.method === "GET" && /^\/admin(?:\/.*)?$/.test(req.path) && !req.path.startsWith("/admin/assets/"))
      void recordAdminSecurityEvent(req, "page_view", "viewed");
    next();
  });
  app.use(
    "/api",
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    },
    apiLimit(),
  );
  // Public opt-out uses a per-message signature and never relies on cookies.
  app.route("/api/mail/unsubscribe/:id/:token").get(unsubscribe).post(unsubscribe);
  // Signed server callbacks must also work during storefront maintenance.
  app.get("/api/payments/fpay/result/:key", fpayWebhook);
  app.get("/api/payments/fpay/return/:key", fpayReturn);
  app.post("/api/payments/epoint/result",
    express.urlencoded({ extended: false, limit: "96kb", parameterLimit: 10 }),
    epointCallback);
  app.use("/api", csrf);
  app.use('/api/maintenance',maintenancePublic);
  app.use(maintenanceGuard((req,res)=>sendPage(res,'pages/maintenance.html')));
  app.get('/maintenance',async(req,res)=>{
    const policy=await maintenancePolicy(req.ip);
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'});
    if(!policy.allowed)res.status(503).set('Retry-After','60');
    return sendPage(res,'pages/maintenance.html');
  });
  app.use("/api/auth", auth);
  app.use("/api/legal", legal);
  app.use(customerLegalGate);
  app.use("/api/streamer", streamer);
  app.use("/api/admin", adminMfaGuard);
  app.use("/api/admin/integrations", integrations);
  app.use("/api/admin", admin);
  app.use("/api/customer", customerDashboard);
  app.use("/api/wheel", luckyWheel);
  app.use("/api/rewards", rewards);
  app.get(["/rewards","/rewards/wheel"],(req,res)=>sendPage(res,"pages/rewards.html"));
  app.use("/api/support", support);
  app.use("/api/chat", chat);
  app.use("/api", store);
  app.get(["/api/health", "/api/health/ready"], async (req, res) => {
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
  async function sendPage(res, file, product = null) {
    if (!res.get("Cache-Control"))
      res.set("Cache-Control", "no-cache, max-age=0, must-revalidate");
    let target = path.join(frontendRoot, file);
    if (file === "pages/index.html") {
      try {
        await fs.access(target);
      } catch {
        target = path.join(frontendRoot, "index.html");
      }
    }
    let html = (await fs.readFile(target, "utf8")).replaceAll(
      /https:\/\/api\.(?:digione\.az|buykon\.com)\/api\/storefront-data\.js/g,
      new URL("/api/storefront-data.js", config.apiOrigin).href,
    );
    if (product) {
      const esc = (v) =>
        String(v || "").replace(
          /[&<>"']/g,
          (c) =>
            ({
              "&": "&amp;",
              "<": "&lt;",
              ">": "&gt;",
              '"': "&quot;",
              "'": "&#39;",
            })[c],
        );
      html = html
        .replace(
          "Məhsul · Digione",
          esc(product.seoTitle || product.familyName || product.name) +
            " · Digione",
        )
        .replace(
          "Digione məhsulu: variantlar, region və çatdırılma şərtləri.",
          esc(product.seoDescription || product.description || product.name),
        );
      html = html.replace(
        "</head>",
        '<link rel="canonical" href="' +
          esc(
            new URL(new URL(product.url, config.origin).pathname, config.origin)
              .href,
          ) +
          '"></head>',
      );
    }
    const data = await publicData();
    const req = res.req;
    const privatePage = req.hostname !== new URL(config.origin).hostname;
    html = renderSeo(html, req.originalUrl, data, {
      product: res.statusCode < 400 ? product : null,
      nonce: res.locals.cspNonce,
      privatePage: privatePage || res.statusCode >= 400,
      status: res.statusCode,
    });
    return res.type("html").send(html);
  }
  app.get("/robots.txt", (req, res) =>
    res
      .type("text/plain")
      .send(
        req.hostname === new URL(config.origin).hostname
          ? robots()
          : "User-agent: *\nDisallow: /\n",
      ),
  );
  app.get("/sitemap.xml", async (req, res) =>
    res.type("application/xml").send(sitemap(await publicData())),
  );
  app.get(/^\/(?:category|product)\/.+$/,async(req,res)=>{
    const route=await resolveCatalogRoute(req.path,req.query);
    if(!route)return res.status(404).send('Səhifə tapılmadı.');
    const target=new URL(route.url,config.origin);
    if(req.path!==target.pathname||String(req.query.variant||'')!==String(target.searchParams.get('variant')||''))
      return res.redirect(301,target.pathname+target.search);
    return sendPage(res,route.type==='product'?'pages/product.html':'pages/kateqoriya.html',route.type==='product'?route.item:null);
  });
  app.get(['/kateqoriya','/kateqoriya.html'],async(req,res,next)=>{
    if(!req.query.category&&!req.query.sub)return next();
    const route=await resolveCatalogRoute(req.path,req.query);
    return route?res.redirect(301,route.url):res.status(404).send('Kateqoriya tapılmadı.');
  });
  app.get(/^\/legal(?:\/[a-z0-9-]+)?\/?$/, (req, res) =>
    sendPage(res, "pages/legal.html"),
  );
  app.get(["/haqqimizda.html", "/melumat/topic=about"], (req, res) =>
    res.redirect(301, "/haqqimizda"),
  );
  app.get(/^\/haqqimizda\/$/, (req, res) => res.redirect(301, "/haqqimizda"));
  app.get(["/melumat", "/melumat.html"], (req, res, next) => {
    const topic = req.query.topic;
    if (!topic || topic === "about") return res.redirect(301, "/haqqimizda");
    if (topic !== "terms" && topic !== "privacy") return next();
    return res.redirect(301, "/melumat/topic=" + topic);
  });
  app.get(/^\/melumat\/topic=(terms|privacy)\/?$/, (req, res) => {
    const topic = req.params[0];
    const canonical = "/melumat/topic=" + topic;
    if (req.path !== canonical) return res.redirect(301, canonical);
    return sendPage(res, `pages/legal-${topic}.html`);
  });
  app.get("/streamer-connect", (req, res) =>
    sendPage(res, "streamer/connect.html"),
  );
  app.get(/^\/streamer(?:\/.*)?$/, (req, res) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    return sendPage(
      res,
      /^\/streamer\/widget\/[a-f0-9]{64}$/.test(req.path)
        ? "streamer/widget.html"
        : "streamer/index.html",
    );
  });
  app.use((req, res, next) => {
    if (
      config.streamerOrigin === config.origin ||
      req.hostname !== new URL(config.streamerOrigin).hostname
    )
      return next();
    if (!["GET", "HEAD"].includes(req.method)) return res.status(404).end();
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    if (/^\/widget\/[a-f0-9]{64}$/.test(req.path))
      return sendPage(res, "streamer/widget.html");
    if (
      /^\/(?:$|login$|register$|forgot-password$|reset-password$|verify-email$|resend-verification$|dashboard$|widgets(?:\/.*)?$|my-widgets$|profile$|contracts$|guide$|notifications$|settings$|support$)/.test(
        req.path,
      )
    )
      return sendPage(res, "streamer/index.html");
    return res.status(404).end();
  });
  app.get(["/support-admin", "/support-admin/login"], (req, res) => {
    res.set("Cache-Control", "no-store");
    return sendPage(
      res,
      req.path.endsWith("/login") ? "support/login.html" : "support/index.html",
    );
  });
  app.get("/", (req, res, next) =>
    config.supportOrigin !== config.origin &&
    req.hostname === new URL(config.supportOrigin).hostname
      ? sendPage(res, "support/index.html")
      : next(),
  );
  app.get("/login", (req, res, next) =>
    config.supportOrigin !== config.origin &&
    req.hostname === new URL(config.supportOrigin).hostname
      ? sendPage(res, "support/login.html")
      : next(),
  );
  app.get("/", (req, res, next) =>
    config.apiOrigin !== config.origin &&
    req.hostname === new URL(config.apiOrigin).hostname
      ? res.json({ service: "Digione API", health: "/api/health" })
      : next(),
  );
  app.use(["/pages", "/admin/pages", "/frontend", "/backend"], (req, res) =>
    res.status(404).end(),
  );
  app.get("/admin/login", (req, res) =>
    req.admin && adminMfaState(req.admin) !== "login"
      ? res.redirect(
          adminMfaState(req.admin) === "enroll"
            ? "/admin/mfa-enroll"
            : "/admin",
        )
      : sendPage(res, "admin/pages/login.html"),
  );
  app.get("/admin/mfa-enroll", (req, res) =>
    req.admin
      ? sendPage(res, "admin/pages/mfa-enroll.html")
      : res.redirect("/admin/login"),
  );
  app.get(/^\/admin(?:\/.*)?$/, (req, res) =>
    req.admin && !adminMfaState(req.admin)
      ? sendPage(res, "admin/pages/index.html")
      : res.redirect(
          adminMfaState(req.admin) === "enroll"
            ? "/admin/mfa-enroll"
            : "/admin/login",
        ),
  );
  app.get(
    ["/balance", "/profile", "/profil", "/bonuses", "/checkout"],
    (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!req.customer)
        return res.redirect(
          "/login?next=" + encodeURIComponent(req.originalUrl),
        );
      return sendPage(res, "pages/customer.html");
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
  app.get(["/cart", "/support"], (req, res) => {
    res.set("Cache-Control", "no-store");
    return sendPage(res, "pages/customer.html");
  });
  app.get(
    [
      "/login",
      "/register",
      "/forgot-password",
      "/reset-password",
      "/favorites",
    ],
    (req, res) => sendPage(res, "pages/customer.html"),
  );
  const html = new Map([
    ["/", "index.html"],
    ["/siralama", "siralama.html"],
    ["/haqqimizda", "haqqimizda.html"],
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
    if (settings.maintenance && !req.developerMaintenance?.allowed)
      return sendPage(
        res.status(503).set("Retry-After", "3600"),
        "pages/maintenance.html",
      );
    return sendPage(res, "pages/" + html.get(req.path));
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
          route: req.path.replace(/[a-f0-9]{64}/gi, ":token"),
        }),
      );
    res.status(status).json({
      error: message,
      requestId: req.requestId,
      ...(error.code === "LEGAL_ACCEPTANCE_REQUIRED"
        ? { code: error.code, requirements: error.requirements }
        : {}),
    });
  });
  return app;
}
