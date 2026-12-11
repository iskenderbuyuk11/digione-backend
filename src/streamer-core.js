import { pendingLegal, legalError } from "./legal-core.js";
import { z } from "zod";
import { pool, fail } from "./db.js";
import { config, uploadUrl } from "./config.js";
import { hash, random } from "./security.js";
import { discountPrice, cents } from "./commerce.js";
import { sendMail } from "./mail.js";

export const widgetTypes = [
  {
    id: "sponsor",
    name: "Digione Animated Sponsor",
    description: "İki emblem, sinxron 3D keçidlər və premium sarı işıq əksi.",
    width: 600,
    height: 180,
  },
  {
    id: "logo",
    name: "Digione Animated Logo",
    description: "İşıq əksi ilə zərif brend imzası.",
    width: 400,
    height: 150,
  },
  {
    id: "banner",
    name: "Dynamic Advertising Banner",
    description: "Hər keçiddə yeni bir kəşf.",
    width: 800,
    height: 200,
  },
  {
    id: "products",
    name: "Product Showcase",
    description: "Mağazadan canlı məhsullar və qiymətlər.",
    width: 800,
    height: 200,
  },
  {
    id: "qr",
    name: "QR Code Advertisement",
    description: "Bir skanla DIGIONE mağazasına keçid.",
    width: 300,
    height: 300,
  },
  {
    id: "lower-third",
    name: "Animated Lower Third",
    description: "Yayımınızın aşağı hissəsi üçün reklam zolağı.",
    width: 800,
    height: 200,
  },
  {
    id: "offers",
    name: "Special Offers",
    description: "Yalnız hazırda aktiv olan endirimlər.",
    width: 800,
    height: 200,
  },
  {
    id: "badge",
    name: "Minimal Sponsor Badge",
    description: "Yayımın istənilən küncü üçün kompakt imza.",
    width: 400,
    height: 150,
  },
];
export const defaultTexts = [
  "Rəqəmsal dünyanın ünvanı",
  "PUBG Mobile UC",
  "Steam hədiyyə kartları",
  "PlayStation məhsulları",
  "Süni intellekt xidmətləri",
  "Xüsusi endirimləri kəşf et",
  "digione.az",
];
export const widgetConfig = z
  .object({
    width: z.number().int().min(200).max(3840).default(800),
    height: z.number().int().min(80).max(3840).default(200),
    fontSize: z.number().int().min(12).max(80).default(24),
    speed: z.number().min(0.5).max(3).default(1),
    animation: z.enum(["slide", "fade", "mask", "none"]).default("slide"),
    duration: z.number().min(3).max(120).default(10),
    interval: z.number().min(0).max(3600).default(20),
    opacity: z.number().min(0).max(1).default(0.85),
    radius: z.number().int().min(0).max(100).default(24),
    orientation: z.enum(["horizontal", "vertical"]).default("horizontal"),
    theme: z.enum(["dark", "light"]).default("dark"),
    productIds: z.array(z.string().min(1).max(100)).max(30).default([]),
    sound: z.boolean().default(false),
  })
  .strict();
const defaultsSchema = widgetConfig.partial();
export const sponsorWidgetConfig = widgetConfig.extend({
  width: z.number().int().min(200).max(3840).default(600),
  height: z.number().int().min(80).max(3840).default(180),
  fontSize: z.number().int().min(12).max(80).default(64),
  interval: z.number().min(0).max(3600).default(0),
  opacity: z.number().min(0).max(1).default(0),
  animation: z.enum(["slide", "fade", "mask", "none"]).default("none"),
  sound: z.literal(false).default(false),
  sponsor: z
    .object({
      imageSize: z.number().int().min(24).max(320).default(116),
      textSize: z.number().int().min(16).max(160).default(64),
      imageDuration: z.number().min(0.5).max(30).default(2),
      textDuration: z.number().min(0.5).max(30).default(3),
      lightIntensity: z.number().min(0).max(1).default(0.55),
    })
    .strict()
    .default({
      imageSize: 116,
      textSize: 64,
      imageDuration: 2,
      textDuration: 3,
      lightIntensity: 0.55,
    }),
});
export const widgetConfigFor = (type) =>
  type === "sponsor" ? sponsorWidgetConfig : widgetConfig;
