import { pool, notification } from "./db.js";
import { getConfig } from "./security.js";

export const loyaltyLevels = [
  ["standard", "Standart", 0],
  ["premium", "Premium", 100],
  ["elite", "Elite", 500],
  ["vip", "VIP", 1500],
];

export function loyaltyTiers(config = {}) {
  return loyaltyLevels.map(([id, name, initial]) => ({
    id,
    name,
    thresholdCents:
      id === "standard"
        ? 0
        : Math.round(100 * Number(config[id + "Threshold"] ?? initial)),
    bonusPercent: Number(config[id + "BonusPercent"] || 0),
    discountPercent: Number(config[id + "DiscountPercent"] || 0),
  }));
}

export function loyaltyProgress(spentCents, config) {
  const tiers = loyaltyTiers(config);
  const index = tiers.findLastIndex((t) => spentCents >= t.thresholdCents);
  const current = tiers[Math.max(0, index)],
    next = tiers[index + 1] || null;
  return {
    ...current,
    spentCents,
    next,
    remainingCents: next ? next.thresholdCents - spentCents : 0,
    progress: next
      ? Math.min(
          100,
          Math.max(
            0,
            ((spentCents - current.thresholdCents) /
              (next.thresholdCents - current.thresholdCents)) *
              100,
          ),
        )
      : 100,
  };
}

export async function loyaltyFor(customerId, client = pool, config) {
  const { rows } = await client.query(
    "SELECT coalesce(sum(total_cents),0) AS spent FROM orders WHERE customer_id=$1 AND status='completed' AND payment_status='paid'",
    [customerId],
  );
  return loyaltyProgress(
    Number(rows[0].spent),
    config || (await getConfig("bonus", client)),
  );
}

export async function lockLoyalty(client, customerId) {
  await client.query(
    "SELECT pg_advisory_xact_lock_shared(hashtextextended('loyalty-policy',0))",
  );
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    "loyalty:" + customerId,
  ]);
}

// Serialize policy edits with qualifying order transitions, including refunds.
export async function lockLoyaltyPolicy(client) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('loyalty-policy',0))",
  );
}

export async function notifyPolicyUpgrades(client, previous, updated) {
  const thresholds = (config) =>
    loyaltyTiers(config)
      .slice(1)
      .map((t) => t.thresholdCents);
  const old = thresholds(previous),
    next = thresholds(updated);
  if (old.every((value, i) => value === next[i])) return;
  if ((await getConfig("settings", client)).notificationsEnabled === false)
    return;
  await client.query(
    `WITH spending AS (
    SELECT customer_id, sum(total_cents) AS total FROM orders WHERE status='completed' AND payment_status='paid' GROUP BY customer_id
  ), ranks AS (
    SELECT s.customer_id,
      (SELECT count(*) FROM unnest($1::bigint[]) AS limit_cents WHERE total >= limit_cents) AS previous_rank,
      (SELECT count(*) FROM unnest($2::bigint[]) AS limit_cents WHERE total >= limit_cents) AS next_rank
    FROM spending s JOIN customers c ON c.id=s.customer_id AND c.active
  ) INSERT INTO notifications(customer_id,kind,title,message)
    SELECT customer_id,'system','Yeni hesab səviyyəsi', 'Təbriklər! Hesabınız ' || CASE next_rank WHEN 1 THEN 'Premium' WHEN 2 THEN 'Elite' ELSE 'VIP' END || ' səviyyəsinə yüksəldi.'
    FROM ranks WHERE next_rank > previous_rank`,
    [old, next],
  );
}

export async function notifyLevelIncrease(client, customerId, before, config) {
  const after = await loyaltyFor(customerId, client, config);
  if (after.thresholdCents > before.thresholdCents)
    await notification(client, {
      customerId,
      kind: "system",
      title: "Yeni hesab səviyyəsi",
      message: `Təbriklər! Hesabınız ${after.name} səviyyəsinə yüksəldi.`,
    });
  return after;
}

// Existing coupon and bonus rules are preserved, and the sale never goes below cost.
export function loyaltyReduction(subtotal, margin, coupon, percentage) {
  return Math.max(
    0,
    Math.min(
      Math.round(((subtotal - coupon) * percentage) / 100),
      margin - coupon,
      subtotal - coupon - 1,
    ),
  );
}
