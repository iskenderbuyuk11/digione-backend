import { Router } from "express";
import crypto from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { pool, transaction, notification, fail, audit } from "./db.js";
import { config, uploadsRoot } from "./config.js";
import fs from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import sharp from "sharp";
import {
  getConfig,
  customerOnly,
  random,
  hash,
  hmac,
  equal,
} from "./security.js";
import {
  effective,
  discountPrice,
  balance,
  createOrder,
  orderDetails,
  confirmPayment,
  fulfill,
} from "./commerce.js";
import { mailReady, sendMail } from "./mail.js";
import { events, changed, contentVersion } from "./events.js";
import { lookupPubg, pubgLookupReady } from "./pubg.js";
import { demoAvailable, demoQuote, createDemoOrder } from "./demo-checkout.js";
export const store = Router();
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
export async function publicData() {
  const rows = (
    await pool.query(
      "SELECT collection,id,data,position,version,created_at,updated_at FROM entities WHERE deleted_at IS NULL ORDER BY position,created_at",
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
  const categories = [...allCategories.values()].filter(
    (c) => categoryPath(c.id).length,
  );
  const categoryIds = new Set(categories.map((c) => c.id));
  const products = get("products").filter(
    (p) => p.active !== false && categoryIds.has(p.categoryId),
  );
  const sales = (
    await pool.query(
      "SELECT i.product_id,sum(i.quantity)::int AS count FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.payment_status='paid' GROUP BY i.product_id",
    )
  ).rows;
  const counts = new Map(sales.map((r) => [r.product_id, r.count]));
  for (const product of products) {
    product.categoryPath = categoryPath(product.categoryId);
    product.game =
      product.categoryPath
        .map((id) => allCategories.get(id)?.game)
        .find(Boolean) || "";
    product.price = (await discountPrice(product)) / 100;
    product.salesCount = counts.get(product.id) || 0;
    delete product.costPrice;
    delete product.stock;
    delete product.lowStockThreshold;
    delete product.variants;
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
    .filter((r) => r.active !== false && r.status === "published")
    .map((r) => {
      const value = { ...r };
      delete value.customerId;
      return value;
    });
  const news = get("news").filter(
    (n) =>
      n.active !== false &&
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
    columns: footer.columns || [],
    payments: (footer.paymentMethods || []).filter(
      (p) => p.supported === true && p.active === true,
    ),
  };
  return {
    products,
    categories,
    hero: {
      interval: settings.heroInterval || 4000,
      banners: get("banners").filter(effective),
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
      items: get("marquee").filter(effective),
    },
    shelves,
    community: {
      reviews,
      news,
      benefits: get("benefits"),
      faq: get("faq"),
      footer: fixedFooter,
      pages: Object.fromEntries(get("pages").map((p) => [p.id, p])),
    },
    site: {
      settings,
      header,
      home,
      mood: get("mood")[0] || { enabled: false },
      integrations: {
        emailAvailable: !!settings.emailEnabled && mailReady(),
        pubgLookupAvailable: pubgLookupReady(),
        demoCheckoutAvailable: settings.demoCheckoutActive !== false,
      },
      version: await contentVersion(),
    },
    bonus: await getConfig("bonus"),
  };
}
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
store.get("/customer/overview", customerOnly, async (req, res) =>
  res.json({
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
      "SELECT id,number,status,payment_status,total_cents,currency,created_at FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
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
    stats: {
      orderCount: Number(
        (
          await pool.query("SELECT count(*) FROM orders WHERE customer_id=$1", [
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
    walletLedger: (
      await pool.query(
        "SELECT amount_cents,reason,created_at FROM customer_wallet_ledger WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100",
        [customer.id],
      )
    ).rows,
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
store.post("/customer/orders", customerOnly, publicLimit, async (req, res) => {
  const order = await createOrder(req.customer, req.body);
  changed();
  res.status(201).json({ order });
});
store.get("/customer/orders/:id", customerOnly, async (req, res) =>
  res.json(await orderDetails(req.params.id, req.customer.id)),
);
store.get("/customer/cart", customerOnly, async (req, res) =>
  res.json({
    items:
      (
        await pool.query(
          "SELECT items FROM customer_carts WHERE customer_id=$1",
          [req.customer.id],
        )
      ).rows[0]?.items || [],
  }),
);
store.put("/customer/cart", customerOnly, async (req, res) => {
  if (
    !Array.isArray(req.body.items) ||
    req.body.items.length > 100 ||
    req.body.items.some(
      (i) =>
        typeof i.id !== "string" ||
        !Number.isSafeInteger(i.quantity) ||
        i.quantity < 1 ||
        i.quantity > 99,
    )
  )
    fail(422, "Səbət məlumatı yanlışdır.");
  await pool.query(
    "INSERT INTO customer_carts(customer_id,items) VALUES($1,$2) ON CONFLICT(customer_id) DO UPDATE SET items=$2,updated_at=now()",
    [req.customer.id, JSON.stringify(req.body.items)],
  );
  res.json({ ok: true });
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
  if (
    (
      await pool.query(
        "SELECT 1 FROM entities WHERE collection='reviews' AND data->>'customerId'=$1 AND created_at>now()-interval '24 hours' AND deleted_at IS NULL",
        [req.customer.id],
      )
    ).rowCount
  )
    fail(429, "24 saat ərzində yalnız bir rəy göndərmək olar.");
  const verified =
    (
      await pool.query(
        "SELECT 1 FROM orders WHERE customer_id=$1 AND status='completed' AND payment_status='paid' LIMIT 1",
        [req.customer.id],
      )
    ).rowCount > 0;
  await pool.query(
    "INSERT INTO entities(collection,id,data) VALUES('reviews',$1,$2)",
    [
      crypto.randomUUID(),
      {
        name,
        text,
        rating,
        customerId: req.customer.id,
        date: new Date().toISOString().slice(0, 10),
        status: "pending",
        active: true,
        isSample: false,
        purchaseVerification: { verified, source: "server" },
      },
    ],
  );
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
  const settings = await getConfig("settings");
  if (!settings.emailEnabled || !mailReady())
    fail(
      503,
      "Abunəlik xidməti aktiv deyil: SMTP qoşulmayıb. E-poçt qeydə alınmadı.",
    );
  const token = random();
  await pool.query(
    "INSERT INTO subscriptions(email,token_hash,expires_at) VALUES($1,$2,now()+interval '24 hours') ON CONFLICT(email) DO UPDATE SET token_hash=$2,expires_at=now()+interval '24 hours'",
    [email, hash(token)],
  );
  const result = await sendMail(
    email,
    "Digione.az abunəliyini təsdiqlə",
    `Abunəliyi təsdiqləmək üçün bu keçidi açın: ${config.origin}/api/subscribe/confirm?token=${token}`,
  );
  if (!result.sent)
    fail(503, "Təsdiq məktubu göndərilmədi. Bir az sonra yenidən cəhd edin.");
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
      `<!doctype html><html lang="az"><meta charset="utf-8"><title>Digione.az abunəlik</title><h1>${result.rowCount ? "Abunəlik təsdiqləndi." : "Keçid etibarlı deyil və ya müddəti bitib."}</h1><a href="/">Ana səhifə</a></html>`,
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
