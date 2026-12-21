import { Router, json, static as serveStatic } from "express";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import fs from "node:fs/promises";
import path from "node:path";
import { config, uploadsRoot } from "./config.js";
import { admin } from "./admin.js";
import { auth } from "./auth.js";
import { integrations } from "./integrations.js";
import { store } from "./storefront.js";
import { legal } from "./legal.js";
import { moduleMap } from "./modules.js";
import { adminMfaGuard, adminMfaState, csrf, identities } from "./security.js";
import { recordAdminSecurityEvent } from "./admin-security.js";

const legacyHost = /^(?:admin|panel|dashboard|staff|login)\.digione\.az$/;
const adminPath = /^\/(?:admin|ui|api\/(?:admin|auth\/admin))(?:\/|$)/i;
const adminApi = /^\/api\/(?:admin|auth\/admin)(?:\/|$)/i;
const sharedApi = /^\/(?:auth\/csrf|branding|legal\/(?:cookies|company|documents(?:\/[a-z0-9-]+(?:\/(?:versions|pdf|attachment))?)?))\/?$/i;
const development = process.env.NODE_ENV !== "production";
const loopback = new Set(["localhost", "127.0.0.1", "::1"]);
const notFound = (res) => res.status(404).send("Səhifə tapılmadı.");
export function adminHostBoundary(req, res, next) {
  const authority = (req.get("host") || "").toLowerCase();
  const hostname = authority.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  req.adminSite = !!config.adminHostname &&
    (authority === config.adminHostname || authority === config.adminHostname + ":443");
  if (req.adminSite) {
    if (!req.secure) return notFound(res);
    req.adminAllowed = true;
    return next();
  }
  req.adminAllowed = config.sandbox || (!config.adminHostname && development && loopback.has(hostname));
  if (legacyHost.test(hostname) || (!req.adminAllowed && adminPath.test(req.path)))
    return notFound(res);
  // The separate operator portal keeps its existing host. Its old alias on the shop is disabled.
  if (!req.adminAllowed && /^\/support-admin(?:\/|$)/i.test(req.path) &&
      (config.supportOrigin === config.origin || hostname !== new URL(config.supportOrigin).hostname))
    return notFound(res);
  next();
}

export function apiLimit() {
  return rateLimit({
    windowMs: 60000,
    limit: 600,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Sorğu limiti keçildi. Bir az sonra yenidən cəhd edin." },
  });
}

const escapeAttribute = (value) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
export function adminSiteRouter() {
  const router = Router();
  const options = { dotfiles: "deny", index: false, redirect: false, cacheControl: false };
  const serveUi = serveStatic(path.join(config.adminFrontendDir, "assets"), options);
  const serveShared = serveStatic(path.join(config.adminFrontendDir, "shared"), options);
  const serveUploads = serveStatic(uploadsRoot, options);
  router.use((req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    const origin = req.get("origin");
    if ((origin && origin !== "https://" + config.adminHostname) || req.method === "OPTIONS")
      return notFound(res);
    next();
  });
  router.use("/ui", serveUi);
  router.use("/assets", serveShared);
  router.use("/api", (req, res, next) => {
    if (!adminApi.test("/api" + req.path) && !sharedApi.test(req.path))
      return notFound(res);
    next();
  }, apiLimit(), json({ limit: "512kb" }), cookieParser(), identities, csrf);
  router.use("/api", (req, res, next) => {
    if (req.path === "/branding" && ["GET", "HEAD"].includes(req.method))
      return store(req, res, next);
    next();
  });
  router.use("/api/auth", auth);
  router.use("/api/legal", legal);
  router.use("/api/admin", adminMfaGuard);
  router.use("/api/admin/integrations", integrations);
  router.use("/api/admin", admin);
  router.use("/api", (_req, res) => notFound(res));
  router.use("/uploads", cookieParser(), identities, (req, res, next) =>
    req.admin && !adminMfaState(req.admin) ? next() : notFound(res),
  serveUploads);
  router.get("/robots.txt", (_req, res) => res.type("text/plain").send("User-agent: *\nDisallow: /\n"));
  router.use(cookieParser(), identities);
  async function page(res, name) {
    const template = await fs.readFile(path.join(config.adminFrontendDir, "pages", name + ".html"), "utf8");
    return res.type("html").send(template
      .replace("<html ", `<html data-admin-site data-store-origin="${escapeAttribute(config.origin)}" `)
      .replaceAll('href="/admin"', 'href="/"'));
  }
  router.get("/login", (req, res) =>
    req.admin && adminMfaState(req.admin) !== "login"
      ? res.redirect(adminMfaState(req.admin) === "enroll" ? "/mfa-enroll" : "/")
      : page(res, "login"),
  );
  router.get("/mfa-enroll", (req, res) =>
    req.admin ? page(res, "mfa-enroll") : res.redirect("/login"),
  );
  router.get(/.*/, (req, res) => {
    const section = req.path.split("/")[1];
    if (section && section !== "staff" && !moduleMap.has(section)) return notFound(res);
    void recordAdminSecurityEvent(req, "page_view", "viewed");
    const state = adminMfaState(req.admin);
    return req.admin && !state ? page(res, "index") : res.redirect(state === "enroll" ? "/mfa-enroll" : "/login");
  });
  router.use((_req, res) => notFound(res));
  return router;
}
