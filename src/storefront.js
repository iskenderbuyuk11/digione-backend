import { mountTopups } from "./wallet-topups.js";
import {
  cartIdentity,
  selectVariant,
  productSlug,
  productFamily,
  productUrl,
} from "./catalog-core.js";
import { Router } from "express";
import crypto from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { pool, transaction, notification, fail, audit } from "./db.js";
import { walletHistory } from "./wallet.js";
import { receiptData, receiptPdf } from "./mail-receipt.js";
import { config, uploadsRoot, uploadUrl } from "./config.js";
import fs from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import sharp from "sharp";
import {
  getConfig,
  customerOnly,
  hash,
  hmac,
  equal,
} from "./security.js";
import {
  effective,
  discountPrice,
  balance,
  createOrder,
  quoteOrder,
  orderDetails,
  confirmPayment,
  fulfill,
  createSandboxPayment,
  sandboxPaymentDetails,
} from "./commerce.js";
import { mailReady } from "./mail.js";
import { requestNewsletterConfirmation } from "./newsletter.js";
import { events, changed, contentVersion } from "./events.js";
import { lookupPubg, pubgLookupReady, pubgIdRequired } from "./pubg.js";
import { loyaltyFor, loyaltyProgress } from "./loyalty.js";
import { extensionPolicy } from "./commerce-extensions.js";
import {activeOffers,offerPrice} from "./upsell.js";
import { googleReady } from "./google-auth.js";
import { epointWidgetAvailable } from "./epoint.js";
import { loginMethods } from "./game-profiles.js";
import { categoryAccountGame, gameNames } from "./game-catalog.js";
import { startFpay } from "./fpay-orders.js";
import { startEpoint } from "./epoint-orders.js";
import { demoAvailable, demoQuote, createDemoOrder } from "./demo-checkout.js";
import { categorySlug, renderSeo, sitemap, robots } from "./seo.js";
import { catalogPaths, legacyCategorySlug } from './catalog-urls.js';
export const store = Router();
const leaderboardLimit = rateLimit({ windowMs: 60000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false });
store.get("/leaderboard", leaderboardLimit, async (req, res) => {
  const period = req.query.period ?? "month";
  if (!["month", "all"].includes(period)) fail(422, "Invalid leaderboard period.");
  const limit = req.query.limit === "30" ? 30 : 5;
  const policy = await getConfig("bonus");
  const { rows } = await pool.query(`
    WITH leaders AS (
    SELECT c.id,c.name,c.avatar,c.public_id,sum(o.total_cents) AS total_cents,count(*) AS purchases
    FROM orders o JOIN customers c ON c.id=o.customer_id
    WHERE c.active AND c.leaderboard_visible AND o.currency='AZN'
      AND o.status='completed' AND o.payment_status='paid' AND o.total_cents>0
      AND o.completed_at IS NOT NULL AND o.completed_at<=now()
      AND EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='paid'
        AND p.amount_cents=o.total_cents AND p.currency=o.currency)
      AND lower(o.payment_method) NOT LIKE ALL(ARRAY['%sandbox%','%demo%','%test%'])
      AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id AND
        (p.status='refunded' OR lower(p.provider) LIKE ANY(ARRAY['%sandbox%','%demo%','%test%'])))
      AND NOT EXISTS(SELECT 1 FROM order_items i JOIN entities e ON e.collection='products' AND e.id=i.product_id
        WHERE i.order_id=o.id AND e.data->>'isSample'='true')
      AND ($1='all' OR o.completed_at >= date_trunc('month',now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku')
    GROUP BY c.id,c.name,c.avatar,c.public_id
    ORDER BY total_cents DESC,purchases DESC,c.public_id ASC LIMIT $2
    )
    SELECT l.name,l.avatar,l.total_cents,
      (SELECT coalesce(sum(a.total_cents),0) FROM orders a
       WHERE a.customer_id=l.id AND a.status='completed' AND a.payment_status='paid') AS lifetime
    FROM leaders l ORDER BY l.total_cents DESC,l.purchases DESC,l.public_id ASC
  `, [period,limit]);
  res.set("Cache-Control", "no-store").json({ period, rows: rows.map((row, index) => {
    const first = String(row.name || "").trim().split(/\s+/)[0];
    const name = /^[\p{L}\p{M}.'’-]{1,40}$/u.test(first) && !String(row.name).includes("@") ? first : "DIGIONE";
    let avatar = /^\/uploads\/[a-zA-Z0-9_./-]+$/.test(row.avatar || "") && !row.avatar.includes("..")
      ? uploadUrl(row.avatar) : null;
    if (!avatar && row.avatar) {
      try {
        const url = new URL(row.avatar);
        if (url.protocol === "https:" && /^lh\d+\.googleusercontent\.com$/.test(url.hostname) &&
            !url.port && !url.username && !url.password) avatar = url.href;
      } catch {}
    }
    const {id, name:level} = loyaltyProgress(Number(row.lifetime),policy);
    return { rank: index + 1, name, avatar, level, levelId:id, totalCents: Number(row.total_cents) };
  }) });
});
const publicLimit = rateLimit({
  windowMs: 60000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Çox sayda sorğu göndərilib. Bir az sonra yenidən cəhd edin.",
  },
});
const demoLimit = rateLimit({
  windowMs: 60000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Çox sayda demo cəhdi göndərilib. Bir az sonra yenidən yoxlayın.",
  },
});
function publicUrls(value) {
  if (typeof value === "string") return uploadUrl(value);
  if (value instanceof Date || value === null) return value;
  if (Array.isArray(value)) return value.map(publicUrls);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, publicUrls(item)]),
    );
  return value;
}
let publicCache,
  publicCacheUntil = 0,
  publicPending;
