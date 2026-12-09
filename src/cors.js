import { trustedOrigins } from "./config.js";

export function cors(req, res, next) {
  if (!/^\/(api|uploads)(?:\/|$)/.test(req.path)) return next();
  const origin = req.get("Origin"),
    allowed = origin && trustedOrigins().has(origin);
  res.vary("Origin");
  if (allowed) {
    res.set({
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods":
        "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-CSRF-Token",
      "Access-Control-Max-Age": "600",
    });
  }
  if (req.method === "OPTIONS")
    return allowed
      ? res.status(204).end()
      : res.status(403).json({ error: "Sorğunun mənbəyi etibarlı deyil." });
  next();
}
