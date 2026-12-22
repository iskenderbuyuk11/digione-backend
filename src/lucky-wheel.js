import { recordLegal, assertWheelReviewed, legalLock } from "./legal-core.js";
import {
  wheelPrizes,
  getWheelSettings,
  wheelEligibility,
  wheelRuntime,
} from "./wheel-settings.js";
import crypto from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { pool, transaction, fail, audit, notification } from "./db.js";
import { customerOnly, getConfig } from "./security.js";
import { balance } from "./commerce.js";
import { playerId } from "./pubg.js";

export { wheelPrizes } from "./wheel-settings.js";
export function selectWheelPrize(
  draw = crypto.randomInt(10000) / 100,
  prizes = wheelPrizes,
) {
  if (!Number.isFinite(draw) || draw < 0 || draw >= 100)
    throw new Error("Invalid wheel draw");
  let cumulative = 0;
  for (const prize of prizes) {
    cumulative += prize.active ? prize.weight : 0;
    if (draw < cumulative) return prize;
  }
  throw new Error("Wheel probabilities must total 100");
}
async function clock(client = pool) {
  return (
    await client.query(`WITH clock AS (SELECT clock_timestamp() AS at)
    SELECT at AS now,(at AT TIME ZONE 'Asia/Baku')::date::text AS day,
    (((at AT TIME ZONE 'Asia/Baku')::date+1)::timestamp AT TIME ZONE 'Asia/Baku') AS next_at FROM clock`)
  ).rows[0];
}
function record(row) {
  return {
    id: row.id,
    prize: row.prize,
    bonusPoints: row.bonus_points,
    couponCode: row.coupon_code,
    couponExpiresAt: row.coupon_expires_at,
    claimStatus: row.claim_status,
    playerId: row.player_id,
    claimedAt: row.claimed_at,
    createdAt: row.created_at,
    campaignVersion: row.campaign_version ?? null,
    day: String(row.spin_day).slice(0, 10),
  };
}
async function available() {
  if ((await getConfig("settings")).maintenance)
    fail(503, "Texniki xidmət zamanı çarx müvəqqəti bağlıdır.");
}
export async function wheelState(customerId) {
  let legallyEnabled = true;
  try {
    await assertWheelReviewed();
  } catch {
    legallyEnabled = false;
  }
  const settings = await getWheelSettings();
  const runtime = wheelRuntime(settings);
  const eligibility = await wheelEligibility(customerId, settings);
  const time = await clock();
  const counts = (
    await pool.query(
      "SELECT count(*) FILTER(WHERE spin_day=$2::date)::int AS today,count(*) FILTER(WHERE created_at >= (date_trunc('week',now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku'))::int AS week FROM lucky_spins WHERE customer_id=$1",
      [customerId, time.day],
    )
  ).rows[0];
  const rows = (
    await pool.query(
      "SELECT *,spin_day::text AS spin_day FROM lucky_spins WHERE customer_id=$1 ORDER BY created_at DESC,id LIMIT 30",
      [customerId],
    )
  ).rows;
  const current = rows.find((row) => row.spin_day === time.day);
  const lastReward=rows.find(row=>row.prize.kind!=='empty') || (rows.length===30 ? (await pool.query("SELECT *,spin_day::text AS spin_day FROM lucky_spins WHERE customer_id=$1 AND prize->>'kind'<>'empty' ORDER BY created_at DESC,id LIMIT 1",[customerId])).rows[0] : null);
  return {
    lastReward:lastReward?record(lastReward):null,
    day: time.day,
    canSpin:
      runtime.enabled &&
      legallyEnabled &&
      eligibility.eligible &&
      counts.today < settings.dailyLimit &&
      counts.week < settings.weeklyLimit,
    enabled: runtime.enabled && legallyEnabled,
    status: runtime.status,
    legalReviewPending: !legallyEnabled,
    dailyLimit: settings.dailyLimit,
    eligibility,
    spinsToday: counts.today,
    spinsThisWeek: counts.week,
    remainingSpins:
      runtime.enabled && legallyEnabled && eligibility.eligible
        ? Math.max(
            0,
            Math.min(
              settings.dailyLimit - counts.today,
              settings.weeklyLimit - counts.week,
            ),
          )
        : 0,
    serverNow: time.now,
    nextAvailableAt: !runtime.enabled
      ? settings.startsAt || null
      : counts.week >= settings.weeklyLimit
        ? (
            await pool.query(
              "SELECT ((date_trunc('week',now() AT TIME ZONE 'Asia/Baku')+interval '1 week') AT TIME ZONE 'Asia/Baku') AS at",
            )
          ).rows[0].at
        : counts.today >= settings.dailyLimit
          ? time.next_at
          : null,
    currentSpin: current ? record(current) : null,
    history: rows.map(record),
    bonusBalance: await balance(customerId),
    mode: "live",
  };
}
export async function spinWheel(
  customer,
  input = {},
  { draw = () => crypto.randomInt(10000) / 100 } = {},
) {
  await available();
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      input.requestId || "",
    )
  )
    fail(422, "Əməliyyat açarı etibarlı deyil. Pəncərəni yenidən açın.");
  return transaction(async (client) => {
    await legalLock(client);
    if (!wheelRuntime(await getWheelSettings(client)).enabled)
      fail(403, "Bu funksiya hazırda hazırlanır. Real iştirak deaktivdir.");
    await assertWheelReviewed(client);
    await recordLegal(
      client,
      "wheel",
      { type: "customer", id: customer.id },
      input.legal,
    );
    if (
      !(
        await client.query(
          "SELECT id FROM customers WHERE id=$1 AND active FOR UPDATE",
          [customer.id],
        )
      ).rowCount
    )
      fail(401, "Hesabınıza yenidən daxil olun.");
    const settings = await getWheelSettings(client, true);
    const time = await clock(client);
    const previous = (
      await client.query(
        "SELECT *,spin_day::text AS spin_day FROM lucky_spins WHERE customer_id=$1 AND request_id=$2",
        [customer.id, input.requestId],
      )
    ).rows[0];
    if (previous)
      return {
        spin: record(previous),
        replayed: true,
        serverNow: time.now,
        nextAvailableAt: time.next_at,
      };
    if (
      (
        await client.query(
          "SELECT count(*)::int AS count FROM lucky_spins WHERE customer_id=$1 AND spin_day=$2",
          [customer.id, time.day],
        )
      ).rows[0].count >= settings.dailyLimit
    )
      fail(
        409,
        "Bugünkü pulsuz şansından artıq istifadə etmisən. Növbəti gün yenidən yoxla.",
      );
    if (!settings.enabled) fail(503, "Şans çarxı hazırda deaktivdir.");
    const weeklyCount = (
      await client.query(
        "SELECT count(*)::int AS n FROM lucky_spins WHERE customer_id=$1 AND created_at>=(date_trunc('week',now() AT TIME ZONE 'Asia/Baku') AT TIME ZONE 'Asia/Baku')",
        [customer.id],
      )
    ).rows[0].n;
    if (weeklyCount >= settings.weeklyLimit)
      fail(409, "Həftəlik iştirak limitinə çatmısınız.");
    const eligibility = await wheelEligibility(customer.id, settings, client);
    if (!eligibility.eligible)
      fail(
        403,
        "İştirak üçün gündəlik və ya həftəlik alış-veriş şərtini yerinə yetirin.",
      );
    const selected = selectWheelPrize(draw(), settings.prizes);
    if (selected.quantity === 0)
      fail(409, "Bu mükafatın ehtiyatı bitib. Kampaniya yenilənməlidir.");
    const prize = {
        ...selected,
        ...(selected.kind === "bonus"
          ? { valueCents: Math.round(selected.amount * 100) }
          : {}),
      },
      id = crypto.randomUUID();
    let couponCode = "",
      couponId = null,
      couponExpiry = null,
      points = 0;
    if (prize.kind === "bonus") points = Math.round(prize.amount * 100);
    if (prize.kind === "coupon") {
      couponId = crypto.randomUUID();
      couponCode =
        "WHEEL-" + crypto.randomBytes(8).toString("hex").toUpperCase();
      couponExpiry = new Date(new Date(time.now).getTime() + 30 * 86400000);
      await client.query(
        "INSERT INTO entities(collection,id,data) VALUES('coupons',$1,$2)",
        [
          couponId,
          {
            name: "Şans çarxı · " + prize.name,
            code: couponCode,
            type: "percent",
            value: prize.amount,
            active: true,
            minimum: 0,
            usageLimit: 1,
            perCustomerLimit: 1,
            customerId: customer.id,
            productIds: [],
            categoryIds: [],
            startsAt: new Date(time.now).toISOString(),
            endsAt: couponExpiry.toISOString(),
            order: 0,
          },
        ],
      );
    }
    const row = (
      await client.query(
        `INSERT INTO lucky_spins(id,customer_id,request_id,spin_day,prize_key,prize,bonus_points,coupon_id,coupon_code,coupon_expires_at,claim_status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *,spin_day::text AS spin_day`,
        [
          id,
          customer.id,
          input.requestId,
          time.day,
          prize.key,
          prize,
          points,
          couponId,
          couponCode,
          couponExpiry,
          prize.kind === "uc" ? "unclaimed" : "none",
        ],
      )
    ).rows[0];
    await client.query(
      "UPDATE lucky_spins SET campaign_version=$2 WHERE id=$1",
      [id, settings.campaignVersion],
    );
    row.campaign_version = settings.campaignVersion;
    if (selected.quantity != null) {
      await client.query(
        "UPDATE entities SET data=jsonb_set(data,'{prizes}',$1::jsonb)||CASE WHEN $2 THEN '{\"enabled\":false,\"status\":\"inactive\"}'::jsonb ELSE '{}'::jsonb END,updated_at=now() WHERE collection='wheel' AND id='main'",
        [
          JSON.stringify(
            settings.prizes.map((p) =>
              p.key === selected.key ? { ...p, quantity: p.quantity - 1 } : p,
            ),
          ),
          selected.quantity === 1,
        ],
      );
    }
    if (points)
      await client.query(
        "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,$2,$3,$4)",
        [customer.id, points, "Şans çarxı: " + prize.name, "wheel:" + id],
      );
    if (prize.kind !== "empty")
      await notification(client, {
        customerId: customer.id,
        kind: "bonus",
        title: "Şans çarxından mükafat!",
        message:
          prize.name +
          " qazandın. Mükafatını çarx tarixçəsindən görə bilərsən.",
      });
    await audit(client, null, "wheel_spun", "lucky_spins", id, {
      customerId: customer.id,
      prize: prize.key,
    });
    return {
      spin: record(row),
      replayed: false,
      serverNow: time.now,
      nextAvailableAt: time.next_at,
    };
  });
}
export async function hasUnclaimedWheelPrize(customerId) {
  if (!wheelRuntime(await getWheelSettings()).enabled) return false;
  return (await pool.query("SELECT 1 FROM lucky_spins WHERE customer_id=$1 AND claim_status='unclaimed' AND prize->>'kind'='uc' LIMIT 1", [customerId])).rowCount > 0;
}
export async function claimWheelUc(customerId, id, value) {
  if (!wheelRuntime(await getWheelSettings()).enabled)
    fail(403, "Real mükafat əməliyyatları hazırda deaktivdir.");
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      id || "",
    )
  )
    fail(404, "Mükafat tapılmadı.");
  const player = playerId(value);
  return transaction(async (client) => {
    const row = (
      await client.query(
        "SELECT *,spin_day::text AS spin_day FROM lucky_spins WHERE id=$1 AND customer_id=$2 FOR UPDATE",
        [id, customerId],
      )
    ).rows[0];
    if (!row) fail(404, "Mükafat tapılmadı.");
    if (row.prize.kind !== "uc")
      fail(422, "Bu mükafat UC tələbi üçün uyğun deyil.");
    if (row.claim_status === "requested") {
      if (row.player_id !== player)
        fail(409, "Bu mükafat üçün ID artıq göndərilib.");
      return { spin: record(row), replayed: true };
    }
    const updated = (
      await client.query(
        "UPDATE lucky_spins SET claim_status='requested',player_id=$2,claimed_at=now() WHERE id=$1 RETURNING *,spin_day::text AS spin_day",
        [id, player],
      )
    ).rows[0];
    await notification(client, {
      title: "Şans çarxı · UC tələbi",
      message:
        row.prize.name + " · PUBG Mobile ID: " + player + " · Tələb: " + id,
    });
    await audit(client, null, "wheel_uc_requested", "lucky_spins", id, {
      customerId,
    });
    return { spin: record(updated), replayed: false };
  });
}
export const luckyWheel = Router();
const limit = rateLimit({
  windowMs: 60000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Çox sayda cəhd edildi. Bir az sonra yenidən yoxla." },
});
luckyWheel.get("/catalog", async (req, res) => {
  const settings = await getWheelSettings();
  let legallyEnabled = true;
  try {
    await assertWheelReviewed();
  } catch {
    legallyEnabled = false;
  }
  res.json({
    settings: { ...settings, prizes: undefined, campaignVersion: undefined },
    status: wheelRuntime(settings).status,
    prizes: settings.prizes
      .filter((p) => p.active && p.weight > 0)
      .map(({ weight, ...p }) => p),
    rules: settings.prizes
      .filter((p) => p.active)
      .map((p) => ({ name: p.name, probability: p.weight })),
    enabled: wheelRuntime(settings).enabled && legallyEnabled,
    legalReviewPending: !legallyEnabled,
    dailyLimit: settings.dailyLimit,
    dailyMinimum: settings.dailyMinimum,
    weeklyMinimum: settings.weeklyMinimum,
    mode: "live",
    timezone: "Asia/Baku",
    reset: "midnight",
    serverNow: (await clock()).now,
  });
});
luckyWheel.get("/state", customerOnly, async (req, res) =>
  res.json(await wheelState(req.customer.id)),
);
luckyWheel.post("/spin", customerOnly, limit, async (req, res) => {
  const result = await spinWheel(req.customer, req.body);
  res.status(result.replayed ? 200 : 201).json(result);
});
luckyWheel.post("/spins/:id/claim", customerOnly, limit, async (req, res) =>
  res.json(
    await claimWheelUc(req.customer.id, req.params.id, req.body?.playerId),
  ),
);