const publicCacheTtl = process.env.NODE_ENV === "test" ? 0 : 3000;
events.on("content", () => {
  publicCache = undefined;
  publicCacheUntil = 0;
  publicPending = undefined;
});
export async function publicData() {
  if (!publicCacheTtl) return buildPublicData();
  if (publicCache && publicCacheUntil > Date.now()) return publicCache;
  if (publicPending) return publicPending;
  const pending = buildPublicData();
  publicPending = pending;
  try {
    const value = await pending;
    if (publicPending === pending) {
      publicCache = value;
      publicCacheUntil = Date.now() + publicCacheTtl;
    }
    return value;
  } finally {
    if (publicPending === pending) publicPending = undefined;
  }
}
async function buildPublicData() {
  const rows = (
    await pool.query(
      "SELECT collection,id,data,position,version,created_at,updated_at FROM entities WHERE deleted_at IS NULL AND collection IN ('settings','header','footer','categories','products','home','reviews','news','benefits','faq','pages','banners','marquee','discounts','mood') ORDER BY position,created_at",
    )
  ).rows;
  const get = (collection) =>
    rows
      .filter((r) => r.collection === collection)
      .map((r) => ({
        ...r.data,
        id: r.id,
        order: r.position,
        addedAt: r.data.addedAt || r.created_at,
      }));
  const settings = get("settings")[0] || {},
    header = get("header")[0] || {},
    footer = get("footer")[0] || {};
  const allCategories = new Map(get("categories").map((c) => [c.id, c]));
  function categoryPath(id) {
    const ids = [],
      seen = new Set();
    while (id) {
      if (seen.has(id)) return [];
      const category = allCategories.get(id);
      if (!category || category.active === false) return [];
      seen.add(id);
      ids.push(id);
      id = category.parentId;
    }
    return ids;
  }
  const paths=catalogPaths([...allCategories.values()],get('products'));
  const categories = [...allCategories.values()]
    .filter((c) => categoryPath(c.id).length)
    .map(({ banner: _legacyBanner, ...c }) => ({
      ...c,
      game: categoryAccountGame(c),
      slug: categorySlug(c),
      categoryPath: categoryPath(c.id),
      url: paths.categories.get(c.id),
    }));
  const categoryIds = new Set(categories.map((c) => c.id));
  const products = get("products").filter(
    (p) =>
      p.active !== false &&
      categoryIds.has(p.categoryId) &&
      (!config.production || p.isSample !== true),
  );
  const sales = (
    await pool.query(
      "SELECT i.product_id,sum(i.quantity)::int AS count FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.payment_status='paid' GROUP BY i.product_id",
    )
  ).rows;
  const counts = new Map(sales.map((r) => [r.product_id, r.count]));
  const activeDiscounts = get("discounts").filter(effective);
  const inventory = (
    await pool.query(
      "SELECT product_id,variant_sku,count(*)::int AS count FROM inventory_codes WHERE state='available' GROUP BY product_id,variant_sku",
    )
  ).rows;
  const availableCodes = new Map(
    inventory.map((r) => [r.product_id + "::" + r.variant_sku, r.count]),
  );
  const bonusPolicy = await getConfig("bonus");
  for (const product of products) {
    if (!bonusPolicy.active) product.bonus = 0;
    Object.assign(product, productFamily(product));
    product.categoryPath = categoryPath(product.categoryId);
    product.game =
      product.categoryPath
        .map((id) => categoryAccountGame(allCategories.get(id)))
        .find(Boolean) || "";
    product.requiresPlayerId = pubgIdRequired(product, product.categoryPath.map((id) => allCategories.get(id)));
    product.slug = productSlug(product);
    product.url = paths.products.get(product.id);
    product.inStock =
      product.delivery === "automatic"
        ? (availableCodes.get(product.id + "::") || 0) > 0
        : Number(product.stock || 0) > 0;
    product.variants = await Promise.all(
      (product.variants || [])
        .filter((v) => v.active !== false)
        .map(async (v) => {
          const selected = selectVariant(product, v.sku);
          return {
            sku: v.sku,
            name: v.name,
            price:
              (await discountPrice(
                { ...selected, id: product.id },
                pool,
                activeDiscounts,
              )) / 100,
            oldPrice: v.oldPrice ?? v.price,
            image: v.image || product.image,
            region: v.region || product.region || "",
            currency: v.currency || product.currency || "",
            bonus: bonusPolicy.active ? Math.max(0, Number(selected.bonus) || 0) : 0,
            inStock:
              product.delivery === "automatic"
                ? (availableCodes.get(product.id + "::" + v.sku) || 0) > 0
                : Number(v.stock || 0) > 0,
          };
        }),
    );
    if (product.variants.length) {
      product.price = Math.min(...product.variants.map((v) => v.price));
      product.oldPrice = product.variants.find(
        (v) => v.price === product.price,
      ).oldPrice;
      product.inStock = product.variants.some((v) => v.inStock);
    } else
      product.price =
        (await discountPrice(product, pool, activeDiscounts)) / 100;
    if (config.production && product.isSample === true) {
      product.inStock = false;
      product.bonus = 0;
      product.oldPrice = product.price;
      product.discount = 0;
      product.variants = product.variants.map((v) => ({
        ...v,
        inStock: false,
        oldPrice: v.price,
      }));
    }
    delete product.rating;
    delete product.reviewCount;
    product.salesCount = counts.get(product.id) || 0;
    delete product.costPrice;
    delete product.stock;
    delete product.lowStockThreshold;
  }
  const home = get("home");
  const shelves = home
    .filter((b) => b.kind === "shelf")
    .map((b) => {
      const category = categories.find((c) => c.id === b.categoryId);
      return {
        ...b,
        logo: category?.logo || b.logo || "",
        icon: b.icon || "grid-2x2",
        productIds: b.productIds?.length
          ? b.productIds
          : products
              .filter((p) => p.categoryPath.includes(b.categoryId))
              .slice(0, b.count || 6)
              .map((p) => p.id),
      };
    });
  for (const c of categories.filter((c) => c.showSection)) {
    if (!shelves.some((s) => s.categoryId === c.id))
      shelves.push({
        id: `category-${c.id}`,
        categoryId: c.id,
        title: c.name,
        logo: c.logo,
        active: true,
        order: c.order,
        count: c.count || 6,
        productIds: c.productIds?.length
          ? c.productIds
          : products
              .filter((p) => p.categoryPath.includes(c.id))
              .slice(0, c.count || 6)
              .map((p) => p.id),
      });
  }
  const reviews = get("reviews")
    .filter(
      (r) =>
        r.active !== false && r.status === "published" && r.isSample !== true,
    )
    .map((r) => {
      const value = { ...r };
      delete value.customerId;
      value.purchaseVerification = {
        verified:
          !!value.productId &&
          r.purchaseVerification?.verified === true &&
          r.purchaseVerification?.source === "server",
        source: "server",
      };
      value.productUrl =
        products.find((p) => p.id === value.productId)?.url || "";
      return value;
    });
  const news = get("news").filter(
    (n) =>
      n.active !== false &&
      n.isSample !== true &&
      (n.status === "published" ||
        (n.status === "scheduled" &&
          n.publishAt &&
          new Date(n.publishAt) <= new Date())),
  );
  const fixedFooter = {
    ...footer,
    contact: {
      email: footer.email || "",
      phone: footer.phone || "",
      hours: footer.hours || "",
      isSample: footer.isSample !== false,
    },
    socials: (footer.socials || []).map((s) => ({
      ...s,
      url: footer[s.name.toLowerCase()] || s.url || null,
    })),
    columns: (footer.columns || [])
      .filter((c) => c.active !== false)
      .map((c) => ({
        ...c,
        links: (c.links || []).filter((l) => l.active !== false),
      })),
    payments: (footer.paymentMethods || []).filter(
      (p) =>
        p.supported === true &&
        p.active === true &&
        settings.manualPayments === true &&
        String(settings.paymentInstructions || "").trim() &&
        ["manual", "bank", "bank-transfer"].includes(
          String(p.id || p.name || "").toLowerCase(),
        ),
    ),
  };
  const aliases=new Map((await pool.query('SELECT path,collection,entity_id FROM catalog_urls')).rows.map(r=>[r.path,r]));
  const storefrontOrigin = new URL(config.origin).origin;
  function canonicalLinks(value, key = "") {
    if (Array.isArray(value)) return value.map((item) => canonicalLinks(item, key));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, canonicalLinks(item, name)]));
    if (typeof value !== "string" || !["href", "url", "link"].includes(key)) return value;

    let link;
    try {
      link = new URL(value, storefrontOrigin);
    } catch {
      return value;
    }
    const legacy = ["http:", "https:"].includes(link.protocol) &&
      !link.username && !link.password && ["buykon.com", "www.buykon.com"].includes(link.hostname);
    if (link.origin !== storefrontOrigin && !legacy) return value;

    if (
      (/^\/melumat(?:\.html)?\/?$/.test(link.pathname) && link.searchParams.get("topic") === "about") ||
      /^\/melumat\/topic=about\/?$/.test(link.pathname)
    ) return "/haqqimizda" + link.hash;
    const categoryId = link.searchParams.get("sub") || link.searchParams.get("category");
    const category = categories.find((item) => item.id === categoryId);
    if (/^\/kateqoriya(?:\.html)?$/.test(link.pathname) && category) return category.url + link.hash;
    const alias = aliases.get(link.pathname);
    const item = alias && (alias.collection === "products" ? products : categories).find((entry) => entry.id === alias.entity_id);
    if (item) return item.url + link.hash;
    return legacy ? storefrontOrigin + link.pathname + link.search + link.hash : value;
  }
  return canonicalLinks(publicUrls({
    products,
    categories,
    hero: {
      interval: 4000,
      banners: get("banners")
        .filter(effective)
        .filter((b) => !config.production || b.isSample !== true)
        .filter(
          (b) => !b.productId || products.some((p) => p.id === b.productId),
        )
        .map((b) => {
          const p = products.find((p) => p.id === b.productId);
          return {
            ...b,
            href: p ? p.url : b.href,
            discountPercent:
              p && p.oldPrice > p.price
                ? Math.round(((p.oldPrice - p.price) / p.oldPrice) * 100)
                : 0,
          };
        }),
      info: {
        bonus: {
          title: "Bonus sistemi",
          description: (await getConfig("bonus")).active
            ? "Bonus balansına şəxsi hesabından baxa bilərsən."
            : "Bonus sistemi hazırda aktiv deyil.",
        },
      },
    },
    marquee: {
      speed: settings.marqueeSpeed || 100,
      items: get("marquee")
        .filter(effective)
        .filter((m) => !/^REKLAM$/i.test(m.text?.trim() || ""))
        .filter(
          (m) =>
            !m.campaignId || activeDiscounts.some((d) => d.id === m.campaignId),
        ),
    },
    shelves,
    community: {
      reviews,
      news,
      benefits: get("benefits").filter(effective),
      faq: get("faq").filter(effective),
      footer: fixedFooter,
      pages: Object.fromEntries(get("pages").map((p) => [p.id, p])),
    },
    site: {
      mode: config.production ? "production" : "demo",
      settings,
      header,
      home,
      apiOrigin: config.apiOrigin,
      mood: get("mood").map(({ enabled, volume, superTrack, superTitle, chimeTrack, chimeVolume, chimeEnabled }) => ({
        enabled, volume, superTrack, superTitle, chimeTrack, chimeVolume, chimeEnabled,
      }))[0] || { enabled: false },
      gameNames, loginMethods,
      integrations: {
        googleAvailable: googleReady(),
        emailAvailable: !!settings.emailEnabled && mailReady(),
        pubgLookupAvailable: pubgLookupReady(),
        demoCheckoutAvailable:
          !config.production && settings.demoCheckoutActive !== false,
      },
      version: await contentVersion(),
    },
    bonus: await getConfig("bonus"),
  }));
}
store.get("/branding", async (req, res) => {
  const [settings, header] = await Promise.all([
    getConfig("settings"),
    getConfig("header"),
  ]);
  const branding = Object.fromEntries(
    ["logo", "logoLight", "logoDark", "favicon"].map((key) => [
      key,
      String(settings[key] || header[key] || "").replace(/^(assets|uploads)\//, "/$1/"),
    ]),
  );
  res.set("Cache-Control", "no-store").json(publicUrls(branding));
});
store.get("/storefront-data.js", async (req, res) => {
  const d = await publicData();
  // Keep existing informational page text while all editable sections come from PostgreSQL.
  const code = `window.DigioneProducts=${JSON.stringify(d.products)};window.DigioneCategories=${JSON.stringify(d.categories)};window.DigioneHeroData=${JSON.stringify(d.hero)};window.DigioneMarquee=${JSON.stringify(d.marquee)};window.DigioneCategorySections=${JSON.stringify(d.shelves)};window.DigioneCommunityData=${JSON.stringify(d.community)};window.DigioneSite=${JSON.stringify(d.site)};window.DigioneBonus=${JSON.stringify(d.bonus)};`;
  res
    .type("application/javascript")
    .set("Cache-Control", "no-store")
    .send(code.replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029"));
});
store.get("/public", async (req, res) =>
  res.set("Cache-Control", "no-store").json(await publicData()),
);
store.get("/events", async (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();
  res.write(
    `event: ready\ndata: ${JSON.stringify({ version: await contentVersion() })}\n\n`,
  );
  const listener = (data) =>
    res.write(`event: content\ndata: ${JSON.stringify(data)}\n\n`);
  events.on("content", listener);
  const timer = setInterval(() => res.write(": keepalive\n\n"), 25000);
  req.on("close", () => {
    clearInterval(timer);
    events.off("content", listener);
  });
});
async function walletBalance(customerId) {
  return Number(
    (
      await pool.query(
        "SELECT coalesce(sum(amount_cents),0) AS balance FROM customer_wallet_ledger WHERE customer_id=$1",
        [customerId],
      )
    ).rows[0].balance,
  );
}
const playerLookupLimit = rateLimit({
  windowMs: 60000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error:
      "ID yoxlaması üçün cəhd limiti dolub. Bir dəqiqə sonra yenidən yoxlayın.",
  },
});
store.post("/games/pubg/player", playerLookupLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(await lookupPubg(req.body.playerId, req.customer?.id || null));
});
mountTopups(store,customerOnly,publicLimit);
store.get("/customer/overview", customerOnly, async (req, res) =>
  res.json({
    loyalty: await loyaltyFor(req.customer.id),
    walletBalanceCents: await walletBalance(req.customer.id),
    unreadNotifications: Number(
      (
        await pool.query(
          "SELECT count(*) FROM notifications WHERE customer_id=$1 AND read_at IS NULL",
          [req.customer.id],
        )
      ).rows[0].count,
    ),
  }),
);
store.get("/upsell", async (req,res) => {
  const policy=await extensionPolicy("upsell");
  if (!policy.enabled) return res.set("Cache-Control","no-store").json({rows:[]});
  const ids=new Set(String(req.query.items||"").split(",").slice(0,50).map(id=>id.split("::")[0]).filter(Boolean));
  if (!ids.size) return res.json({rows:[]});
  const data=await publicData(), products=data.products;
  const categories=new Set(products.filter(p=>ids.has(p.id)).flatMap(p=>p.categoryPath||[p.categoryId]));
  const preferred=new Set(policy.productIds||[]), candidates=[], applied=[];
  const offers=activeOffers(policy,new Set(products.filter(p=>ids.has(p.id)).map(p=>p.id)));
  const targeted=new Set((policy.offers||[]).map(r=>r.productId));
  const costs=new Map();
  if(offers.size){
    const {rows}=await pool.query("SELECT id,data FROM entities WHERE collection='products' AND deleted_at IS NULL AND id=ANY($1::text[])",[[...offers.keys()]]);
    for(const {id,data} of rows) costs.set(id,data);
  }
  const priority=new Map([...offers.keys()].map((id,i)=>[id,i]));
  for(const p of products){
    const rule=offers.get(p.id);
    if(p.isSample||!p.inStock||(!ids.has(p.id)&&(p.requiresPlayerId || p.loginTopup)))continue;
    if(!rule&&(ids.has(p.id)||targeted.has(p.id)||policy.automatic===false||preferred.size&&!preferred.has(p.id)))continue;
    if(req.query.gift==="1"&&(p.delivery!=="automatic"||p.isSubscription==="yes"))continue;
    const variants=p.variants?.length?p.variants:[{sku:"",price:p.price,oldPrice:p.oldPrice,image:p.image,inStock:p.inStock,name:""}];
    for(const v of variants){
      if(!v.inStock||(!rule&&(v.price<Number(policy.minPrice)||v.price>Number(policy.maxPrice))))continue;
      const id=p.id+(v.sku?"::"+encodeURIComponent(v.sku):"");
      const cents=offerPrice(rule,Math.round(v.price*100));
      const raw=costs.get(p.id);
      if(rule && (!raw || cents<Math.round(Number(raw.variants?.find(x=>x.sku===v.sku)?.costPrice??raw.costPrice??0)*100)))continue;
      if(ids.has(p.id)){
        if(cents<Math.round(v.price*100))applied.push({id,cents});
        continue;
      }
      candidates.push({id,productId:p.id,name:p.name+(v.name?" · "+v.name:""),price:cents/100,oldPrice:Math.max(v.oldPrice||0,v.price),image:v.image||p.image,url:p.url,inStock:true,related:(p.categoryPath||[p.categoryId]).some(c=>categories.has(c))});
    }
  }
  candidates.sort((a,b)=>(priority.get(a.productId)??Infinity)-(priority.get(b.productId)??Infinity)||Number(b.related)-Number(a.related)||Math.abs(a.price-2.5)-Math.abs(b.price-2.5)||a.name.localeCompare(b.name));
  const seen=new Set(),rows=[];for(const p of candidates){if(seen.has(p.productId))continue;seen.add(p.productId);rows.push(p);if(rows.length===3)break;}
  res.set("Cache-Control","no-store").json({rows,applied});
});
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
});
const avatarLimit = rateLimit({
  windowMs: 900000,
  limit: 15,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Şəkil yükləmə limiti keçildi. Bir az sonra yenidən yoxlayın.",
  },
});
store.post(
  "/customer/avatar",
  customerOnly,
  avatarLimit,
  avatarUpload.single("image"),
  async (req, res) => {
    if (!req.file) fail(422, "PNG, JPG, WebP və ya AVIF şəkli seçin.");
    let image;
    try {
      const input = sharp(req.file.buffer, {
        limitInputPixels: 40000000,
        animated: false,
      });
      const metadata = await input.metadata();
      if (!["png", "jpeg", "webp", "avif"].includes(metadata.format))
        fail(422, "Bu şəkil formatına icazə verilmir.");
      image = await input
        .rotate()
        .resize(320, 320, { fit: "cover" })
        .webp({ quality: 86 })
        .toBuffer();
    } catch (error) {
      if (error.status) throw error;
      fail(422, "Şəkil oxuna bilmir və ya ölçüsü çox böyükdür.");
    }
    const filename = crypto.randomUUID() + ".webp",
      file = path.join(uploadsRoot, filename),
      url = "/uploads/" + filename;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, image);
    try {
      await transaction(async (client) => {
        await client.query("UPDATE customers SET avatar=$2 WHERE id=$1", [
          req.customer.id,
          url,
        ]);
        await audit(
          client,
          req.customer,
          "profile_updated",
          "customer_profile",
          req.customer.id,
          { fields: ["avatar"] },
        );
      });
    } catch (error) {
      await fs.unlink(file).catch(() => {});
      throw error;
    }
    res.json({ avatar: url });
  },
);
store.get("/customer/summary", customerOnly, async (req, res) => {
  const customer = req.customer;
  const orders = (
    await pool.query(
      "SELECT id,number,status,payment_status,payment_method,total_cents,currency,created_at FROM confirmed_orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
      [customer.id],
    )
  ).rows;
  const notifications = (
    await pool.query(
      "SELECT * FROM notifications WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 50",
      [customer.id],
    )
  ).rows;
  const ledger = (
    await pool.query(
      "SELECT amount,reason,created_at FROM bonus_ledger WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
      [customer.id],
    )
  ).rows;
  const settings = await getConfig("settings");
  res.json({
    customer,
    loyalty: await loyaltyFor(customer.id),
    stats: {
      orderCount: Number(
        (
          await pool.query("SELECT count(*) FROM confirmed_orders WHERE customer_id=$1", [
            customer.id,
          ])
        ).rows[0].count,
      ),
    },
    orders,
    notifications,
    ledger,
    balance: await balance(customer.id),
    walletBalanceCents: await walletBalance(customer.id),
    unreadNotifications: Number(
      (
        await pool.query(
          "SELECT count(*) FROM notifications WHERE customer_id=$1 AND read_at IS NULL",
          [customer.id],
        )
      ).rows[0].count,
    ),
    walletLedger: await walletHistory(customer.id),
    payments: (
      await pool.query(
        "SELECT p.id,p.order_id,p.provider,p.reference,p.amount_cents,p.status,p.verified_at,o.number FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.customer_id=$1 ORDER BY p.verified_at DESC LIMIT 100",
        [customer.id],
      )
    ).rows,
    paymentInstructions: settings.paymentInstructions || "",
    manualPayments: !!settings.manualPayments,
  });
});
store.get("/demo/checkout/:productId", demoLimit, async (req, res) => {
  await demoAvailable();
  const quote = await demoQuote(req.params.productId);
  if (!/^[a-f0-9]{64}$/.test(req.cookies.dg_demo_checkout || ""))
    res.cookie("dg_demo_checkout", crypto.randomBytes(32).toString("hex"), {
      httpOnly: true,
      sameSite: "lax",
      secure: config.production,
      path: "/",
      maxAge: 7 * 86400000,
    });
  res.set("Cache-Control", "no-store").json(quote);
});
store.post("/demo/orders", demoLimit, async (req, res) => {
  const guest = req.cookies.dg_demo_checkout;
  if (!/^[a-f0-9]{64}$/.test(guest || ""))
    fail(422, "Sürətli alış pəncərəsini yenidən açın.");
  const owner = hmac("demo-owner:" + (req.customer?.id || guest));
  const result = await createDemoOrder(req.customer, owner, req.body);
  changed();
  res
    .set("Cache-Control", "no-store")
    .status(result.replayed ? 200 : 201)
    .json(result);
});
export async function resolveCatalogRoute(pathname,query={},data) {
  const d=data||await publicData(),path=String(pathname||'').replace(/\/+$/,'')||'/';
  let item,type;
  const category=query.sub||query.category;
  if(/^\/kateqoriya(?:\.html)?$/.test(path)&&category){item=d.categories.find(c=>c.id===category);type='category';}
  if(!item){item=d.categories.find(c=>c.url===path);if(item)type='category';}
  if(!item){item=d.products.find(p=>p.url===path);if(item)type='product';}
  if(!item){
    const alias=(await pool.query('SELECT collection,entity_id FROM catalog_urls WHERE path=$1',[path])).rows[0];
    if(alias){type=alias.collection==='products'?'product':'category';item=(type==='product'?d.products:d.categories).find(p=>p.id===alias.entity_id);}
  }
  if(!item&&path.startsWith('/category/')){item=d.categories.find(c=>legacyCategorySlug(c)===path.slice(10));if(item)type='category';}
  if(!item&&path.startsWith('/product/')){const value=path.slice(9);item=d.products.find(p=>p.id===value||p.slug===value||p.familySlug===value);if(item)type='product';}
  if(!item)return null;
  let url=item.url;
  if(type==='product'&&query.variant){
    const family=d.products.find(p=>p.id===query.variant&&p.familySlug&&p.familySlug===item.familySlug);
    if(family){item=family;url=item.url;}
    else if(item.variants?.some(v=>v.sku===query.variant))url+='?variant='+encodeURIComponent(query.variant);
  }
  const target=new URL(url,config.origin);
  for(const [key,value] of Object.entries(query))if(!['path','category','sub','variant','seo'].includes(key)&&typeof value==='string'&&key.length<100&&value.length<500)target.searchParams.set(key,value);
  return {type,item,url:target.pathname+target.search};
}
store.get('/catalog/sitemap.xml',async(req,res)=>res.type('application/xml').send(sitemap(await publicData())));
store.get('/catalog/robots.txt',(req,res)=>res.type('text/plain').send(robots()));
store.get('/catalog/resolve',async(req,res)=>{
  if(typeof req.query.path!=='string'||req.query.path.length>1000)fail(422,'URL etibarlı deyil.');
  const data=await publicData(),route=await resolveCatalogRoute(req.query.path,req.query,data);
  if(!route)fail(404,'Səhifə tapılmadı.');
  const result={type:route.type,url:route.url};
  if(req.query.seo==='1')result.head=renderSeo('<html><head></head><body><main></main></body></html>',route.url,data,{product:route.type==='product'?route.item:undefined}).match(/<head>([\s\S]*?)<\/head>/)[1];
  res.json(result);
});
store.get("/products/:slug", async (req, res) => {
  const d = await publicData();
  const product = d.products.find(p=>p.id===req.params.slug) || d.products.find(
    (p) =>
      p.slug === req.params.slug ||
      p.id === req.params.slug ||
      p.familySlug === req.params.slug,
  );
  if (!product) fail(404, "Məhsul tapılmadı.");
  const reviews = d.community.reviews.filter((r) => r.productId === product.id);
  // Only aggregate actually completed, paid purchases. Never expose order/customer
  // identifiers, or imply an association from a single customer's purchase.
  const purchasedTogether = (
    await pool.query(
      `SELECT other.product_id
       FROM order_items source JOIN orders o ON o.id=source.order_id
       JOIN order_items other ON other.order_id=source.order_id
       WHERE source.product_id=$1 AND other.product_id<>$1
         AND o.payment_status='paid' AND o.status='completed'
         AND o.created_at>=now()-interval '90 days'
       GROUP BY other.product_id HAVING count(DISTINCT o.customer_id)>=2
       ORDER BY count(DISTINCT o.id) DESC,other.product_id LIMIT 24`,
      [product.id],
    )
  ).rows;
  const available = new Map(d.products.filter(p => p.inStock && !p.isSample).map(p=>[p.id,p]));
  const together = purchasedTogether.map(row=>available.get(row.product_id))
    .filter(p=>p && (!product.familySlug || p.familySlug!==product.familySlug)).slice(0, 6);
  res.json({
    product,
    familyVariants: product.familySlug
      ? d.products
          .filter((p) => p.familySlug === product.familySlug)
          .map((p) => ({
            sku: p.id,
            productId: p.id,
            url: p.url,
            name: p.variantLabel || p.name,
            price: p.price,
            oldPrice: p.oldPrice,
            image: p.image,
            region: p.region || "",
            currency: p.currency || "",
            inStock: p.inStock,
            isSample: p.isSample === true,
          }))
      : [],
    categories: d.categories.filter((c) => product.categoryPath.includes(c.id)),
    reviews,
    rating: reviews.length
      ? reviews.reduce((n, r) => n + Number(r.rating), 0) / reviews.length
      : null,
    together,
    related: d.products
      .filter(
        (p) =>
          p.id !== product.id &&
          p.categoryId === product.categoryId,
      )
      .slice(0, 12),
  });
});
store.get("/search/popular", async (req, res) => {
  const data = await publicData(),
    products = new Map(data.products.map((p) => [p.id, p]));
  const rows = (
    await pool.query(
      "SELECT product_id,sum(searches)::int AS selections FROM catalog_search_popularity WHERE day>=((now() AT TIME ZONE 'Asia/Baku')::date-30) GROUP BY product_id ORDER BY sum(searches) DESC,product_id LIMIT 50",
    )
  ).rows;
  res.json({
    items: rows
      .filter((r) => products.has(r.product_id))
      .slice(0, 8)
      .map((r) => ({
        productId: r.product_id,
        label: products.get(r.product_id).name,
        query: products.get(r.product_id).name,
        selections: r.selections,
      })),
  });
});
store.post("/search/selections", publicLimit, async (req, res) => {
  const productId = req.body?.productId;
  if (typeof productId !== "string" || productId.length > 200)
    fail(422, "Məhsul seçimi etibarlı deyil.");
  const data = await publicData();
  if (!data.products.some((p) => p.id === productId))
    fail(404, "Məhsul tapılmadı.");
  await pool.query(
    "INSERT INTO catalog_search_popularity(product_id,day) VALUES($1,(now() AT TIME ZONE 'Asia/Baku')::date) ON CONFLICT(product_id,day) DO UPDATE SET searches=LEAST(catalog_search_popularity.searches+1,100000000)",
    [productId],
  );
  res.status(202).json({ accepted: true });
});
store.post(
  "/customer/checkout/quote",
  customerOnly,
  publicLimit,
  async (req, res) => {
    const settings = await getConfig("settings");
    const sandboxAvailable =
      settings.maintenance === true &&
      settings.sandboxPaymentsActive === true &&
      req.developerMaintenance?.allowed === true;
    res.json(
      await quoteOrder(req.customer, req.body, { sandboxAvailable }),
    );
  },
);
store.post(
  "/customer/sandbox-payments",
  customerOnly,
  publicLimit,
  async (req, res) => {
    const settings = await getConfig("settings");
    if (
      settings.maintenance !== true ||
      settings.sandboxPaymentsActive !== true ||
      req.developerMaintenance?.allowed !== true
    )
      fail(403, "Test ödənişi yalnız texniki rejimdə və icazəli IP-dən mümkündür.");
    const testPayment = await createSandboxPayment(req.customer, req.body);
    changed();
    res.status(201).json({ testPayment });
  },
);
store.get(
  "/customer/sandbox-payments/:id",
  customerOnly,
  async (req, res) =>
    res.json({
      testPayment: await sandboxPaymentDetails(
        req.params.id,
        req.customer.id,
      ),
    }),
);
store.get("/customer/orders/:id/receipt.pdf", customerOnly, async (req, res) => {
  const o = await receiptData(req.params.id,req.customer.id);
  if(!["paid","refunded"].includes(o.payment_status)) fail(409,"Ödəniş hələ təsdiqlənməyib.");
  res.set({"Content-Disposition":'attachment; filename="'+o.label+'.pdf"', "Cache-Control":"private, no-store"})
    .type("application/pdf").send(await receiptPdf(o));
});
store.get("/customer/orders/:id/receipt", customerOnly, async (req, res) => {
  const o = await orderDetails(req.params.id, req.customer.id);
  if (!o.paid_at || !["paid","refunded"].includes(o.payment_status)) fail(409,"Ödəniş hələ təsdiqlənməyib.");
  const esc = (v) =>
    String(v ?? "").replace(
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
  const money = (n) => (n / 100).toFixed(2) + " AZN";
  const html =
    '<!doctype html><html lang="az"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DGN-' +
    o.number +
    "</title><style>body{font:16px system-ui;max-width:800px;margin:48px auto;padding:24px;color:#111}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:12px;border-bottom:1px solid #ddd}h1{border-bottom:4px solid #ffd600;padding-bottom:16px}</style><h1>DIGIONE · Sifariş xülasəsi</h1><h2>DGN-" +
    o.number +
    "</h2><p>" +
    esc(
      new Date(o.created_at).toLocaleString("az-AZ", { timeZone: "Asia/Baku" }),
    ) +
    "</p><p>" +
    esc(o.customer_name) +
    "</p><table><tr><th>Məhsul</th><th>Miqdar</th><th>Məbləğ</th></tr>" +
    o.items
      .map(
        (i) =>
          "<tr><td>" +
          esc(i.name) +
          (i.variant_name ? " · " + esc(i.variant_name) : "") +
          "</td><td>" +
          i.quantity +
          "</td><td>" +
          money(i.unit_cents * i.quantity) +
          "</td></tr>",
      )
      .join("") +
    "</table><p>Endirim: " +
    money(o.discount_cents) +
    " · Bonus: " +
    money(o.bonus_spent) +
    "</p><h2>Yekun: " +
    money(o.total_cents) +
    "</h2><p>Ödəniş: " +
    (o.payment_status === "paid"
      ? "Təsdiqləndi"
      : o.payment_status === "refunded"
        ? "Geri ödənildi"
        : "Təsdiqlənməyib") +
    "</p><p>Ödəniş üsulu: " + (o.payment_method === "wallet" ? "DIGIONE balansı" : o.payment_method === "manual" ? "Bank köçürməsi" : "Ödəniş provayderi") + "</p><p>Bu sifariş xülasəsidir. Fiskal qəbz əvəzi deyil.</p></html>";
  res
    .set({
      "Content-Disposition": 'attachment; filename="DGN-' + o.number + '.html"',
      "Cache-Control": "no-store",
    })
    .type("html")
    .send(html);
});
store.post("/customer/orders", customerOnly, publicLimit, async (req, res) => {
  const widget = req.body?.paymentMethod === "epoint_widget";
  if (widget && (!epointWidgetAvailable() || req.body.renewalSubscriptionId))
    fail(422, "Bu sifariş üçün Apple Pay və Google Pay əlçatan deyil.");
  const input = widget ? {...req.body, paymentMethod:"epoint"} : req.body;
  let order = await createOrder(req.customer, input);
  if (order.payment_method === "fizza") return res.status(201).json(await startFpay(order.id));
  if (order.payment_method === "epoint") {
    const result = await startEpoint(order.id, widget);
    changed();
    return res.status(201).json(result);
  }
  if(order.payment_method === "wallet" && order.payment_status === "paid") {
    try {
      await transaction(client => fulfill(client,order.id));
    } catch(error) {
      // Payment has committed; the existing fulfillment worker retries safely.
      if(error.status!==409) console.error("Wallet fulfillment retry:",error.code||"internal");
    }
    order=(await pool.query("SELECT * FROM orders WHERE id=$1",[order.id])).rows[0];
  }
  changed();
  res.status(201).json({ order });
});
store.get("/customer/orders/:id", customerOnly, async (req, res) => {
  const order = await orderDetails(req.params.id, req.customer.id);
  if (order.payment_method === "epoint") {
    const {rows} = await pool.query("SELECT redirect_url FROM epoint_checkouts WHERE order_id=$1 AND is_widget", [order.id]);
    order.epointWidget = rows.length > 0;
    if (order.payment_status === "unpaid" && order.status === "pending" && rows[0]?.redirect_url) order.widgetUrl = rows[0].redirect_url;
  }
  res.set("Cache-Control","no-store").json(order);
});
async function validCart(items, client) {
  if (!Array.isArray(items) || items.length > 100)
    fail(422, "Səbət məlumatı yanlışdır.");
  const result = [],
    seen = new Set();
  for (const item of items) {
    if (
      !item ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 99
    )
      fail(422, "Məhsul miqdarı yanlışdır.");
    const key = cartIdentity(item.id);
    if (seen.has(key.key)) fail(422, "Səbətdə təkrarlanan məhsul var.");
    seen.add(key.key);
    const row = (
      await client.query(
        "SELECT data FROM entities WHERE collection='products' AND id=$1 AND deleted_at IS NULL",
        [key.id],
      )
    ).rows[0];
    if (!row || row.data.active === false)
      fail(422, "Məhsul artıq aktiv deyil.");
    selectVariant(row.data, key.sku);
    result.push({ id: key.key, quantity: item.quantity });
  }
  return result;
}
store.get("/customer/cart", customerOnly, async (req, res) => {
  const row = (
    await pool.query(
      "SELECT items,updated_at::text AS revision FROM customer_carts WHERE customer_id=$1",
      [req.customer.id],
    )
  ).rows[0];
  res.json({ items: row?.items || [], updatedAt: row?.revision || null });
});
store.put("/customer/cart", customerOnly, async (req, res) => {
  const result = await transaction(async (client) => {
    await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
      req.customer.id,
    ]);
    const previous = (
      await client.query(
        "SELECT updated_at::text AS revision FROM customer_carts WHERE customer_id=$1",
        [req.customer.id],
      )
    ).rows[0];
    if (
      Object.hasOwn(req.body, "updatedAt") &&
      (previous?.revision || null) !== req.body.updatedAt
    )
      fail(409, "Səbət başqa cihazda dəyişib. Yeniləyib təkrar cəhd edin.");
    const items = await validCart(req.body.items, client);
    const row = (
      await client.query(
        "INSERT INTO customer_carts(customer_id,items) VALUES($1,$2) ON CONFLICT(customer_id) DO UPDATE SET items=$2,updated_at=clock_timestamp() RETURNING updated_at::text AS revision",
        [req.customer.id, JSON.stringify(items)],
      )
    ).rows[0];
    return { items, updatedAt: row.revision };
  });
  res.json(result);
});
store.get("/customer/review-products", customerOnly, async (req, res) => {
  const rows = (
    await pool.query(
      "SELECT DISTINCT ON (i.product_id) i.product_id AS id,i.name FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.customer_id=$1 AND o.status='completed' AND o.payment_status='paid' ORDER BY i.product_id,o.created_at DESC",
      [req.customer.id],
    )
  ).rows;
  res.json({ items: rows });
});
// Keep viewer-specific reactions outside the shared storefront cache.
const reviewVisible = `e.collection='reviews' AND e.deleted_at IS NULL
  AND e.data->>'status'='published' AND e.data->>'active' IS DISTINCT FROM 'false'
  AND e.data->>'isSample' IS DISTINCT FROM 'true'`;
