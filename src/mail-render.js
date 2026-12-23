import fs from "node:fs/promises";
import sharp from "sharp";
import sanitize from "sanitize-html";
import { config } from "./config.js";
import {
  money,
  logo,
  receiptLines,
  productImage,
  productThumbnail,
  itemTitle,
  statusText,
  disclaimer,
  receiptPdf,
} from "./mail-receipt.js";

const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const variables = [
  "customer_name",
  "customer_id",
  "order_id",
  "product_name",
  "payment_amount",
  "payment_method",
  "balance",
  "cashback",
  "bonus",
  "order_status",
  "order_url",
];
export function cleanHtml(html) {
  return sanitize(html, {
    allowedTags: [
      "p",
      "br",
      "b",
      "i",
      "strong",
      "em",
      "u",
      "h2",
      "h3",
      "li",
      "ol",
      "ul",
      "a",
      "div",
      "blockquote",
    ],
    allowedAttributes: { a: ["href"] },
    allowedSchemes: ["https"],
    allowProtocolRelative: false,
    transformTags: {
      a: (_, a) => ({
        tagName: "a",
        attribs: /^(https:\/\/[^\s{}]+|\{\{order_url\}\})$/i.test(a.href)
          ? { href: a.href }
          : {},
      }),
    },
  });
}
export const asText = (html) =>
  sanitize(html.replace(/<(?:br\s*\/?|\/p|\/div|\/li)>/gi, "\n"), {
    allowedTags: [],
    allowedAttributes: {},
  })
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .trim();
const icons = {
  paid: ["Ödəniş təsdiqləndi", "M26 49l15 15 30-32", "#ffd400"],
  accepted: [
    "Sifariş qəbul edildi",
    "M29 24h38v49H29z M39 36h18 M39 48h18 M39 60h10",
    "#ffdf50",
  ],
  preparing: [
    "Sifariş hazırlanır",
    "M48 24a24 24 0 1 1-1 0z M48 34v15l11 6",
    "#ffb800",
  ],
  completed: [
    "Məhsul təhvil verildi",
    "M24 38l24-13 24 13v24L48 75 24 62z M24 38l24 13 24-13 M48 51v24",
    "#ffda00",
  ],
  cancelled: ["Sifariş ləğv edildi", "M32 32l32 32 M32 64l32-32", "#ffc387"],
  refunded: [
    "Geri ödəniş",
    "M40 24L25 39l15 15 M26 39h28a16 16 0 0 1 0 32H36",
    "#ffc738",
  ],
  credit: ["Balans artırıldı", "M48 25v46 M25 48h46", "#ffda00"],
  debit: ["Balansdan çıxarış", "M25 48h46", "#ffba40"],
  bonus: [
    "Mükafat qazandınız",
    "M26 43h44v29H26z M22 34h52v10H22z M48 35v37 M48 34Q26 8 29 29L33 34 M48 34Q70 8 67 29L63 34",
    "#ffe264",
  ],
  message: ["DIGIONE", "M23 30h50v36H23z M24 32l24 19 24-19", "#ffd400"],
};
const cache = new Map();
async function animate(kind) {
  const [, shape, color] = icons[kind];
  const sizes = [1, 0.91, 0.88, 0.97, 1.06, 1.02, 1];
  // First frame is the complete icon for Outlook clients without GIF playback.
  const frames = await Promise.all(
    sizes.map((scale) =>
      sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><g transform="translate(48 48) scale(${scale}) translate(-48 -48)"><circle cx="48" cy="48" r="45" fill="${color}"/><path d="${shape}" fill="none" stroke="#151515" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`,
        ),
      )
        .ensureAlpha()
        .raw()
        .toBuffer(),
    ),
  );
  return sharp(Buffer.concat(frames), {
    raw: { width: 96, height: 96 * sizes.length, pageHeight: 96, channels: 4 },
  })
    .gif({ delay: [950, 80, 75, 70, 80, 100, 950], loop: 3 })
    .toBuffer();
}
const table =
  'role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"';
const button = (text, url) =>
  `<a href="${esc(url)}" style="display:inline-block;color:#151515;background:#ffda00;padding:14px 21px;font:bold 14px Arial;border-radius:10px;text-decoration:none;mso-padding-alt:12px">${esc(text)}</a>`;
const row = ([label, value], big = false) =>
  `<tr><td class="muted" style="padding:8px 0;color:#555;font-size:${big ? 16 : 13}px">${esc(label)}</td><td align="right" style="padding:8px 0 8px 8px;font-size:${big ? 18 : 13}px;font-weight:bold">${esc(value)}</td></tr>`;
function receipt(o) {
  return `<div class="card" style="margin:23px 0;padding:20px;border:1px solid #dadada;border-radius:14px">
  <b style="font-size:12px;letter-spacing:1.4px">ELEKTRON QƏBZ</b>
  <table ${table} style="margin:12px auto;border-bottom:1px dashed #bbb">${o.items.map((i) => `<tr><td width="52" style="padding:12px 0"><img width="44" height="44" src="${esc(i.src)}" alt="" style="display:block;border-radius:9px"></td><td style="font-size:14px;padding:10px 0"><b>${esc(itemTitle(i))}</b><br>${i.quantity} × ${money(i.unitCents)}</td><td align="right" style="font-size:14px"><b>${money(i.quantity * i.unitCents)}</b></td></tr>`).join("")}</table>
  <table ${table}>${receiptLines(o)
    .map((r, i, a) => row(r, i === a.length - 1))
    .join("")}</table>
  <p class="muted" style="font-size:12px;color:#595959;line-height:1.6">${esc(o.seller)}<br>${disclaimer}</p></div>`;
}
export async function renderMail({
  kind,
  content,
  name,
  customerId,
  order: o,
  payload = {},
  test = false,
  unsubscribe,
  assets = [],
  preview = false,
}) {
  const attachments = [];
  function inline(id, content, contentType) {
    if (preview)
      return `data:${contentType};base64,${content.toString("base64")}`;
    const cid = id + "@digione.az";
    attachments.push({
      cid,
      content,
      contentType,
      filename: id + "." + contentType.split("/")[1],
      contentDisposition: "inline",
    });
    return "cid:" + cid;
  }
  const mark = inline("digione", await fs.readFile(logo), "image/png");
  const key = Object.hasOwn(icons, kind) ? kind : "message";
  const [headline, , accent] = icons[key];
  if (!cache.has(key)) cache.set(key, animate(key));
  const icon = inline("status", await cache.get(key), "image/gif");
  const profile = new URL("/profile", config.origin).href;
  const url = o?.url || profile;
  const amount = money(payload.amount ?? o?.total_cents);
  const balance = payload.balance == null ? "—" : money(payload.balance);
  const data = {
    customer_name: name || "dəyərli müştəri",
    customer_id: customerId,
    order_id: o?.label,
    product_name: o?.items.map(itemTitle).join(", "),
    payment_amount: amount,
    payment_method: o?.method,
    balance,
    cashback:
      o?.personal && o.cashback == null ? "—" : (o?.cashback || 0) + " xal",
    bonus: payload.reward ?? (o?.bonus_spent || 0) + " xal",
    order_status: o && statusText(o.status),
    order_url: url,
  };
  const fill = (s, html = false) =>
    s.replace(/\{\{(\w+)\}\}/g, (_, v) =>
      Object.hasOwn(data, v)
        ? html
          ? esc(data[v] ?? "—")
          : String(data[v] ?? "—")
        : "",
    );
  const subject =
    (test ? "[TEST] " : "") +
    fill(content.subject)
      .replace(/[\r\n]/g, " ")
      .slice(0, 250);
  let body = fill(cleanHtml(content.html), true);
  for (const a of assets) {
    if (a.id === content.image)
      body += `<img style="display:block;width:100%;height:auto;border-radius:12px" width="490" alt="${esc(a.filename)}" src="${inline("banner", a.bytes, a.mime)}">`;
    if (a.id === content.file)
      attachments.push({
        filename: a.filename,
        content: a.bytes,
        contentType: a.mime,
      });
  }
  const paid = kind === "paid" && o;
  if (paid)
    for (const [index, i] of o.items.entries()) {
      i.thumbnail = await productThumbnail(i.image);
      i.src = i.thumbnail
        ? inline("product-" + index, i.thumbnail, "image/jpeg")
        : i.image
          ? productImage(i.image)
          : mark;
    }
  if (paid && !preview)
    attachments.push({
      filename: (test ? "TEST-" : "") + o.label + ".pdf",
      content: await receiptPdf(o),
      contentType: "application/pdf",
    });
  const progress = { accepted: 1, paid: 2, preparing: 3, completed: 4 }[kind];
  const steps = progress
    ? `<table ${table} style="margin:21px auto"><tr>${["Qəbul", "Ödəniş", "Hazırlıq", "Təhvil"].map((s, i) => `<td width="25%" align="center" style="font-size:11px;border-top:5px solid ${i < progress ? accent : "#d5d5d5"};padding-top:7px">${s}</td>`).join("")}</tr></table>`
    : "";
  const details =
    kind === "credit" || kind === "debit"
      ? [
          ["Məbləğ", amount],
          ["Yeni balans", balance],
        ]
      : kind === "bonus"
        ? [["Mükafat", data.bonus]]
        : o
          ? [
              [o.label, statusText(o.status)],
              ["Məbləğ", amount],
            ]
          : [];
  const support = new URL(
    "/support" + (o ? "?order=" + encodeURIComponent(o.label) : ""),
    config.origin,
  ).href;
  const html = `<!doctype html><html lang="az"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><style>
  body,table,td{font-family:Arial,sans-serif}a{color:inherit}p{margin:10px 0}td{overflow-wrap:anywhere}
  @media(max-width:500px){.pad{padding:22px 16px!important}.outer{padding:8px!important}.card{padding:13px!important}h1{font-size:23px!important}}
  @media(prefers-color-scheme:dark){.outer{background:#111!important}.paper,.card{background:#202020!important;color:#fff!important}.muted{color:#d1d1d1!important}}
  </style></head><body style="margin:0;padding:0"><table ${table}><tr><td class="outer" align="center" style="background:#f3f3f1;padding:32px 12px">
  <!--[if mso]><table width="600" align="center"><tr><td><![endif]-->
  <table ${table} class="paper" style="max-width:600px;text-align:left;background:#fff;color:#161616;border-radius:22px;overflow:hidden;box-shadow:0 10px 32px #00000010">
  <tr><td style="padding:20px 28px;background:#111;color:white;border-bottom:4px solid ${accent}"><table ${table}><tr><td width="46"><img src="${mark}" alt="D" width="32" height="32" style="background:white;border-radius:8px;padding:4px;display:block"></td><td style="font-weight:bold;color:white;letter-spacing:2px">DIGIONE</td><td align="right" style="font-size:12px;color:#ffd600"><b>${test ? "TEST" : esc(o?.label || "DIGIONE.AZ")}</b></td></tr></table></td></tr>
  <tr><td class="pad" style="padding:30px 36px;font-size:15px;line-height:1.58">
  <img src="${icon}" alt="${esc(headline)}" width="54" height="54" style="display:block">
  ${test ? '<p style="color:#111;background:#ffda00;padding:7px;text-align:center"><b>TEST · Sınaq məktubu</b></p>' : ""}
  <h1 style="font-size:27px;line-height:1.2;margin:15px 0">${esc(key === "message" ? subject : headline)}</h1>
  ${body}${steps}${paid ? receipt(o) : details.length ? `<table ${table} style="margin:16px auto;border-top:1px dashed #aaa">${details.map((r) => row(r)).join("")}</table>` : ""}
  ${content.button && content.url ? `<p>${button(content.button, content.url === "{{order_url}}" ? url : content.url)}</p>` : ""}
  <p style="margin-top:22px">${o && payload.source !== "demo" ? button("Sifarişə bax", url) : key !== "message" ? button("Hesabıma keç", profile) : ""}
  <a href="${esc(support)}" style="display:inline-block;padding:12px 15px;font-weight:bold;font-size:14px">Dəstək xidməti ↗</a></p>
  ${paid ? '<p class="muted" style="font-size:12px;color:#555">PDF qəbzi məktubun əlavəsindən yükləyə bilərsiniz.</p>' : ""}
  </td></tr><tr><td align="center" style="background:#151515;color:#eee;font-size:12px;padding:22px">DIGIONE · ${unsubscribe ? `<a href="${esc(unsubscribe)}" style="color:#ffda00">Kampaniya abunəliyindən çıx</a>` : "Hesab bildirişi"}</td></tr></table>
  <!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  const text = [
    subject,
    asText(body),
    ...(paid
      ? [
          ...o.items.map(
            (i) =>
              itemTitle(i) + " × " + i.quantity + " · " + money(i.unitCents),
          ),
          ...receiptLines(o).map((r) => r.join(" — ")),
          o.seller,
          disclaimer,
        ]
      : details.map((r) => r.join(" — "))),
    content.url === "{{order_url}}" ? url : content.url,
    url,
    support,
    unsubscribe && "Abunəlikdən çıx — " + unsubscribe,
  ]
    .filter(Boolean)
    .join("\n");
  return { html, subject, attachments, text };
}
