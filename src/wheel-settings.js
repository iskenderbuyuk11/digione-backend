import { pool, fail } from "./db.js";
import { z } from "zod";
import { config } from "./config.js";
export function wheelRuntime(settings, now = Date.now()) {
  const inWindow =
    (!settings.startsAt || Date.parse(settings.startsAt) <= now) &&
    (!settings.endsAt || Date.parse(settings.endsAt) > now);
  const enabled =
    config.rewardsParticipation &&
    settings.enabled &&
    settings.status === "active" &&
    inWindow;
  return {
    enabled,
    status: !config.rewardsParticipation
      ? "coming_soon"
      : !inWindow
        ? "inactive"
        : settings.status,
    participationReleased: config.rewardsParticipation,
  };
}
export const wheelPrizes = Object.freeze(
  [
    {
      key: "iphone",
      name: "iPhone 18 Pro Max",
      short: "iPhone 18",
      kind: "inactive",
      weight: 0,
      art: "phone",
      color: "#3d3559",
    },
    {
      key: "watch",
      name: "Apple Watch",
      short: "Apple Watch",
      kind: "inactive",
      weight: 0,
      art: "watch",
      color: "#343d57",
    },
    {
      key: "bonus20",
      name: "20 AZN bonus",
      short: "20 AZN",
      kind: "bonus",
      amount: 20,
      weight: 5,
      art: "coins",
      color: "#7656ad",
    },
    {
      key: "bonus10",
      name: "10 AZN bonus",
      short: "10 AZN",
      kind: "bonus",
      amount: 10,
      weight: 5,
      art: "coins",
      color: "#365f9f",
    },
    {
      key: "coupon5",
      name: "5% endirim kuponu",
      short: "5% endirim",
      kind: "coupon",
      amount: 5,
      weight: 10,
      art: "ticket",
      color: "#6e448e",
    },
    {
      key: "coupon15",
      name: "15% endirim kuponu",
      short: "15% endirim",
      kind: "coupon",
      amount: 15,
      weight: 10,
      art: "ticket",
      color: "#386c86",
    },
    {
      key: "uc60",
      name: "60 UC",
      short: "60 UC",
      kind: "uc",
      amount: 60,
      weight: 20,
      art: "uc",
      color: "#80602f",
    },
    {
      key: "uc10",
      name: "10 UC",
      short: "10 UC",
      kind: "uc",
      amount: 10,
      weight: 20,
      art: "uc",
      color: "#5b539f",
    },
    {
      key: "empty",
      name: "Boş",
      short: "Boş",
      kind: "empty",
      weight: 30,
      art: "orbit",
      color: "#354d68",
    },
  ].map((prize, index) =>
    Object.freeze({
      ...prize,
      color: index % 2 ? "#181818" : "#ffd600",
      index,
      active: prize.weight > 0,
    }),
  ),
);