export const contentSchema = z
  .object({
    texts: z
      .array(z.string().trim().min(1).max(150))
      .max(20)
      .default(defaultTexts),
    productIds: z.array(z.string().min(1).max(100)).max(30).default([]),
    campaignImage: z
      .string()
      .max(1000)
      .refine(
        (v) =>
          !v ||
          /^https:\/\//.test(v) ||
          /^\/(?:uploads|assets)\/[a-zA-Z0-9_./-]+$/.test(v),
      )
      .default(""),
    campaignTitle: z.string().trim().max(150).default(""),
    defaults: defaultsSchema.default({}),
  })
  .strict();
export const sponsorContentSchema = contentSchema.extend({
  defaults: sponsorWidgetConfig.partial().default({}),
});
export const contentSchemaFor = (type) =>
  type === "sponsor" ? sponsorContentSchema : contentSchema;
export function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success)
    fail(
      422,
      "Məlumatları yoxlayın. Şifrə ən azı 14 simvol, istifadəçi adı 3–30 kiçik latın hərfi, rəqəm və ya alt xətdən ibarət olmalıdır.",
    );
  return result.data;
}
export const cookieOptions = {
  httpOnly: true,
  secure: config.production,
  sameSite: "lax",
  path: "/",
};
export async function streamerSession(req, res, next) {
  const token = req.cookies.dg_streamer;
  if (/^[a-f0-9]{64}$/.test(token || ""))
    req.streamer = (
      await pool.query(
        "SELECT s.id,s.customer_id,s.first_name,s.last_name,s.email,s.phone,s.platform,s.username,s.email_verified_at,s.partnership_approved,s.created_at,c.avatar FROM streamer_sessions ss JOIN streamers s ON s.id=ss.streamer_id JOIN customers c ON c.id=s.customer_id WHERE ss.token_hash=$1 AND ss.expires_at>now() AND s.active AND c.active",
        [hash(token)],
      )
    ).rows[0];
  next();
}
export async function streamerOnly(req, res, next) {
  if (!req.streamer)
    return res.status(401).json({ error: "Yayımçı hesabına daxil olun." });
  if (!req.streamer.email_verified_at)
    return res.status(403).json({ error: "E-poçt ünvanınızı təsdiqləyin." });
  const missing = await pendingLegal({ type: "streamer", id: req.streamer.id });
  if (missing.length)
    throw legalError("Yenilənmiş yayımçı müqavilələrini təsdiqləyin.", missing);
  next();
}
export async function newSession(client, res, id, remember) {
  const token = random(),
    days = remember ? 14 : 1;
  await client.query(
    "INSERT INTO streamer_sessions(token_hash,streamer_id,expires_at) VALUES($1,$2,now()+$3*interval '1 day')",
    [hash(token), id, days],
  );
  res.cookie("dg_streamer", token, {
    ...cookieOptions,
    ...(remember ? { maxAge: days * 86400000 } : {}),
  });
}
export const activity = (client, id, message) =>
  client.query(
    "INSERT INTO streamer_activity(streamer_id,message) VALUES($1,$2)",
    [id, message],
  );