store.get("/review-likes", async (req,res) => {
  const {rows} = await pool.query(
    `SELECT e.id, count(l.customer_id)::int AS count,
      coalesce(bool_or(l.customer_id=$1),false) AS liked
     FROM entities e LEFT JOIN review_likes l ON l.review_id=e.id
     WHERE ${reviewVisible} GROUP BY e.id`, [req.customer?.id || null]);
  res.set("Cache-Control","private, no-store").json({rows});
});
store.post("/customer/reviews/:id/like", customerOnly, publicLimit, async (req,res) => {
  const id=req.params.id, liked=req.body?.liked;
  if(typeof liked!=="boolean") fail(422,"Bəyənmə seçimi düzgün deyil.");
  const result=await transaction(async client=>{
    if(!(await client.query(`SELECT id FROM entities e WHERE e.id=$1 AND ${reviewVisible} FOR UPDATE`,[id])).rowCount)
      fail(404,"Rəy tapılmadı.");
    const args=[id,req.customer.id];
    if(liked) await client.query("INSERT INTO review_likes(review_id,customer_id) VALUES($1,$2) ON CONFLICT DO NOTHING",args);
    else await client.query("DELETE FROM review_likes WHERE review_id=$1 AND customer_id=$2",args);
    const {rows}=await client.query("SELECT count(*)::int AS count FROM review_likes WHERE review_id=$1",[id]);
    return {id,liked,count:rows[0].count};
  });
  res.json(result);
});
store.post("/customer/reviews", customerOnly, publicLimit, async (req, res) => {
  const name = String(req.body.fullName || "").trim(),
    text = String(req.body.text || "").trim(),
    rating = Number(req.body.rating);
  if (
    name.length < 3 ||
    name.length > 80 ||
    text.length < 20 ||
    text.length > 600 ||
    !Number.isInteger(rating) ||
    rating < 1 ||
    rating > 5
  )
    fail(422, "Ad, 1–5 ulduz və 20–600 simvolluq rəy daxil edin.");
  await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      "review:" + req.customer.id,
    ]);
    if (
      (
        await client.query(
          "SELECT 1 FROM entities WHERE collection='reviews' AND data->>'customerId'=$1 AND created_at>now()-interval '24 hours' AND deleted_at IS NULL",
          [req.customer.id],
        )
      ).rowCount
    )
      fail(429, "24 saat ərzində yalnız bir rəy göndərmək olar.");
    const productId =
      typeof req.body.productId === "string" ? req.body.productId : null;
    const purchase = productId
      ? (
          await client.query(
            "SELECT i.name,o.id FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.customer_id=$1 AND i.product_id=$2 AND o.status='completed' AND o.payment_status='paid' ORDER BY o.created_at DESC LIMIT 1",
            [req.customer.id, productId],
          )
        ).rows[0]
      : null;
    if (productId && !purchase)
      fail(403, "Məhsula rəy yazmaq üçün tamamlanmış alış tələb olunur.");
    await client.query(
      "INSERT INTO entities(collection,id,data) VALUES('reviews',$1,$2)",
      [
        crypto.randomUUID(),
        {
          name,
          text,
          rating,
          customerId: req.customer.id,
          ...(productId ? { productId, productName: purchase.name } : {}),
          avatar: req.customer.avatar || "",
          date: new Date().toISOString().slice(0, 10),
          status: "pending",
          active: true,
          isSample: false,
          purchaseVerification: {
            verified: !!purchase,
            source: "server",
            ...(purchase ? { orderId: purchase.id } : {}),
          },
        },
      ],
    );
  });
  changed();
  res.status(201).json({ accepted: true, status: "pending" });
});
store.post("/customer/support", customerOnly, publicLimit, async (req, res) => {
  const subject = String(req.body.subject || "").trim(),
    message = String(req.body.message || "").trim();
  if (
    subject.length < 3 ||
    subject.length > 160 ||
    message.length < 10 ||
    message.length > 8000
  )
    fail(422, "Mövzu və ən azı 10 simvolluq mesaj yazın.");
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('support',$1,$2)",
    [
      crypto.randomUUID(),
      {
        subject,
        message,
        customerId: req.customer.id,
        name: req.customer.name,
        status: "open",
        active: true,
      },
    ],
  );
  res.status(201).json({ ok: true });
});
store.get("/customer/support", customerOnly, async (req, res) =>
  res.json({
    items: (
      await pool.query(
        "SELECT id,data,created_at,updated_at FROM entities WHERE collection='support' AND data->>'customerId'=$1 AND deleted_at IS NULL ORDER BY created_at DESC",
        [req.customer.id],
      )
    ).rows,
  }),
);
store.post("/subscribe", publicLimit, async (req, res) => {
  const email = String(req.body.email || "")
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    fail(422, "E-poçt ünvanı yanlışdır.");
  await requestNewsletterConfirmation(email);
  res.json({ accepted: true });
});
store.get("/subscribe/confirm", async (req, res) => {
  const result = await pool.query(
    "UPDATE subscriptions SET status='confirmed',confirmed_at=now(),token_hash=NULL WHERE token_hash=$1 AND expires_at>now() RETURNING id",
    [hash(req.query.token)],
  );
  res
    .type("html")
    .status(result.rowCount ? 200 : 400)
    .send(
      `<!doctype html><html lang="az"><meta charset="utf-8"><title>Digione.az abunəlik</title><h1>${result.rowCount ? "Abunəlik təsdiqləndi." : "Keçid etibarlı deyil və ya müddəti bitib."}</h1><a href="${new URL(config.origin).origin}/">Ana səhifə</a></html>`,
    );
});
store.post("/payments/webhook", publicLimit, async (req, res) => {
  if (!config.webhookSecret) fail(503, "Ödəniş inteqrasiyası qoşulmayıb.");
  const timestamp = req.get("x-payment-timestamp");
  const signature = req.get("x-payment-signature");
  if (
    !/^\d{10}$/.test(timestamp || "") ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
  )
    fail(401, "Webhook vaxtı etibarlı deyil.");
  const expected = crypto
    .createHmac("sha256", config.webhookSecret)
    .update(timestamp + ".")
    .update(req.rawBody || Buffer.alloc(0))
    .digest("hex");
  if (!equal(signature, expected)) fail(401, "Webhook imzası yanlışdır.");
  const body = req.body;
  if (
    !/^[a-zA-Z0-9_-]{3,100}$/.test(body.eventId || "") ||
    !Number.isSafeInteger(body.amountCents) ||
    body.status !== "paid" ||
    !/^[-a-f0-9]{36}$/i.test(body.orderId || "")
  )
    fail(422, "Webhook məlumatı yanlışdır.");
  await transaction(async (client) => {
    const previous = (
      await client.query(
        "SELECT payload_hash FROM webhook_events WHERE provider='configured' AND event_id=$1",
        [body.eventId],
      )
    ).rows[0];
    const digest = hash(req.rawBody);
    if (previous) {
      if (previous.payload_hash !== digest)
        fail(409, "Eyni hadisə fərqli məzmunla göndərilib.");
      return;
    }
    const inserted = await client.query(
      "INSERT INTO webhook_events(provider,event_id,payload_hash) VALUES('configured',$1,$2) ON CONFLICT DO NOTHING RETURNING event_id",
      [body.eventId, digest],
    );
    if (!inserted.rowCount) {
      const concurrent = (
        await client.query(
          "SELECT payload_hash FROM webhook_events WHERE provider='configured' AND event_id=$1",
          [body.eventId],
        )
      ).rows[0];
      if (concurrent?.payload_hash !== digest)
        fail(409, "Eyni hadisə fərqli məzmunla göndərilib.");
      return;
    }
    await confirmPayment(client, body.orderId, {
      provider: "configured",
      reference: body.eventId,
      amount: body.amountCents,
      currency: body.currency,
    });
  });
  try {
    await transaction((client) => fulfill(client, body.orderId));
  } catch (error) {
    if (error.status !== 409) throw error;
  }
  changed();
  res.json({ accepted: true });
});
