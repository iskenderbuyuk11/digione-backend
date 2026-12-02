import crypto from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { pool, transaction, fail, audit, notification } from "./db.js";
import { customerOnly, getConfig } from "./security.js";
import { balance } from "./commerce.js";
import { playerId } from "./pubg.js";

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
    Object.freeze({ ...prize, index, active: prize.weight > 0 }),
  ),
);
export function selectWheelPrize(draw = crypto.randomInt(100)) {
  if (!Number.isInteger(draw) || draw < 0 || draw >= 100)
    throw new Error("Invalid wheel draw");
  let cumulative = 0;
  for (const prize of wheelPrizes) {
    cumulative += prize.weight;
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
    day: String(row.spin_day).slice(0, 10),
  };
}
async function available() {
  if ((await getConfig("settings")).maintenance)
    fail(503, "Texniki xidmət zamanı çarx müvəqqəti bağlıdır.");
}
export async function wheelState(customerId) {
  const time = await clock();
  const rows = (
    await pool.query(
      "SELECT *,spin_day::text AS spin_day FROM lucky_spins WHERE customer_id=$1 ORDER BY created_at DESC,id LIMIT 30",
      [customerId],
    )
  ).rows;
  const current = rows.find((row) => row.spin_day === time.day);
  return {
    day: time.day,
    canSpin: !current,
    serverNow: time.now,
    nextAvailableAt: current ? time.next_at : null,
    currentSpin: current ? record(current) : null,
    history: rows.map(record),
    bonusBalance: await balance(customerId),
    mode: "live",
  };
}
export async function spinWheel(
  customer,
  input = {},
  { draw = () => crypto.randomInt(100) } = {},
) {
  await available();
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      input.requestId || "",
    )
  )
    fail(422, "Əməliyyat açarı etibarlı deyil. Pəncərəni yenidən açın.");
  return transaction(async (client) => {
    if (
      !(
        await client.query(
          "SELECT id FROM customers WHERE id=$1 AND active FOR UPDATE",
          [customer.id],
        )
      ).rowCount
    )
      fail(401, "Hesabınıza yenidən daxil olun.");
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
          "SELECT 1 FROM lucky_spins WHERE customer_id=$1 AND spin_day=$2",
          [customer.id, time.day],
        )
      ).rowCount
    )
      fail(
        409,
        "Bugünkü pulsuz şansından artıq istifadə etmisən. Növbəti gün yenidən yoxla.",
      );
    const prize = selectWheelPrize(draw()),
      id = crypto.randomUUID();
    let couponCode = "",
      couponId = null,
      couponExpiry = null,
      points = 0;
    if (prize.kind === "bonus") points = prize.amount * 100;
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
export async function claimWheelUc(customerId, id, value) {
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
luckyWheel.get("/catalog", async (req, res) =>
  res.json({
    prizes: wheelPrizes,
    mode: "live",
    timezone: "Asia/Baku",
    reset: "midnight",
    serverNow: (await clock()).now,
  }),
);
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
