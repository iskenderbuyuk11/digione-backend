import { z } from "zod";
import { fail } from "./db.js";

const product = z.string().trim().min(1).max(200);
const time = z.string().datetime({ offset: true }).nullable();
export const offerList = z
  .array(
    z
      .object({
        id: z.string().uuid(),
        mainId: product,
        productId: product,
        enabled: z.boolean(),
        startsAt: time,
        endsAt: time,
        kind: z.enum(["standard", "price", "percent"]),
        value: z.number().finite().min(0).max(1000000),
      })
      .refine(
        (r) =>
          r.mainId !== r.productId &&
          (!r.startsAt ||
            !r.endsAt ||
            Date.parse(r.startsAt) < Date.parse(r.endsAt)) &&
          (r.kind === "standard"
            ? r.value === 0
            : r.value >= 0.01 && (r.kind !== "percent" || r.value < 100)),
      ),
  )
  .max(150)
  .refine(
    (rows) =>
      new Set(rows.map((r) => r.id)).size === rows.length &&
      new Set(rows.map((r) => JSON.stringify([r.mainId, r.productId]))).size ===
        rows.length,
  );

export function activeOffers(policy, cartIds, now = Date.now()) {
  const byTarget = new Map();
  if (!policy.enabled) return byTarget;
  for (const r of policy.offers || []) {
    if (
      !r.enabled ||
      !cartIds.has(r.mainId) ||
      byTarget.has(r.productId) ||
      (r.startsAt && Date.parse(r.startsAt) > now) ||
      (r.endsAt && Date.parse(r.endsAt) <= now)
    )
      continue;
    byTarget.set(r.productId, r);
  }
  return byTarget;
}

// Same rule for recommendations, quote and payment. Do not increase a better catalog price.
export function offerPrice(rule, cents) {
  if (!rule || rule.kind === "standard") return cents;
  return Math.min(
    cents,
    Math.max(
      1,
      Math.round(
        rule.kind === "price"
          ? rule.value * 100
          : (cents * (100 - rule.value)) / 100,
      ),
    ),
  );
}

export function checkOfferCosts(rules, rows) {
  const products = new Map(rows.map((p) => [p.id, p.data]));
  for (const rule of rules) {
    const p = products.get(rule.productId);
    if (!p || !products.has(rule.mainId))
      fail(422, "Təklifdəki məhsul tapılmadı.");
    if (!rule.enabled) continue;
    for (const v of p.variants?.length ? p.variants : [p]) {
      if (v.active === false) continue;
      const cost = Math.round(Number(v.costPrice ?? p.costPrice ?? 0) * 100);
      if (offerPrice(rule, Math.round(v.price * 100)) < cost)
        fail(422, `${p.name} üçün təklif maya dəyərindən aşağıdır.`);
    }
  }
}