export function streamerUrl(path = "/") {
  return new URL(
    (config.streamerOrigin === config.origin ? "/streamer" : "") + path,
    config.streamerOrigin,
  ).href;
}
const esc = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export async function streamerMail(
  email,
  title,
  message,
  link,
  privateBody = false,
) {
  const target = link || streamerUrl("/login");
  return sendMail(
    email,
    "Digione Streamer — " + title,
    message + "\n" + target,
    {
      privateBody,
      html: `<!doctype html><html lang="az"><body style="margin:0;background:#f5f5f2;font-family:Arial,sans-serif;color:#191919"><table role="presentation" style="width:100%;padding:40px 16px"><tr><td align="center"><table role="presentation" style="max-width:560px;width:100%;padding:40px;background:white;border-radius:24px;border:1px solid #e8e8e3"><tr><td><p style="font-size:26px;font-weight:bold">digione <span style="font-size:11px;letter-spacing:3px;color:#927100">STREAMER</span></p><h1 style="font-size:28px">${esc(title)}</h1><p style="line-height:1.8;color:#666">${esc(message)}</p><a href="${esc(target)}" style="display:inline-block;padding:16px 24px;background:#f6cf32;color:#151515;border-radius:12px;text-decoration:none;font-weight:bold">${privateBody ? "Davam et" : "Panelə keç"}</a><p style="margin-top:36px;font-size:12px;color:#888">${esc(new URL(config.origin).hostname)} · Digione Streamer<br>Bu əməliyyatı siz etməmisinizsə, dəstəyə müraciət edin.</p></td></tr></table></td></tr></table></body></html>`,
    },
  );
}
export async function issueToken(id, purpose) {
  const token = random();
  await pool.query(
    "INSERT INTO streamer_tokens(token_hash,streamer_id,purpose,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 minute')",
    [hash(token), id, purpose, purpose === "verify" ? 1440 : 15],
  );
  const link = new URL(
    streamerUrl(purpose === "verify" ? "/verify-email" : "/reset-password"),
  );
  link.hash = "token=" + token;
  return { token, link: link.href };
}
let catalogCache, catalogPending;
export function clearCatalogCache() {
  catalogCache = null;
}
export async function streamerCatalog() {
  if (catalogCache && catalogCache.until > Date.now())
    return catalogCache.items;
  if (!catalogPending)
    catalogPending = loadCatalog().finally(() => {
      catalogPending = null;
    });
  return catalogPending;
}
async function loadCatalog() {
  const rows = (
    await pool.query(
      "SELECT collection,id,data FROM entities WHERE collection IN ('products','categories') AND deleted_at IS NULL",
    )
  ).rows;
  const categories = new Map(
    rows
      .filter((r) => r.collection === "categories")
      .map((r) => [r.id, r.data]),
  );
  function visible(id) {
    const seen = new Set();
    while (id) {
      const c = categories.get(id);
      if (!c || c.active === false || seen.has(id)) return false;
      seen.add(id);
      id = c.parentId;
    }
    return seen.size > 0;
  }
  const products = rows.filter(
    (r) =>
      r.collection === "products" &&
      r.data.active !== false &&
      !r.data.isSample &&
      visible(r.data.categoryId),
  );
  const items = await Promise.all(
    products.map(async (r) => {
      const price = await discountPrice({ ...r.data, id: r.id }),
        oldPrice = cents(r.data.oldPrice || r.data.price);
      const raw = r.data.image || "";
      const upload = uploadUrl(raw);
      const image = raw.startsWith("/uploads/") || raw !== upload
        ? upload
        : raw.startsWith("assets/")
          ? "/" + raw
          : /^(?:https:\/\/|\/assets\/)/.test(raw)
            ? raw
            : /^[a-z0-9-]+$/.test(raw)
              ? "/assets/images/hero/" + raw + "-960.webp"
              : "";
      return {
        id: r.id,
        name: String(r.data.name || ""),
        image,
        price,
        oldPrice: Math.max(price, oldPrice),
        discount:
          oldPrice > price ? Math.round((1 - price / oldPrice) * 100) : 0,
      };
    }),
  );
  catalogCache = { until: Date.now() + 3000, items };
  return items;
}
export async function publicWidget(token) {
  if (!/^[a-f0-9]{64}$/.test(token || "")) return null;
  const row = (
    await pool.query(
      "SELECT w.type_id,w.config,t.content,s.partnership_approved FROM streamer_widgets w JOIN streamers s ON s.id=w.streamer_id JOIN customers c ON c.id=s.customer_id JOIN streamer_widget_types t ON t.id=w.type_id WHERE w.token=$1 AND w.active AND t.enabled AND s.active AND s.email_verified_at IS NOT NULL AND c.active",
      [token],
    )
  ).rows[0];
  if (!row) return null;
  const type = widgetTypes.find((t) => t.id === row.type_id),
    content = parse(contentSchemaFor(row.type_id), row.content);
  const settings = parse(widgetConfigFor(row.type_id), {
    ...content.defaults,
    ...row.config,
  });
  const selected = settings.productIds.length
    ? settings.productIds
    : content.productIds;
  const products = ["products", "offers"].includes(type.id)
    ? (await streamerCatalog()).filter(
        (p) =>
          (!selected.length || selected.includes(p.id)) &&
          (type.id !== "offers" || p.discount > 0),
      )
    : [];
  return {
    type: type.id,
    config: settings,
    texts: (content.texts.length ? content.texts : defaultTexts).map((line) =>
      line === "buykon.com" ? "digione.az" : line,
    ),
    products,
    partnershipApproved: row.partnership_approved,
    campaignImage: uploadUrl(content.campaignImage),
    campaignTitle: content.campaignTitle,
    site: config.origin,
  };
}
