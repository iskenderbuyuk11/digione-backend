import test from "node:test";
import assert from "node:assert/strict";
import {
  orderMessage,
  securityMessage,
  catalogMessage,
  walletMessage,
  ordersMessage,
  helpMessage,
} from "../src/telegram-format.js";

const date = "2026-12-23T08:10:44Z";
const example = {
  number: 456,
  public_id: "100232",
  name: "Müştəri 💛 <b>Ali</b>",
  status: "pending",
  payment_status: "unpaid",
  payment_method: "manual",
  total_cents: 4264,
  created_at: date,
  items: [
    {
      name: "ElevenLabs & MiniMax AI Səs Kreditləri (CDK)",
      quantity: 1,
      variant_name: "1,000,000 Kredit (Ömürlük / Lifetime)",
    },
  ],
};
function spans({ text, entities }, type) {
  let end = 0;
  for (const e of entities) {
    assert.ok(
      e.offset >= end && e.length > 0 && e.offset + e.length <= text.length,
    );
    end = e.offset + e.length;
    assert.ok(text.slice(e.offset, end).isWellFormed());
  }
  return entities
    .filter((e) => e.type === type)
    .map((e) => text.slice(e.offset, e.offset + e.length));
}
test("New order mirrors the reference and uses the public ID and original Baku time", () => {
  const m = orderMessage(example, "newOrder");
  assert.deepEqual(m.text.split("\n").slice(0, 8), [
    "✅ Yeni rəqəmsal sifariş",
    "",
    "📦 Məhsul: ElevenLabs & MiniMax AI Səs Kreditləri (CDK)",
    "⏳ Müddət/seçim: 1,000,000 Kredit (Ömürlük / Lifetime)",
    "💰 Qiymət: 42.64 AZN",
    "👤 Alan: Müştəri 💛 <b>Ali</b>",
    "🆔 User ID: 100232",
    "🕘 Saat: 23.12.2026, 12:10:44",
  ]);
  assert.deepEqual(spans(m, "code"), ["100232", "DGN-456"]);
  assert.ok(spans(m, "bold").includes("⏳ Müddət/seçim:"));
  assert.match(m.text, /Ödənilməyib/);
});
test("Duration, multiple items, status snapshot and Telegram size bounds", () => {
  const items = [
    {
      name: "Abunəlik",
      variant_name: "Premium",
      quantity: 2,
      duration: 3,
      unit: "month",
    },
    ...Array(60).fill({
      name: "📦".repeat(140),
      quantity: 1,
      variant_name: "🎲".repeat(111),
    }),
  ];
  const m = orderMessage(
    { ...example, items },
    "statusChange",
    { status: "completed", paymentStatus: "paid" },
    "2026-12-23T20:01:02Z",
  );
  assert.match(m.text, /Abunəlik × 2/);
  assert.match(m.text, /Premium · 3 ay/);
  assert.match(m.text, /24.12.2026, 00:01:02/);
  assert.match(m.text, /Təhvil verildi/);
  assert.ok(m.text.isWellFormed() && m.text.length <= 4096);
  assert.ok(spans(m, "code").includes("DGN-456"));
});
test("Each security notification hides the entire IPv6 address and location independently", () => {
  const ip = "2001:db8::f",
    city = "Bakı 🇦🇿",
    country = "Azərbaycan";
  for (const event_type of [
    "page_view",
    "login_failed",
    "login_success",
    "login_blocked",
    "mfa_failed",
    "mfa_success",
    "suspicious_activity",
    "telegram_test",
  ]) {
    const m = securityMessage({
      event_type,
      ip,
      city,
      country,
      device: "Mobil",
      operating_system: "Android",
      browser: "Chrome",
      failures: 0,
      created_at: date,
    });
    assert.deepEqual(spans(m, "spoiler"), [ip, city + ", " + country]);
    const visible = m.entities
      .filter((e) => e.type === "spoiler")
      .reverse()
      .reduce(
        (s, e) => s.slice(0, e.offset) + s.slice(e.offset + e.length),
        m.text,
      );
    assert.match(visible, /🌐 IP:/);
    assert.match(visible, /📍 Məkan:/);
    assert.ok(![ip, city, country].some((t) => visible.includes(t)));
  }
});
test("Catalog, wallet and command replies carry Telegram formatting", () => {
  const url = "https://digione.az/product/qa";
  const p = {
    price: 12,
    oldPrice: 15,
    name: "Ad".repeat(180),
    inStock: true,
    description: "X".repeat(400),
  };
  for (const key of [
    "campaign",
    "newProduct",
    "stockOut",
    "restock",
    "priceChange",
  ]) {
    const m = catalogMessage(key, p, url);
    assert.ok(m.text.length <= 1024);
    assert.equal(m.entities.at(-1).url, url);
    assert.equal(spans(m, "text_link").length, 1);
    if (key !== "campaign")
      assert.deepEqual(spans(m, "strikethrough"), ["15.00 AZN"]);
  }
  const w = walletMessage(
    {
      delta: -345,
      after: 770,
      customerName: "Ad",
      customerId: "123",
      walletOperationId: "abc",
    },
    date,
  );
  assert.match(w.text, /-3.45 AZN/);
  assert.deepEqual(spans(w, "code"), ["123", "abc"]);
  assert.equal(spans(helpMessage(), "code").length, 4);
  assert.deepEqual(spans(ordersMessage([example]), "code"), ["DGN-456"]);
});
