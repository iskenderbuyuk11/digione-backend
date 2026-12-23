// Telegram entities use UTF-16 offsets, the same units as JS string.length.
// Values stay plain text, including names containing &, HTML or Markdown.
function clean(value, limit = 220) {
  const text = String(value ?? "")
    .replace(/[\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/gu, " ")
    .trim();
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Baku",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function time(date) {
  return clock.format(new Date(date)).replaceAll("/", ".");
}
const price = (value) => Number(value || 0).toFixed(2) + " AZN";

function message(title) {
  const result = { text: "", entities: [] };
  function add(text, type, extra) {
    if (type && text.length)
      result.entities.push({
        type,
        offset: result.text.length,
        length: text.length,
        ...extra,
      });
    result.text += text;
  }
  add(title, "bold");
  add("\n");
  function field(label, value, type) {
    add("\n");
    add(label + ":", "bold");
    add(" ");
    add(clean(value) || "—", type);
  }
  return { result, add, field };
}

const statuses = {
  pending: "Gözləmədə",
  payment_confirmed: "Ödəniş təsdiqləndi",
  preparing: "Hazırlanır",
  delivering: "Çatdırılır",
  completed: "Təhvil verildi",
  cancelled: "Ləğv edildi",
  failed: "Uğursuz oldu",
  refund_pending: "Geri ödəniş gözlənilir",
  refunded: "Geri qaytarıldı",
};
const payments = {
  unpaid: "Ödənilməyib",
  paid: "Ödənilib",
  failed: "Uğursuz oldu",
  refunded: "Geri qaytarılıb",
};
const methods = {
  wallet: "DIGIONE balansı",
  manual: "Bank köçürməsi",
  webhook: "Onlayn ödəniş",
};
const units = { day: "gün", week: "həftə", month: "ay", year: "il" };
const headings = {
  payment_confirmed: "💳 Ödəniş təsdiqləndi",
  preparing: "⏳ Sifariş hazırlanır",
  delivering: "🚚 Sifariş çatdırılır",
  completed: "🎉 Sifariş təhvil verildi",
  cancelled: "❌ Sifariş ləğv edildi",
  failed: "⚠️ Sifariş uğursuz oldu",
  refund_pending: "⏳ Geri ödəniş gözlənilir",
  refunded: "↩️ Ödəniş geri qaytarıldı",
};
export function orderMessage(
  order,
  event = "detail",
  payload = {},
  at = order.created_at,
) {
  const status = payload.status || order.status;
  const payment = payload.paymentStatus || order.payment_status;
  const title =
    event === "newOrder"
      ? "✅ Yeni rəqəmsal sifariş"
      : event === "statusChange"
        ? headings[status] || "🔔 Sifariş yeniləndi"
        : "🧾 Sifariş məlumatları";
  const { result, field, add } = message(title);
  for (const [index, item] of order.items.entries()) {
    // Reserve space for the summary and never cut a formatting entity in two.
    if (result.text.length > 2850 || index === 20) {
      add("\n… və daha " + (order.items.length - index) + " məhsul", "italic");
      break;
    }
    if (index) add("\n");
    field(
      "📦 Məhsul",
      clean(item.name, 190) + (item.quantity > 1 ? " × " + item.quantity : ""),
    );
    const duration =
      item.duration && units[item.unit]
        ? item.duration + " " + units[item.unit]
        : "";
    const variant = clean(item.variant_name, 170);
    const options = [
      variant,
      duration && !variant.toLowerCase().includes(duration) ? duration : "",
    ].filter(Boolean);
    field("⏳ Müddət/seçim", options.join(" · ") || item.quantity + " ədəd");
  }
  field("💰 Qiymət", price(order.total_cents / 100));
  field("👤 Alan", order.name);
  field("🆔 User ID", order.public_id, "code");
  field("🕘 Saat", time(event === "statusChange" ? at : order.created_at));
  add("\n\n");
  add("DGN-" + order.number, "code");
  add(" · " + (payments[payment] || "Naməlum"), "italic");
  if (event !== "newOrder") field("📋 Status", statuses[status] || status);
  if (methods[order.payment_method])
    field("💳 Ödəniş üsulu", methods[order.payment_method]);
  return result;
}

export function walletMessage(p, at) {
  const { field, result } = message(
    p.delta > 0 ? "🟢 Balans artırıldı" : "🔻 Balansdan vəsait çıxıldı",
  );
  field("👤 Müştəri", p.customerName);
  field("🆔 User ID", p.customerId, "code");
  field("💸 Dəyişiklik", (p.delta > 0 ? "+" : "") + price(p.delta / 100));
  field("💰 Yeni balans", price(p.after / 100));
  field("🧾 Əməliyyat ID", p.walletOperationId, "code");
  field("🕘 Saat", time(at));
  return result;
}

const catalogTitles = {
  stockOut: "🔴 Stok bitdi",
  restock: "🟢 Yenidən stokda",
  newProduct: "✨ Yeni məhsul",
  priceChange: "🏷️ Qiymət yeniləndi",
  campaign: "🎁 Yeni kampaniya",
};
export function catalogMessage(event, p, url) {
  const { result, field, add } = message(catalogTitles[event] || "🔔 Yenilik");
  if (event === "campaign") {
    field("🎯 Kampaniya", p.name);
    if (p.description) add("\n" + clean(p.description, 300), "italic");
  } else {
    field("📦 Məhsul", p.name);
    field("💰 Qiymət", price(p.price));
    if (p.oldPrice > p.price) {
      field("🏷️ Əvvəlki qiymət", price(p.oldPrice), "strikethrough");
      field("🔥 Endirim", Math.round((1 - p.price / p.oldPrice) * 100) + "%");
    }
    field("📊 Stok", p.inStock ? "Mövcuddur" : "Bitib");
  }
  add("\n\n");
  add(
    event === "campaign" ? "🔗 Kampaniyaya bax" : "🔗 Məhsula bax",
    "text_link",
    { url },
  );
  return result;
}
export function ordersMessage(rows) {
  const { result, add } = message("📋 Son sifarişlər");
  if (!rows.length) add("\nSifariş yoxdur.", "italic");
  for (const o of rows) {
    add("\n🧾 ");
    add("DGN-" + o.number, "code");
    add(" · ");
    add(price(o.total_cents / 100), "bold");
    add("\n" + statuses[o.status] + " · " + payments[o.payment_status] + "\n");
  }
  return result;
}
export function commandMessage(text, success = false) {
  const { result, add } = message(
    success ? "✅ Sifariş yeniləndi" : "⚠️ Əməliyyat tamamlanmadı",
  );
  add("\n" + clean(text, 1000));
  return result;
}
export function helpMessage() {
  const { result, add } = message("🤖 Sifariş botu");
  for (const [cmd, desc] of [
    ["/orders", "Son sifarişlər"],
    ["/order DGN-123", "Sifariş məlumatı"],
    ["/accept DGN-123", "Qəbul et"],
    [
      "/status DGN-123 preparing|delivering|completed|cancelled|failed [qeyd]",
      "Statusu dəyiş",
    ],
  ]) {
    add("\n" + desc + "\n");
    add(cmd, "code");
  }
  return result;
}
export function statusName(status) {
  return statuses[status] || status;
}

const securityTitles = {
  page_view: "👁️ Admin səhifəsi açıldı",
  login_failed: "⚠️ Yanlış admin şifrəsi",
  login_success: "✅ Admin girişi uğurlu oldu",
  login_blocked: "⛔ Admin girişi bloklandı",
  mfa_failed: "❌ 2FA təsdiqi uğursuz oldu",
  mfa_success: "🔐 2FA təsdiqi uğurlu oldu",
  suspicious_activity: "🚨 Şübhəli admin aktivliyi",
  telegram_test: "✅ Telegram bağlantısı hazırdır",
};
export function securityMessage(row) {
  const { field, result, add } = message(
    "DIGIONE · " +
      (securityTitles[row.event_type] || "🔐 Təhlükəsizlik hadisəsi"),
  );
  const test = row.event_type === "telegram_test";
  if (test) add("\nAdmin panelindən test bildirişi", "italic");
  else
    field(
      "📋 Nəticə",
      {
        success: "Uğurlu",
        failed: "Uğursuz",
        blocked: "Bloklandı",
        sent: "Göndərildi",
      }[row.status] || "Qeyd edildi",
    );
  field("🌐 IP", row.ip || "Naməlum", "spoiler");
  field(
    "📍 Məkan",
    [row.city, row.country].filter(Boolean).join(", ") || "Naməlum",
    "spoiler",
  );
  if (!test) {
    field("💻 Cihaz", row.device + " · " + row.operating_system);
    field("🌍 Brauzer", row.browser);
    field("🔢 Ardıcıl uğursuz cəhd", row.failures);
  }
  field("🕘 Saat (Bakı)", time(row.created_at));
  return result;
}
