import path from "node:path";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { config, frontendRoot, uploadsRoot, uploadUrl } from "./config.js";
import { pool, fail } from "./db.js";
import { legalSettings } from "./legal-core.js";

export const money = (n) =>
  (Number(n || 0) / 100).toFixed(2).replace(".", ",") + " AZN";
export const logo = path.join(
  frontendRoot,
  "assets/brands/digione-logo-160.png",
);
const states = {
  pending: "Ödəniş gözlənilir",
  payment_confirmed: "Ödəniş təsdiqləndi",
  preparing: "Hazırlanır",
  delivering: "Çatdırılır",
  completed: "Təhvil verildi",
  cancelled: "Ləğv edildi",
  refunded: "Geri ödənildi",
  failed: "Uğursuz oldu",
  refund_pending: "Geri ödəniş gözlənilir",
  test_succeeded: "Sınaq uğurludur",
  accepted: "Qəbul edildi",
};
export const statusText = (status) => states[status] || "Qəbul edildi";
export function productImage(value) {
  try {
    const url = new URL(
      uploadUrl(value || "/assets/brands/digione-logo-160.png"),
      config.origin,
    );
    if (
      url.protocol === "https:" ||
      [config.origin, config.apiOrigin].includes(url.origin)
    )
      return url.href;
  } catch {}
  return new URL("/assets/brands/digione-logo-160.png", config.origin).href;
}
// Only read public thumbnails from known local image folders. Never fetch URLs in the worker.
export async function productThumbnail(value) {
  if (!value) return;
  const url = new URL(productImage(value));
  if (![config.origin, config.apiOrigin].includes(url.origin)) return;
  const publicFile =
    /^\/assets\/(?:brands|images(?:\/[\w-]+)*)\/[\w-]+\.(?:jpg|jpeg|webp|png|avif)$/i;
  const upload = /^\/uploads\/[a-f0-9-]{36}\.(?:webp|png|jpe?g)$/i;
  const file = upload.test(url.pathname)
    ? path.join(uploadsRoot, path.basename(url.pathname))
    : publicFile.test(url.pathname)
      ? path.join(frontendRoot, url.pathname)
      : null;
  if (file)
    return sharp(file, { limitInputPixels: 20000000 })
      .resize(112, 112)
      .flatten({ background: "white" })
      .jpeg()
      .toBuffer()
      .catch(() => null);
}

export async function sellerDetails() {
  const c = (await legalSettings())?.data || {};
  return (c.publicDetailsConfirmed ?? c.confirmed) === true
    ? [
        c.legalName,
        c.patronymic,
        c.taxId && "VÖEN " + c.taxId,
        c.address,
        c.phone,
        c.email,
        c.registrationInfo,
        c.licenseInfo,
      ]
        .filter(Boolean)
        .join(" · ")
    : "DIGIONE · " + new URL(config.origin).hostname;
}

// Limit the projection to public receipt fields, even for the authenticated owner.
export async function receiptData(id, customerId, source = "order") {
  const sandbox = source === "sandbox",
    demo = source === "demo";
  const sql = sandbox
    ? "SELECT number,items,created_at,subtotal_cents,discount_cents,bonus_spent,total_cents,status,'sandbox' payment_method FROM sandbox_payments"
    : demo
      ? "SELECT number,created_at,total_cents,0 discount_cents,0 bonus_spent,total_cents subtotal_cents,status,'demo' payment_method, jsonb_build_array(jsonb_build_object('productId',product_id,'name',product_name,'quantity',quantity,'unitCents',unit_cents)) items FROM demo_orders"
      : "SELECT number,created_at,subtotal_cents,discount_cents,bonus_spent,fee_cents,fee_bps,total_cents,status,payment_method,payment_status,paid_at,EXISTS(SELECT 1 FROM payments p WHERE p.order_id=orders.id AND p.provider IN ('demo','test','sandbox')) simulated FROM orders";
  const o = (
    await pool.query(sql + " WHERE id=$1 AND customer_id=$2", [id, customerId])
  ).rows[0];
  if (!o) fail(404, "Sifariş tapılmadı.");
  if (!o.items) {
    o.items = (
      await pool.query(
        `SELECT i.name,i.variant_name AS "variantName",i.quantity,i.unit_cents AS "unitCents",e.data->>'image' image,e.data->>'isSample' AS sample
      FROM order_items i LEFT JOIN entities e ON e.collection='products' AND e.id=i.product_id WHERE i.order_id=$1 ORDER BY i.id`,
        [id],
      )
    ).rows;
    const earned = (
      await pool.query(
        `SELECT
      (SELECT amount FROM bonus_ledger WHERE source_key='earned:'||$1::text) personal,
      (SELECT cashback_points FROM bonus_ledger WHERE source_key='earned:'||$1::text) cashback,
      (SELECT amount FROM family_bonus_ledger WHERE source_key='earned:'||$1::text) family`,
        [id],
      )
    ).rows[0];
    o.personal = earned.personal || 0;
    o.cashback = earned.cashback;
    o.family = earned.family || 0;
  } else {
    const products = await pool.query(
      "SELECT id,data->>'image' image FROM entities WHERE collection='products' AND id=ANY($1::text[])",
      [o.items.map((i) => i.productId)],
    );
    for (const item of o.items)
      item.image = products.rows.find((p) => p.id === item.productId)?.image;
  }
  o.test =
    sandbox ||
    demo ||
    o.simulated ||
    o.items.some((i) => i.sample === "true") ||
    ["test", "demo", "sandbox"].includes(o.payment_method);
  o.label = (sandbox ? "TST-" : demo ? "DMO-" : "DGN-") + o.number;
  o.url = new URL(
    demo ? "/profile" : "/checkout?" + (sandbox ? "test" : "order") + "=" + id,
    config.origin,
  ).href;
  o.method =
    {
      wallet: "DIGIONE balansı",
      manual: "Bank köçürməsi",
      sandbox: "Sınaq",
      demo: "Demo",
    }[o.payment_method] || "Onlayn ödəniş";
  o.seller = await sellerDetails();
  o.date =
    new Date(o.created_at).toLocaleString("az-AZ", {
      timeZone: "Asia/Baku",
      dateStyle: "medium",
      timeStyle: "short",
    }) + " (Bakı)";
  return o;
}
export const itemTitle = (i) =>
  [i.name, i.variantName].filter(Boolean).join(" · ");