export const defaultWheel = {
  enabled: false,
  status: "coming_soon",
  statusMessage:
    "Bu funksiya hazırda hazırlanır. Tezliklə istifadənizə təqdim olunacaq.",
  weeklyLimit: 7,
  eligibilityRule: "any",
  startsAt: "",
  endsAt: "",
  legalDocument: "/legal/campaign-rules",
  title: "Şans çarxı",
  description:
    "Alış-verişini yeni imkanlara çevir. İştirak şərtlərini və mükafatlarını bir yerdə izlə.",
  buttonText: "Çarxı fırlat",
  resultText: "Mükafatın hazırdır",
  animationSeconds: 6,
  logo: "/assets/brands/digione-mark-light.png",
  soundEnabled: false,
  dailyLimit: 1,
  dailyMinimum: 5,
  weeklyMinimum: 25,
  prizes: wheelPrizes,
};
export function validateWheel(input) {
  const prize = z.object({
    key: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    name: z.string().trim().min(1).max(100),
    short: z.string().trim().min(1).max(24),
    kind: z.enum(["bonus", "coupon", "uc", "empty", "inactive"]),
    amount: z.number().min(0).max(100000).multipleOf(0.01).optional(),
    valueCents: z.number().int().min(0).max(100000000).optional(),
    weight: z.number().min(0).max(100).multipleOf(0.01),
    active: z.boolean(),
    quantity: z.number().int().min(0).max(1000000).nullable().optional(),
    art: z.enum(["phone", "watch", "coins", "ticket", "uc", "orbit", "spin"]),
    color: z.string().regex(/^#[a-f0-9]{6}$/i),
    image: z
      .string()
      .max(2048)
      .regex(/^(?:\/uploads\/[a-z0-9_.-]+)?$/i)
      .optional(),
  });
  const result = z
    .object({
      enabled: z.boolean(),
      status: z
        .enum(["active", "inactive", "maintenance", "coming_soon"])
        .default("coming_soon"),
      statusMessage: z
        .string()
        .trim()
        .max(300)
        .default(defaultWheel.statusMessage),
      weeklyLimit: z.number().int().min(1).max(140).default(7),
      eligibilityRule: z.enum(["any", "both"]).default("any"),
      startsAt: z
        .union([z.literal(""), z.iso.datetime({ offset: true })])
        .default(""),
      endsAt: z
        .union([z.literal(""), z.iso.datetime({ offset: true })])
        .default(""),
      legalDocument: z
        .string()
        .regex(/^\/legal(?:\/[a-z0-9-]+)?$/)
        .default("/legal/campaign-rules"),
      title: z.string().trim().min(1).max(100).default(defaultWheel.title),
      description: z.string().trim().max(500).default(defaultWheel.description),
      buttonText: z
        .string()
        .trim()
        .min(1)
        .max(40)
        .default(defaultWheel.buttonText),
      resultText: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .default(defaultWheel.resultText),
      animationSeconds: z.number().min(2).max(15).default(6),
      logo: z
        .string()
        .regex(/^\/(?:assets\/[a-zA-Z0-9_./-]+|uploads\/[a-zA-Z0-9_.-]+)$/)
        .max(300)
        .default(defaultWheel.logo),
      soundEnabled: z.boolean().default(false),
      dailyLimit: z.number().int().min(1).max(20),
      dailyMinimum: z.number().min(0).max(10000),
      weeklyMinimum: z.number().min(0).max(10000),
      prizes: z.array(prize).min(2).max(24),
    })
    .safeParse(input);
  if (!result.success)
    fail(422, "Mükafatın adı, rəngi, məbləği, ehtimalı və limitləri yoxlayın.");
  const v = result.data;
  if (v.prizes.some((p) => p.active && p.weight > 0 && p.quantity === 0))
    fail(
      422,
      "Aktiv mükafatın mövcud sayı sıfır ola bilməz. Ehtiyatı artırın və ya mükafatı deaktiv edin.",
    );
  if (v.startsAt && v.endsAt && Date.parse(v.endsAt) <= Date.parse(v.startsAt))
    fail(422, "Bitmə tarixi başlanğıcdan sonra olmalıdır.");
  if (new Set(v.prizes.map((p) => p.key)).size !== v.prizes.length)
    fail(422, "Mükafat açarları təkrar ola bilməz.");
  v.prizes = v.prizes.map((p, index) => ({
    ...p,
    index,
    active: p.active && p.weight > 0,
  }));
  if (
    v.prizes.some(
      (p) =>
        p.active &&
        (p.kind === "inactive" ||
          (["bonus", "coupon", "uc"].includes(p.kind) && !(p.amount > 0)) ||
          (p.kind === "coupon" && p.amount > 100) ||
          (p.kind === "bonus" && p.amount > 1000) ||
          (p.kind === "uc" && !Number.isInteger(p.amount))),
    )
  )
    fail(422, "Mükafat növü və məbləği uyğun deyil.");
  if (
    Math.round(
      v.prizes.filter((p) => p.active).reduce((sum, p) => sum + p.weight, 0) *
        100,
    ) !== 10000
  )
    fail(422, "Aktiv mükafatların ehtimallarının cəmi 100% olmalıdır.");
  return v;
}
export async function getWheelSettings(client = pool, lock = false) {
  const row = (
    await client.query(
      "SELECT data,version FROM entities WHERE collection='wheel' AND id='main' AND deleted_at IS NULL" +
        (lock ? " FOR UPDATE" : ""),
    )
  ).rows[0];
  return row
    ? {
        ...defaultWheel,
        ...row.data,
        campaignVersion: row.version,
        prizes: (row.data.prizes || wheelPrizes).map((p, index) => ({
          ...p,
          index,
          active: p.active && p.weight > 0,
        })),
      }
    : defaultWheel;
}
export async function wheelEligibility(customerId, settings, client = pool) {
  const r = (
    await client.query(
      `SELECT coalesce(sum(total_cents) FILTER(WHERE coalesce(completed_at,paid_at,created_at)>=(date_trunc('day',now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku')),0) AS daily,coalesce(sum(total_cents),0) AS weekly FROM orders WHERE customer_id=$1 AND status='completed' AND payment_status='paid' AND coalesce(completed_at,paid_at,created_at)>=(date_trunc('week',now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku')`,
      [customerId],
    )
  ).rows[0];
  const daily = Number(r.daily),
    weekly = Number(r.weekly),
    dailyTarget = Math.round(settings.dailyMinimum * 100),
    weeklyTarget = Math.round(settings.weeklyMinimum * 100);
  return {
    dailyCents: daily,
    weeklyCents: weekly,
    dailyTargetCents: dailyTarget,
    weeklyTargetCents: weeklyTarget,
    dailyRemainingCents: Math.max(0, dailyTarget - daily),
    weeklyRemainingCents: Math.max(0, weeklyTarget - weekly),
    eligible:
      settings.eligibilityRule === "both"
        ? daily >= dailyTarget && weekly >= weeklyTarget
        : daily >= dailyTarget || weekly >= weeklyTarget,
  };
}
