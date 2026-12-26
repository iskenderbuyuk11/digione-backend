import crypto from "node:crypto";
import { Router } from "express";
import { pool, transaction, audit, notification, fail } from "./db.js";
import { encrypt, decrypt } from "./security.js";

export const extensionSections = [
  "families",
  "family-bonuses",
  "gifts",
  "upsell",
  "telegram-catalog",
  "telegram-orders",
];
export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern = /^[a-f0-9]{64}$/;
const hashToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");
const newToken = () => crypto.randomBytes(32).toString("hex");
const safeName = (value) =>
  typeof value === "string" &&
  !/[\u0000-\u001f\u007f]/.test(value) &&
  value.trim().length >= 3 &&
  value.trim().length <= 60;
export async function extensionPolicy(section, client = pool) {
  return (
    (
      await client.query(
        "SELECT data FROM extension_settings WHERE section=$1",
        [section],
      )
    ).rows[0]?.data || {}
  );
}
export function checkoutExtensionFingerprint(input) {
  const familyBonus = Number(input.familyBonus || 0);
  if (
    !Number.isSafeInteger(familyBonus) ||
    familyBonus < 0 ||
    familyBonus > 100000000
  )
    fail(422, "Ailə bonusu düzgün deyil.");
  const gift =
    input.gift === undefined || input.gift === null || input.gift === false
      ? null
      : giftInput(input.gift);
  return { ...(familyBonus ? { familyBonus } : {}), ...(gift ? { gift } : {}) };
}
function giftInput(input) {
  if (
    !input ||
    typeof input !== "object" ||
    !["account", "link"].includes(input.mode) ||
    (input.anonymous !== undefined && typeof input.anonymous !== "boolean") ||
    (input.message !== undefined &&
      (typeof input.message !== "string" || input.message.length > 500))
  )
    fail(422, "Hədiyyə məlumatlarını yoxlayın.");
  const recipientId =
    input.mode === "account"
      ? String(input.recipientId || "")
          .trim()
          .toLowerCase()
      : null;
  if (
    (recipientId && !uuidPattern.test(recipientId) && !/^[1-9]\d{5,17}$/.test(recipientId)) ||
    (input.mode === "account" && !recipientId)
  )
    fail(422, "Alıcının DIGIONE hesab ID-si düzgün deyil.");
  return {
    mode: input.mode,
    recipientId,
    anonymous: input.anonymous === true,
    message: (input.message || "").trim(),
  };
}
export async function validateGift(customer, input, items, client) {
  if (input === undefined || input === null || input === false) return null;
  const gift = giftInput(input);
  if (!(await extensionPolicy("gifts", client)).enabled)
    fail(409, "Hədiyyə xidməti hazırda bağlıdır.");
  if (
    items.some(
      (i) =>
        i.delivery !== "automatic" || i.subscriptionPlan || i.requiresGameId || i.loginTopup,
    )
  )
    fail(
      422,
      "Hədiyyə yalnız avtomatik çatdırılan rəqəmsal kod məhsulları üçün mümkündür. Abunəlik və ID yükləmə məhsullarını ayırın.",
    );
  if (gift.recipientId) {
    const recipient = (await client.query(
      uuidPattern.test(gift.recipientId)
        ? "SELECT id FROM customers WHERE id=$1 AND active"
        : "SELECT id FROM customers WHERE public_id=$1 AND active",
      [gift.recipientId],
    )).rows[0];
    if (!recipient || recipient.id === customer.id) fail(422, "Alıcının hesabı etibarlı deyil.");
    gift.recipientId = recipient.id;
  }
  return gift;
}
export async function insertGift(client, order, gift) {
  if (!gift) return;
  const token = gift.mode === "link" ? newToken() : null;
  const row = (
    await client.query(
      "INSERT INTO order_gifts(order_id,sender_id,recipient_id,mode,anonymous,message,token_hash,token_ciphertext) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [
        order.id,
        order.customer_id,
        gift.recipientId,
        gift.mode,
        gift.anonymous,
        gift.message,
        token ? hashToken(token) : null,
        token ? encrypt(token) : null,
      ],
    )
  ).rows[0];
  await audit(
    client,
    { id: order.customer_id },
    "gift_created",
    "order_gifts",
    row.id,
    { orderId: order.id, mode: gift.mode },
  );
}
export async function notifyGiftReady(client, order) {
  const gift = (
    await client.query(
      "SELECT id,recipient_id FROM order_gifts WHERE order_id=$1 AND status='ready'",
      [order.id],
    )
  ).rows[0];
  if (gift?.recipient_id)
    await notification(client, {
      customerId: gift.recipient_id,
      kind: "system",
      title: "Yeni hədiyyə",
      message: "Profilinizdəki Hədiyyələr bölməsindən hədiyyənizi qəbul edin.",
    });
}