export const disclaimer =
  "Elektron alış-veriş qəbzidir. Rəsmi fiskal çeki əvəz etmir.";
export function receiptLines(o) {
  return [
    ["Sifariş", o.label],
    ["Tarix", o.date],
    ["Status", statusText(o.status)],
    ["Ödəniş üsulu", o.method],
    ["Ara cəm", money(o.subtotal_cents)],
    ["Endirim", money(o.discount_cents)],
    ["İstifadə edilən bonus", o.bonus_spent + " xal · " + money(o.bonus_spent)],
    ["Qazanılmış bonus (cəmi)", (o.personal || 0) + " xal"],
    [
      "O cümlədən cashback",
      o.personal && o.cashback == null
        ? "Ayrıca qeydə alınmayıb"
        : (o.cashback || 0) + " xal",
    ],
    ...(o.family ? [["Ailə bonusu", o.family + " xal"]] : []),
    ...(o.fee_bps ? [["Komissiya (" + o.fee_bps/100 + "%)",money(o.fee_cents)]] : []),
    ["Yekun ödəniş", money(o.total_cents)],
  ];
}

export async function receiptPdf(o) {
  const doc = new PDFDocument({
    size: "A4",
    margin: 42,
    info: { Title: "DIGIONE " + o.label, Author: "DIGIONE" },
  });
  const chunks = [];
  const result = new Promise((resolve, reject) => {
    doc
      .on("data", (c) => chunks.push(c))
      .on("end", () => resolve(Buffer.concat(chunks)))
      .on("error", reject);
  });
  for (const [key, weight] of [
    ["n", "regular"],
    ["b", "semibold"],
  ])
    doc.registerFont(
      key,
      path.join(
        frontendRoot,
        "assets/fonts/noto-sans-legal-" + weight + ".ttf",
      ),
    );
  const ink = "#161616",
    gold = "#ffcf00";
  const type = (font, size, color = ink) =>
    doc.font(font).fontSize(size).fillColor(color);
  let y;
  function header() {
    doc.roundedRect(42, 36, 511, 66, 12).fill(ink);
    doc.roundedRect(56, 48, 42, 42, 8).fill("#fff");
    doc.image(logo, 61, 53, { width: 32 });
    type("b", 18, "#fff").text("DIGIONE", 110, 55);
    type("b", 12, gold).text((o.test ? "TEST   /   " : "") + o.label, 295, 61, {
      align: "right",
      width: 238,
    });
    y = 126;
  }
  header();
  const space = (h) => {
    if (y + h > 775) {
      doc.addPage();
      header();
    }
  };
  type("b", 22).text("Elektron alış-veriş qəbzi", 42, y);
  y += 39;
  type("b", 11).text(
    o.test
      ? "TEST · Real ödəniş deyil"
      : o.payment_status === "refunded"
        ? "Ödəniş geri qaytarılıb"
        : "Ödəniş təsdiqləndi",
    42,
    y,
  );
  y += 34;
  for (const i of o.items) {
    const title = itemTitle(i);
    const image = i.thumbnail || (await productThumbnail(i.image));
    const x = image ? 92 : 42;
    const h = type("b", 11).heightOfString(title, { width: 360 - x }) + 36;
    space(h);
    if (image) doc.image(image, 42, y, { width: 36 });
    type("b", 11).text(title, x, y, { width: 360 - x });
    type("n", 10, "#555555").text(
      i.quantity + " × " + money(i.unitCents),
      x,
      y + h - 33,
    );
    type("b", 12).text(money(i.quantity * i.unitCents), 369, y, {
      width: 184,
      align: "right",
    });
    y += h;
    doc
      .moveTo(42, y - 9)
      .lineTo(553, y - 9)
      .strokeColor("#dedede")
      .stroke();
  }
  const lines = receiptLines(o);
  space(lines.length * 26 + 48);
  lines.forEach(([label, value], idx) => {
    const big = idx === lines.length - 1;
    if (big) {
      y += 9;
      doc.roundedRect(42, y - 10, 511, 43, 8).fill(gold);
    }
    type(big ? "b" : "n", big ? 14 : 10).text(label, 53, y, { width: 250 });
    type("b", big ? 14 : 10).text(value, 303, y, {
      align: "right",
      width: 238,
    });
    y += big ? 54 : 26;
  });
  space(84);
  type("b", 10).text(disclaimer, 42, y, { width: 511 });
  type("n", 9, "#595959").text(o.seller, 42, y + 24, { width: 511 });
  doc.end();
  return result;
}