async function membership(client, customerId, lock = false) {
  return (
    (
      await client.query(
        `SELECT f.*,m.joined_at FROM family_members m JOIN families f ON f.id=m.family_id WHERE m.customer_id=$1${lock ? " FOR UPDATE OF f" : ""}`,
        [customerId],
      )
    ).rows[0] || null
  );
}
async function lockCustomer(client, customerId) {
  if (
    !(
      await client.query(
        "SELECT id FROM customers WHERE id=$1 AND active FOR UPDATE",
        [customerId],
      )
    ).rowCount
  )
    fail(401, "Hesab aktiv deyil.");
}
export async function familyCheckout(
  client,
  customerId,
  spend,
  subtotal,
  remainingMargin,
  lock = false,
) {
  const [familyPolicy, bonusPolicy] = await Promise.all([
    extensionPolicy("families", client),
    extensionPolicy("family-bonuses", client),
  ]);
  const family =
    familyPolicy.enabled && bonusPolicy.enabled
      ? await membership(client, customerId, lock)
      : null;
  const enabled = family?.active;
  const canSpend =
    !!enabled &&
    (bonusPolicy.spendRole === "all" || family.owner_id === customerId);
  const cap = canSpend
    ? Math.max(
        0,
        Math.min(
          family.balance_points,
          Math.floor(
            (subtotal * Number(bonusPolicy.maxSpendPercent || 0)) / 100,
          ),
          remainingMargin,
          subtotal - 1,
        ),
      )
    : 0;
  if (spend > cap)
    fail(422, "Ailə bonusu balansına və istifadə limitinə uyğun deyil.");
  return {
    familyId: enabled ? family.id : null,
    percent: enabled ? Number(bonusPolicy.earnPercent || 0) : 0,
    spend,
    cap,
  };
}
// Credits first settle previously reversed earnings. Refunds can never create a negative spendable balance.
export function familyBalanceAfter(balance, debt, amount) {
  const net = balance - debt + amount;
  return { balance: Math.max(0, net), debt: Math.max(0, -net) };
}
async function familyMovement(client, order, amount, kind) {
  if (!order.family_id || !amount) return;
  const family = (
    await client.query(
      "SELECT balance_points,debt_points FROM families WHERE id=$1 FOR UPDATE",
      [order.family_id],
    )
  ).rows[0];
  if (!family) fail(409, "Ailə hesabı tapılmadı.");
  const key = `${kind}:${order.id}`;
  if (
    (
      await client.query(
        "SELECT 1 FROM family_bonus_ledger WHERE source_key=$1",
        [key],
      )
    ).rowCount
  )
    return;
  if (
    kind === "spent" &&
    (family.balance_points < -amount || family.debt_points > 0)
  )
    fail(409, "Ailə balansı kifayət etmir.");
  const result = familyBalanceAfter(
    family.balance_points,
    family.debt_points,
    amount,
  );
  await client.query(
    "UPDATE families SET balance_points=$2,debt_points=$3 WHERE id=$1",
    [order.family_id, result.balance, result.debt],
  );
  await client.query(
    "INSERT INTO family_bonus_ledger(family_id,customer_id,order_id,source_key,amount,kind,balance_after,debt_after) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      order.family_id,
      order.customer_id,
      order.id,
      key,
      amount,
      kind,
      result.balance,
      result.debt,
    ],
  );
}
export const spendFamilyBonus = (client, order) =>
  familyMovement(client, order, -order.family_bonus_spent, "spent");
export const releaseFamilyBonus = (client, order) =>
  familyMovement(client, order, order.family_bonus_spent, "released");
export async function earnFamilyBonus(client, order, personalEarned) {
  const amount = Math.max(
    0,
    Math.min(
      Math.round(
        (order.total_cents * Number(order.family_bonus_percent || 0)) / 100,
      ),
      Math.max(0, Number(order.bonus_cap_cents || 0) - personalEarned),
    ),
  );
  await familyMovement(client, order, amount, "earned");
}
export async function refundFamilyBonus(client, order) {
  const row = (
    await client.query(
      "SELECT amount FROM family_bonus_ledger WHERE source_key=$1",
      [`earned:${order.id}`],
    )
  ).rows[0];
  if (row) await familyMovement(client, order, -row.amount, "refunded");
}

export const customerExtensions = Router();
customerExtensions.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
customerExtensions.get("/features", async (req, res) => {
  const [families, bonus, gifts, upsell] = await Promise.all(
    ["families", "family-bonuses", "gifts", "upsell"].map((section) =>
      extensionPolicy(section),
    ),
  );
  const family = await membership(pool, req.customer.id);
  res.json({
    families: !!families.enabled,
    gifts: !!gifts.enabled,
    upsell: !!upsell.enabled,
    familyBonus:
      family && family.active && families.enabled && bonus.enabled
        ? {
            balance: family.balance_points,
            maxSpendPercent: bonus.maxSpendPercent,
            canSpend:
              bonus.spendRole === "all" || family.owner_id === req.customer.id,
          }
        : null,
  });
});
customerExtensions.get("/family", async (req, res) => {
  const family = await membership(pool, req.customer.id),
    policy = await extensionPolicy("families"),
    bonus = await extensionPolicy("family-bonuses");
  if (!family)
    return res.json({ family: null, enabled: !!policy.enabled, bonus });
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1));
  const members = (
    await pool.query(
      "SELECT c.id,c.name,m.joined_at FROM family_members m JOIN customers c ON c.id=m.customer_id WHERE m.family_id=$1 ORDER BY m.joined_at",
      [family.id],
    )
  ).rows;
  const ledger = (
    await pool.query(
      "SELECT l.id,l.amount,l.kind,l.balance_after,l.debt_after,l.created_at,c.name,o.number FROM family_bonus_ledger l LEFT JOIN customers c ON c.id=l.customer_id LEFT JOIN orders o ON o.id=l.order_id WHERE l.family_id=$1 ORDER BY l.id DESC LIMIT 51 OFFSET $2",
      [family.id, (page - 1) * 50],
    )
  ).rows;
  res.json({
    family,
    members,
    ledger: ledger.slice(0, 50),
    hasMore: ledger.length > 50,
    page,
    enabled: !!policy.enabled,
    bonus,
    isOwner: family.owner_id === req.customer.id,
  });
});
customerExtensions.post("/family", async (req, res) => {
  if (!safeName(req.body.name)) fail(422, "Ailə adı 3–60 simvol olmalıdır.");
  if (!(await extensionPolicy("families")).enabled)
    fail(409, "Ailə sistemi bağlıdır.");
  try {
    const family = await transaction(async (client) => {
      await lockCustomer(client, req.customer.id);
      if (await membership(client, req.customer.id))
        fail(409, "Artıq bir ailəyə üzvsünüz.");
      const row = (
        await client.query(
          "INSERT INTO families(name,owner_id) VALUES($1,$2) RETURNING *",
          [req.body.name.trim(), req.customer.id],
        )
      ).rows[0];
      await client.query(
        "INSERT INTO family_members(customer_id,family_id) VALUES($1,$2)",
        [req.customer.id, row.id],
      );
      await audit(client, req.customer, "family_created", "families", row.id);
      return row;
    });
    res.status(201).json(family);
  } catch (error) {
    if (error.code === "23505") fail(409, "Ailə adı artıq istifadə olunur.");
    throw error;
  }
});
customerExtensions.post("/family/invites", async (req, res) => {
  if (!(await extensionPolicy("families")).enabled)
    fail(409, "Ailə sistemi bağlıdır.");
  const token = newToken();
  await transaction(async (client) => {
    const family = await membership(client, req.customer.id, true);
    if (!family?.active || family.owner_id !== req.customer.id)
      fail(403, "Yalnız ailə sahibi dəvət yarada bilər.");
    await client.query(
      "UPDATE family_invites SET revoked_at=now() WHERE family_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
      [family.id],
    );
    await client.query(
      "INSERT INTO family_invites(family_id,token_hash,created_by,expires_at) VALUES($1,$2,$3,now()+interval '48 hours')",
      [family.id, hashToken(token), req.customer.id],
    );
    await audit(
      client,
      req.customer,
      "family_invite_created",
      "families",
      family.id,
    );
  });
  res.status(201).json({ token, expiresInHours: 48 });
});
customerExtensions.delete("/family/invites", async (req, res) => {
  await transaction(async (client) => {
    const family = await membership(client, req.customer.id, true);
    if (!family || family.owner_id !== req.customer.id)
      fail(403, "Ailə sahibi tələb olunur.");
    await client.query(
      "UPDATE family_invites SET revoked_at=now() WHERE family_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
      [family.id],
    );
    await audit(
      client,
      req.customer,
      "family_invites_revoked",
      "families",
      family.id,
    );
  });
  res.json({ ok: true });
});
customerExtensions.post("/family/join", async (req, res) => {
  if (!tokenPattern.test(req.body.token || ""))
    fail(422, "Dəvət kodu düzgün deyil.");
  await transaction(async (client) => {
    const policy = await extensionPolicy("families", client);
    if (!policy.enabled) fail(409, "Ailə sistemi bağlıdır.");
    await lockCustomer(client, req.customer.id);
    if (await membership(client, req.customer.id))
      fail(409, "Artıq bir ailəyə üzvsünüz.");
    const candidate = (
      await client.query(
        "SELECT family_id FROM family_invites WHERE token_hash=$1",
        [hashToken(req.body.token)],
      )
    ).rows[0];
    if (!candidate) fail(404, "Dəvət etibarlı deyil.");
    const family = (
      await client.query(
        "SELECT * FROM families WHERE id=$1 AND active FOR UPDATE",
        [candidate.family_id],
      )
    ).rows[0];
    if (!family) fail(409, "Ailə aktiv deyil.");
    const invite = (
      await client.query(
        "SELECT id FROM family_invites WHERE token_hash=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>now() FOR UPDATE",
        [hashToken(req.body.token)],
      )
    ).rows[0];
    if (!invite) fail(409, "Dəvət istifadə olunub və ya vaxtı bitib.");
    if (
      Number(
        (
          await client.query(
            "SELECT count(*) FROM family_members WHERE family_id=$1",
            [family.id],
          )
        ).rows[0].count,
      ) >= Number(policy.maxMembers || 10)
    )
      fail(409, "Ailə üzv limiti dolub.");
    await client.query(
      "INSERT INTO family_members(customer_id,family_id) VALUES($1,$2)",
      [req.customer.id, family.id],
    );
    await client.query(
      "UPDATE family_invites SET used_at=now(),used_by=$2 WHERE id=$1",
      [invite.id, req.customer.id],
    );
    await audit(client, req.customer, "family_joined", "families", family.id);
  });
  res.json({ ok: true });
});
customerExtensions.delete("/family/members/:id", async (req, res) => {
  if (!uuidPattern.test(req.params.id)) fail(404, "Üzv tapılmadı.");
  await transaction(async (client) => {
    const family = await membership(client, req.customer.id, true);
    if (
      !family ||
      (family.owner_id !== req.customer.id && req.params.id !== req.customer.id)
    )
      fail(403, "İcazə yoxdur.");
    if (req.params.id === family.owner_id)
      fail(409, "Ailə sahibi ailədən çıxarıla bilməz.");
    if (
      !(
        await client.query(
          "DELETE FROM family_members WHERE family_id=$1 AND customer_id=$2",
          [family.id, req.params.id],
        )
      ).rowCount
    )
      fail(404, "Üzv tapılmadı.");
    await audit(
      client,
      req.customer,
      "family_member_removed",
      "families",
      family.id,
      { memberId: req.params.id },
    );
  });
  res.json({ ok: true });
});
customerExtensions.patch("/family/owner/:id", async (req, res) => {
  if (!uuidPattern.test(req.params.id)) fail(404, "Üzv tapılmadı.");
  await transaction(async (client) => {
    const family = await membership(client, req.customer.id, true);
    if (!family?.active || family.owner_id !== req.customer.id)
      fail(403, "Yalnız ailə sahibi bu əməliyyatı edə bilər.");
    if (
      !(
        await client.query(
          "SELECT 1 FROM family_members m JOIN customers c ON c.id=m.customer_id WHERE m.family_id=$1 AND m.customer_id=$2 AND c.active",
          [family.id, req.params.id],
        )
      ).rowCount
    )
      fail(404, "Aktiv üzv tapılmadı.");
    await client.query("UPDATE families SET owner_id=$2 WHERE id=$1", [
      family.id,
      req.params.id,
    ]);
    await client.query(
      "UPDATE family_invites SET revoked_at=now() WHERE family_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
      [family.id],
    );
    await audit(
      client,
      req.customer,
      "family_owner_changed",
      "families",
      family.id,
      { ownerId: req.params.id },
    );
  });
  res.json({ ok: true });
});
customerExtensions.delete("/family", async (req, res) => {
  await transaction(async (client) => {
    const family = await membership(client, req.customer.id, true);
    if (!family || family.owner_id !== req.customer.id)
      fail(403, "Ailə sahibi tələb olunur.");
    if (
      family.balance_points ||
      family.debt_points ||
      Number(
        (
          await client.query(
            "SELECT count(*) FROM family_members WHERE family_id=$1",
            [family.id],
          )
        ).rows[0].count,
      ) > 1 ||
      (
        await client.query(
            "SELECT 1 FROM orders WHERE family_id=$1 AND (payment_status='paid' OR status NOT IN ('completed','cancelled','failed','refunded')) LIMIT 1",
          [family.id],
        )
      ).rowCount
    )
      fail(
        409,
          "Ailəni bağlamaq üçün digər üzvlər, açıq və ya ödənilmiş sifarişlər və bonus qalığı olmamalıdır.",
      );
    await client.query(
      "UPDATE family_invites SET revoked_at=now() WHERE family_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
      [family.id],
    );
    await client.query("DELETE FROM family_members WHERE family_id=$1", [
      family.id,
    ]);
    await client.query("UPDATE families SET active=false WHERE id=$1", [
      family.id,
    ]);
    await audit(client, req.customer, "family_closed", "families", family.id);
  });
  res.json({ ok: true });
});

customerExtensions.get("/gifts", async (req, res) => {
  const id = req.customer.id,
    page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1)),
    filter = String(req.query.filter || "all");
  if (
    ![
      "all",
      "sent",
      "received",
      "pending",
      "ready",
      "claimed",
      "failed",
      "cancelled",
      "refunded",
    ].includes(filter)
  )
    fail(422, "Filtr düzgün deyil.");
  const rows = (
    await pool.query(
      `SELECT g.id,g.order_id,g.sender_id,g.recipient_id,g.mode,g.anonymous,g.message,g.status,g.claimed_at,g.created_at,g.ready_at,g.token_ciphertext,o.number,o.total_cents,c.name AS sender_name,
    (SELECT jsonb_agg(jsonb_build_object('name',i.name,'quantity',i.quantity)) FROM order_items i WHERE i.order_id=g.order_id) AS items
    FROM order_gifts g JOIN confirmed_orders o ON o.id=g.order_id JOIN customers c ON c.id=g.sender_id WHERE (g.sender_id=$1 OR (g.recipient_id=$1 AND g.status<>'pending')) AND ($2='all' OR ($2='sent' AND g.sender_id=$1) OR ($2='received' AND g.recipient_id=$1) OR g.status=$2) ORDER BY g.created_at DESC,g.id DESC LIMIT 51 OFFSET $3`,
      [id, filter, (page - 1) * 50],
    )
  ).rows;
  res.json({
    rows: rows
      .slice(0, 50)
      .map(
        ({
          token_ciphertext,
          sender_id,
          recipient_id,
          anonymous,
          sender_name,
          ...g
        }) => ({
          ...g,
          direction: sender_id === id ? "sent" : "received",
          senderName:
            sender_id === id ? "Siz" : anonymous ? "Anonim" : sender_name,
          recipientId: sender_id === id ? recipient_id : undefined,
          anonymous,
          token:
            sender_id === id && g.status === "ready" && token_ciphertext
              ? decrypt(token_ciphertext)
              : undefined,
        }),
      ),
    page,
    hasMore: rows.length > 50,
    enabled: !!(await extensionPolicy("gifts")).enabled,
  });
});
customerExtensions.post("/gifts/claim", async (req, res) => {
  const { token, id } = req.body;
  if (
    !(typeof token === "string" && tokenPattern.test(token)) &&
    !(typeof id === "string" && uuidPattern.test(id))
  )
    fail(422, "Hədiyyə məlumatı düzgün deyil.");
  const giftId = await transaction(async (client) => {
    const claimByToken = typeof token === "string" && tokenPattern.test(token);
    const pick = (
      await client.query(
        `SELECT id,order_id FROM order_gifts WHERE ${claimByToken ? "token_hash=$1" : "id=$1 AND recipient_id=$2"}`,
        claimByToken ? [hashToken(token)] : [id, req.customer.id],
      )
    ).rows[0];
    if (!pick) fail(404, "Hədiyyə tapılmadı.");
    const order = (
      await client.query(
        "SELECT id,status,payment_status FROM orders WHERE id=$1 FOR UPDATE",
        [pick.order_id],
      )
    ).rows[0];
    const gift = (
      await client.query("SELECT * FROM order_gifts WHERE id=$1 FOR UPDATE", [
        pick.id,
      ])
    ).rows[0];
    if (
      order.status !== "completed" ||
      order.payment_status !== "paid" ||
      gift.status !== "ready" ||
      gift.sender_id === req.customer.id ||
      (gift.recipient_id && gift.recipient_id !== req.customer.id) ||
      (claimByToken && gift.mode !== "link")
    )
      fail(409, "Hədiyyə qəbul edilə bilməz.");
    await client.query(
      "UPDATE order_gifts SET recipient_id=$2,status='claimed',claimed_at=now(),token_ciphertext=NULL WHERE id=$1",
      [gift.id, req.customer.id],
    );
    await audit(client, req.customer, "gift_claimed", "order_gifts", gift.id, {
      orderId: order.id,
    });
    await notification(client, {
      customerId: gift.sender_id,
      kind: "system",
      title: "Hədiyyə qəbul edildi",
      message: "Göndərdiyiniz hədiyyə alıcı tərəfindən qəbul edildi.",
    });
    return gift.id;
  });
  res.json({ id: giftId, ok: true });
});
customerExtensions.get("/gifts/:id/codes", async (req, res) => {
  if (!uuidPattern.test(req.params.id)) fail(404, "Hədiyyə tapılmadı.");
  const rows = (
    await pool.query(
      "SELECT i.product_id,i.ciphertext FROM inventory_codes i JOIN order_gifts g ON g.order_id=i.order_id JOIN orders o ON o.id=g.order_id WHERE g.id=$1 AND g.recipient_id=$2 AND g.status='claimed' AND o.status='completed' AND o.payment_status='paid' AND i.state='delivered'",
      [req.params.id, req.customer.id],
    )
  ).rows;
  if (!rows.length) fail(404, "Hədiyyə tapılmadı.");
  res.json({
    codes: rows.map((row) => ({
      productId: row.product_id,
      code: decrypt(row.ciphertext),
    })),
  });
});
