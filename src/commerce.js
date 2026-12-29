import {paymentOptions,pricePayment} from "./payment-pricing.js";
import {
  subscriptionPlan,
  applyPaidSubscriptions,
  createRenewalOrder,
  refundSubscriptionPeriods,
} from "./product-subscriptions.js";
import { cartIdentity, selectVariant } from "./catalog-core.js";
import { extensionPolicy } from "./commerce-extensions.js";
import { activeOffers,offerPrice } from "./upsell.js";
import { recordLegal, validateLegal } from "./legal-core.js";
import crypto from "node:crypto";
import { pool, transaction, audit, notification, fail } from "./db.js";
import { getConfig, encrypt, decrypt, hmac } from "./security.js";
import { categoryGame, categoryPlayerIdRequired } from "./pubg.js";
import { loginDetails, validateGameAccount, gameAccountFingerprint } from "./game-profiles.js";
import { loyaltyFor, loyaltyReduction, lockLoyalty, notifyLevelIncrease } from "./loyalty.js";
import { checkoutExtensionFingerprint, familyCheckout, spendFamilyBonus, earnFamilyBonus, releaseFamilyBonus, refundFamilyBonus, validateGift, insertGift, notifyGiftReady } from "./commerce-extensions.js";
import { walletAmount, debitWallet, refundWallet } from "./wallet.js";
import { fpayAvailable, refundFpay } from "./fpay.js";
import { epointAvailable, epointWidgetAvailable } from "./epoint.js";
export const cents = (value) => {
  const n = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(n) || n < 0 || n > 100000000)
    fail(422, "Məbləğ etibarlı deyil.");
  return n;
};
export const effective = (data) =>
  data.active !== false &&
  (!data.startsAt || new Date(data.startsAt) <= new Date()) &&
  (!data.endsAt || new Date(data.endsAt) > new Date());
export async function discountPrice(
  product,
  client = pool,
  configuredRules = null,
) {
  let price = cents(product.price);
  const base = cents(product.oldPrice || product.price);
  const rules =
    configuredRules ||
    (
      await client.query(
        "SELECT data FROM entities WHERE collection='discounts' AND deleted_at IS NULL",
      )
    ).rows
      .map((r) => r.data)
      .filter(effective);
  for (const rule of rules) {
    if (
      (rule.productIds?.length || rule.categoryIds?.length) &&
      !rule.productIds?.includes(product.id) &&
      !rule.categoryIds?.includes(product.categoryId)
    )
      continue;
    const reduction =
      rule.type === "percent"
        ? Math.round((base * rule.value) / 100)
        : cents(rule.value);
    price = Math.min(
      price,
      Math.max(1, cents(product.costPrice || 0), base - reduction),
    );
  }
  return price;
}
export async function balance(customerId, client = pool) {
  return Number(
    (
      await client.query(
        "SELECT coalesce(sum(amount),0) AS balance FROM bonus_ledger WHERE customer_id=$1",
        [customerId],
      )
    ).rows[0].balance,
  );
}
export async function adjustBonus(client, customerId, amount, reason, actor) {
  if (
    !Number.isSafeInteger(amount) ||
    amount === 0 ||
    Math.abs(amount) > 10000000 ||
    String(reason || "").trim().length < 5
  )
    fail(422, "Bonus miqdarı və ən azı 5 simvolluq səbəb tələb olunur.");
  if (
    !(
      await client.query("SELECT id FROM customers WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", [
        customerId,
      ])
    ).rowCount
  )
    fail(404, "Müştəri tapılmadı.");
  if ((await balance(customerId, client)) + amount < 0)
    fail(422, "Bonus balansı mənfi ola bilməz.");
  await client.query(
    "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key,admin_id) VALUES($1,$2,$3,$4,$5)",
    [
      customerId,
      amount,
      reason.trim(),
      `adjustment:${crypto.randomUUID()}`,
      actor.id,
    ],
  );
  await audit(client, actor, "bonus_adjusted", "customers", customerId, {
    amount,
    reason,
  });
}
export async function importCodes(
  client,
  productId,
  codes,
  actor,
  variantSku = "",
) {
  const row = (
    await client.query(
      "SELECT data FROM entities WHERE collection='products' AND id=$1 AND deleted_at IS NULL FOR UPDATE",
      [productId],
    )
  ).rows[0];
  if (!row) fail(404, "Məhsul tapılmadı.");
  selectVariant(row.data, variantSku);
  const incoming = (
    Array.isArray(codes) ? codes : String(codes || "").split(/\r?\n/)
  )
    .map((c) => String(c).trim())
    .filter(Boolean);
  const list = [...new Set(incoming)];
  if (
    !list.length ||
    incoming.length > 2000 ||
    list.length > 2000 ||
    list.some((c) => c.length < 3 || c.length > 4096)
  )
    fail(422, "1–2000 kod daxil edin; hər kod ayrıca sətirdə olmalıdır.");
  let inserted = 0;
  for (const code of list) {
    const result = await client.query(
      "INSERT INTO inventory_codes(product_id,ciphertext,fingerprint,variant_sku) VALUES($1,$2,$3,$4) ON CONFLICT(fingerprint) DO NOTHING",
      [productId, encrypt(code), hmac(`inventory:${code}`), variantSku],
    );
    inserted += result.rowCount;
  }
  await audit(client, actor, "codes_imported", "inventory", productId, {
    inserted,
    duplicates: incoming.length - inserted,
  });
  return { inserted, duplicates: incoming.length - inserted };
}
function validateCartInput(input) {
  if (
    !input ||
    !Array.isArray(input.items) ||
    input.items.length < 1 ||
    input.items.length > 50 ||
    input.items.some(
      (i) =>
        !i ||
        typeof i.id !== "string" ||
        !Number.isSafeInteger(i.quantity) ||
        i.quantity < 1 ||
        i.quantity > 99,
    )
  )
    fail(422, "Səbətdə 1–50 məhsul və hər məhsuldan 1–99 ədəd ola bilər.");
}
async function prepareCart(customer, input, client, reserve = false) {
  validateCartInput(input);
  const rules = (
    await client.query(
      "SELECT data FROM entities WHERE collection='discounts' AND deleted_at IS NULL",
    )
  ).rows
    .map((r) => r.data)
    .filter(effective);
  const items = [];
  const seen = new Set();
  const offers = input.items.length>1
    ? activeOffers(await extensionPolicy("upsell",client),new Set(input.items.map(i=>cartIdentity(i.id).id)))
    : new Map();
  let subtotal = 0;
  for (const item of [...input.items].sort((a, b) =>
    String(a.id).localeCompare(String(b.id)),
  )) {
    const identity = cartIdentity(item.id);
    if (
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 99 ||
      seen.has(identity.key)
    )
      fail(422, "Məhsul miqdarı etibarlı deyil.");
    seen.add(identity.key);
    const row = (
      await client.query(
        `SELECT id,data FROM entities WHERE collection='products' AND id=$1 AND deleted_at IS NULL${reserve ? " FOR UPDATE" : ""}`,
        [identity.id],
      )
    ).rows[0];
    if (
      !row ||
      row.data.active === false ||
      (process.env.NODE_ENV === "production" && row.data.isSample === true)
    )
      fail(422, "Məhsul artıq mövcud deyil.");
    const category = (
      await client.query(
        "SELECT data FROM entities WHERE collection='categories' AND id=$1 AND deleted_at IS NULL",
        [row.data.categoryId],
      )
    ).rows[0];
    if (!category || category.data.active === false)
      fail(422, "Kateqoriya aktiv deyil.");
    const selected = selectVariant(row.data, identity.sku);
    const variantIndex = (row.data.variants || []).findIndex(
      (v) => v.sku === identity.sku,
    );
    const game = await categoryGame(client, row.data.categoryId, category.data);
    const requiresGameId = await categoryPlayerIdRequired(
        client,
        row.data.categoryId,
        category.data,
        row.data,
      );
    const gameAccount = reserve && row.data.loginTopup === true
        ? {game, login:loginDetails(input.loginAccounts?.[identity.key])}
        : reserve && requiresGameId
        ? validateGameAccount(game, input.gameAccounts?.[game] || (game === "pubg-mobile" ? input.gameAccount : null), customer.id)
        : {};
    const normal = await discountPrice(
      { ...selected, id: row.id },
      client,
      rules,
    );
    const automatic = row.data.delivery === "automatic";
    const rule=offers.get(row.id);
    const offered=offerPrice(rule,normal);
    const price=offered>=cents(selected.costPrice||0) ? offered : normal;
    if (price < cents(selected.costPrice || 0))
      fail(422, `${row.data.name}: satış qiyməti maya dəyərindən aşağıdır.`);
    let available;
    if (automatic) {
      available = (
        await client.query(
          `SELECT id FROM inventory_codes WHERE product_id=$1 AND variant_sku=$3 AND state='available' ORDER BY created_at,id LIMIT $2${reserve ? " FOR UPDATE SKIP LOCKED" : ""}`,
          [row.id, item.quantity, identity.sku],
        )
      ).rows;
      if (available.length < item.quantity)
        fail(409, `${row.data.name}: kifayət qədər aktiv kod yoxdur.`);
    } else if (Number(selected.stock || 0) < item.quantity)
      fail(409, `${row.data.name}: ehtiyat kifayət etmir.`);
    subtotal += price * item.quantity;
    items.push({
      ...selected,
      id: row.id,
      cartKey: identity.key,
      variantIndex,
      costCents: cents(selected.costPrice || 0),
      costRecorded:
        Number.isFinite(selected.costPrice) && selected.costPrice >= 0,
      quantity: item.quantity,
      unit: price,
      offerId: price===offered ? rule?.id : null,
      subscriptionPlan: subscriptionPlan(selected, normal),
      codes: available,
      gameAccount,
      requiresGameId,
    });
  }
  if (subtotal > 100000000) fail(422, "Səbətin məbləği limitdən böyükdür.");
  let reduction = 0,
    couponId = null;
  if (input.coupon) {
    const coupon = (
      await client.query(
        `SELECT id,data FROM entities WHERE collection='coupons' AND upper(data->>'code')=$1 AND deleted_at IS NULL${reserve ? " FOR UPDATE" : ""}`,
        [String(input.coupon).trim().toUpperCase()],
      )
    ).rows[0];
    if (!coupon || !effective(coupon.data))
      fail(422, "Promokod aktiv deyil və ya müddəti bitib.");
    const c = coupon.data;
    if (
      (c.customerId && c.customerId !== customer.id) ||
      subtotal < cents(c.minimum || 0)
    )
      fail(422, "Səbət promokod şərtlərinə uyğun deyil.");
    const count = await client.query(
      "SELECT count(*) AS total,count(*) FILTER(WHERE customer_id=$2) AS own FROM coupon_redemptions WHERE coupon_id=$1",
      [coupon.id, customer.id],
    );
    if (
      (c.usageLimit && Number(count.rows[0].total) >= c.usageLimit) ||
      (c.perCustomerLimit && Number(count.rows[0].own) >= c.perCustomerLimit)
    )
      fail(422, "Promokodun istifadə limiti bitib.");
    const eligible = items
      .filter(
        (p) =>
          !(c.productIds?.length || c.categoryIds?.length) ||
          c.productIds?.includes(p.id) ||
          c.categoryIds?.includes(p.categoryId),
      )
      .reduce((sum, p) => sum + p.unit * p.quantity, 0);
    if (!eligible) fail(422, "Promokod bu məhsullara aid deyil.");
    const eligibleMargin = items
      .filter(
        (p) =>
          !(c.productIds?.length || c.categoryIds?.length) ||
          c.productIds?.includes(p.id) ||
          c.categoryIds?.includes(p.categoryId),
      )
      .reduce(
        (sum, p) => sum + Math.max(0, p.unit - p.costCents) * p.quantity,
        0,
      );
    reduction = Math.min(
      eligibleMargin,
      eligible,
      c.type === "percent"
        ? Math.round((eligible * c.value) / 100)
        : cents(c.value),
    );
    couponId = coupon.id;
  }
  const bonus = await getConfig("bonus", client);
  const loyalty = await loyaltyFor(customer.id, client, bonus);
  const margin = items.reduce((sum, p) => sum + Math.max(0, p.unit - p.costCents) * p.quantity, 0);
  const loyaltyDiscount = loyaltyReduction(subtotal, margin, reduction, loyalty.discountPercent);
  reduction += loyaltyDiscount;
  const spent = Number(input.bonus || 0);
  if (!Number.isSafeInteger(spent) || spent < 0)
    fail(422, "Bonus miqdarı yanlışdır.");
  if (
    spent &&
    (!bonus.active ||
      spent < Number(bonus.minimumSpend || 0) ||
      spent > (await balance(customer.id, client)) ||
      spent >
        Math.floor(
          ((subtotal - reduction) * Number(bonus.maxSpendPercent || 0)) / 100,
        ))
  )
    fail(422, "Bonus istifadəsi limitə və ya balansa uyğun deyil.");
  if (reduction + spent > margin)
    fail(422, "Endirim və bonus məhsulların icazə verilən həddini aşır.");
  const extensions = checkoutExtensionFingerprint(input);
  const family = await familyCheckout(client, customer.id, extensions.familyBonus || 0, subtotal - reduction - spent, margin - reduction - spent, reserve);
  const gift = await validateGift(customer, extensions.gift, items, client);
  const total = subtotal - reduction - spent - family.spend;
  if (total <= 0) fail(422, "Sifarişin ödəniləcək məbləği müsbət olmalıdır.");
  return {
    items,
    subtotal,
    reduction,
    spent,
    total,
    couponId,
    loyaltyDiscount,
    loyaltyBonusPercent: loyalty.bonusPercent,
    bonusCap: Math.max(0, margin - reduction - spent - family.spend),
    family,
    gift,
  };
}
export async function quoteOrder(
  customer,
  input,
  { sandboxAvailable = false } = {},
) {
  return transaction(async (client) => {
    if (sandboxAvailable && (input.gift || Number(input.familyBonus))) fail(422,"Sınaq ödənişində ailə bonusu və hədiyyə istifadə edilmir.");
    const q = await prepareCart(customer, input, client);
    const settings = await getConfig("settings", client);
    const walletBalanceCents = await walletAmount(customer.id, client);
    const paymentMethods = sandboxAvailable ? [{id:"sandbox",name:"Test ödənişi · simulyasiya"}]
      : settings.maintenance ? [] : paymentOptions(q.total,walletBalanceCents,{cart:true});
    if (epointWidgetAvailable() && !sandboxAvailable && !settings.maintenance) {
      const card = paymentMethods.find(m => m.id === "epoint");
      paymentMethods.push({...card, id:"epoint_widget", name:"Apple Pay / Google Pay"});
    }
    const method = paymentMethods.find(m=>m.id===input.paymentMethod) ||
      paymentMethods.find(m=>m.available!==false) || paymentMethods[0];
    return {
      items: q.items.map((i) => ({
        id: i.cartKey,
        name: i.name,
        variantName: i.variantName,
        quantity: i.quantity,
        unitCents: i.unit,
      })),
      subtotalCents: q.subtotal,
      discountCents: q.reduction,
      loyaltyDiscountCents: q.loyaltyDiscount,
      bonusSpent: q.spent,
      familyBonusSpent: q.family.spend,
      familyBonusCap: q.family.cap,
      ...pricePayment(q.total,method?.id === "epoint_widget" ? "epoint" : method?.id),
      currency: "AZN",
      walletBalanceCents,
      paymentMethods,
      quotedAt: new Date().toISOString(),
    };
  });
}
export async function createOrder(customer, input) {
  if (input?.renewalSubscriptionId !== undefined) {
    if (input.gift || Number(input.familyBonus)) fail(422,"Abunəlik yenilənməsi sabit qiymətlə həyata keçirilir.");
    return createRenewalOrder(customer, input, payWalletOrder);
  }
  validateCartInput(input);
  const settings = await getConfig("settings");
  if (settings.maintenance)
    fail(503, "Texniki xidmət zamanı yeni sifariş qəbul edilmir.");
  if (input.paymentMethod === "sandbox")
    fail(403, "Test ödənişi üçün ayrıca sandbox rejimindən istifadə edin.");
  const useWallet = input.paymentMethod === "wallet";
  const useEpoint = input.paymentMethod === "epoint";
  const useFpay = input.paymentMethod === "fizza";
  const pricedPayment = useWallet || useEpoint || useFpay;
  if (useFpay && !fpayAvailable()) fail(503,"Fizza Pay əlçatan deyil.");
  if (input.paymentMethod && !["manual", "wallet", "epoint", "fizza"].includes(input.paymentMethod)) fail(422,"Ödəniş üsulu etibarlı deyil.");
  if (useEpoint && !epointAvailable()) fail(503, "Epoint ödənişi hazırda əlçatan deyil.");
  if (pricedPayment && (!Number.isSafeInteger(input.expectedTotalCents) || input.expectedTotalCents <= 0))
    fail(409, "Ödəniş məbləği təsdiqlənməyib. Səhifəni yeniləyin və yenidən cəhd edin.");
  if (
    !pricedPayment &&
    (!settings.manualPayments ||
      !String(settings.paymentInstructions || "").trim()) &&
    !(process.env.NODE_ENV === "test" && process.env.PAYMENT_WEBHOOK_SECRET)
  )
    fail(503, "Ödəniş üsulu hələ qoşulmayıb. Sifariş qəbul edilmir.");
  if (
    !Array.isArray(input.items) ||
    !input.items.length ||
    input.items.length > 50 ||
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.length < 16 ||
    input.idempotencyKey.length > 100
  )
    fail(422, "Səbət və əməliyyat açarı etibarlı deyil.");
  validateCartInput(input);
  const requestHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        items: input.items
          .map((i) => ({ id: cartIdentity(i.id).key, quantity: i.quantity }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        coupon: String(input.coupon || "")
          .trim()
          .toUpperCase(),
        bonus: Number(input.bonus || 0),
        ...(pricedPayment ? {paymentMethod:input.paymentMethod,expectedTotalCents:input.expectedTotalCents} : {}),
        ...gameAccountFingerprint(input),
        ...checkoutExtensionFingerprint(input),
      }),
    )
    .digest("hex");
  return transaction(async (client) => {
    await validateLegal(
      "checkout",
      { type: "customer", id: customer.id },
      input.legal,
      client,
    );
    const activeCustomer = await client.query(
      "SELECT id FROM customers WHERE id=$1 AND active FOR UPDATE",
      [customer.id],
    );
    if (!activeCustomer.rowCount) fail(403,"Hesab aktiv deyil.");
    const previous = (
      await client.query(
        "SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2",
        [customer.id, input.idempotencyKey],
      )
    ).rows[0];
    if (previous) {
      if (
        previous.renewal_subscription_id ||
        (previous.payment_method === "wallet") !== useWallet ||
        (previous.payment_method === "epoint") !== useEpoint ||
        (previous.payment_method === "fizza") !== useFpay ||
        (previous.request_hash && previous.request_hash !== requestHash)
      )
        fail(409, "Bu əməliyyat açarı başqa səbət üçün istifadə edilib.");
      return previous;
    }
    if (useFpay) {
      const profile = (await client.query("SELECT phone,name FROM customers WHERE id=$1",[customer.id])).rows[0];
      if (!profile?.name?.trim() || !profile.phone?.trim()) fail(422,"Fizza Pay üçün profilinizdə ad və telefon nömrəsini doldurun.");
    }
    const deferStock = useFpay || useEpoint;
    const { items, subtotal, reduction, spent, total:netTotal, couponId, bonusCap, loyaltyDiscount, loyaltyBonusPercent, family, gift } =
      await prepareCart(customer, input, client, true);
    const {totalCents:total,feeCents,feeBps}=pricePayment(netTotal,input.paymentMethod);
    if(pricedPayment && input.expectedTotalCents!==total) fail(409,"Yekun qiymət dəyişib. Yeni yekun məbləği yoxlayıb yenidən təsdiqləyin.");
    const order = (
      await client.query(
        "INSERT INTO orders(customer_id,subtotal_cents,discount_cents,bonus_spent,total_cents,coupon_id,idempotency_key,payment_method,bonus_cap_cents,request_hash,loyalty_discount_cents,loyalty_bonus_percent,family_id,family_bonus_spent,family_bonus_percent,fee_cents,fee_bps,stock_allocated) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *",
        [
          customer.id,
          subtotal,
          reduction,
          spent + family.spend,
          total,
          couponId,
          input.idempotencyKey,
          pricedPayment ? input.paymentMethod : settings.manualPayments ? "manual" : "webhook",
          bonusCap,
          requestHash,
          loyaltyDiscount,
          loyaltyBonusPercent,
          family.familyId,
          family.spend,
          family.percent,feeCents,feeBps,!deferStock,
        ],
      )
    ).rows[0];
    await spendFamilyBonus(client, order);
    await insertGift(client, order, gift);
    for (const item of items) {
      await client.query(
        "INSERT INTO order_items(order_id,product_id,name,category_id,quantity,unit_cents,bonus_per_unit,delivery,game_account,variant_sku,variant_name,cost_cents,cost_recorded,subscription_plan,upsell_offer_id,image) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
        [
          order.id,
          item.id,
          item.name,
          item.categoryId,
          item.quantity,
          item.unit,
          Number(item.bonus || 0),
          item.delivery || "manual",
          item.gameAccount,
          item.variantSku,
          item.variantName,
          item.costCents,
          item.costRecorded,
          item.subscriptionPlan,
          item.offerId,item.image || null,
        ],
      );
      if (!deferStock) await allocateStock(client, order.id, item);
    }
    if (couponId)
      await client.query(
        "INSERT INTO coupon_redemptions(coupon_id,order_id,customer_id) VALUES($1,$2,$3)",
        [couponId, order.id, customer.id],
      );
    if (spent)
      await client.query(
        "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key,order_id) VALUES($1,$2,$3,$4,$5)",
        [
          customer.id,
          -spent,
          "Sifarişdə istifadə",
          `spend:${order.id}`,
          order.id,
        ],
      );
    await client.query(
      "INSERT INTO order_history(order_id,status,note) VALUES($1,'pending','Müştəri tərəfindən yaradıldı')",
      [order.id],
    );
    await recordLegal(
      client,
      "checkout",
      { type: "customer", id: customer.id },
      input.legal,
      order.id,
      {
        idRequired: items.some(
          (i) => Object.keys(i.gameAccount || {}).length > 0,
        ),
      },
    );
    if (useWallet) {
      await payWalletOrder(client, order);
      return (await client.query("SELECT * FROM orders WHERE id=$1",[order.id])).rows[0];
    }
    return order;
  });
}

// Debit and payment confirmation share the checkout transaction. No external
// callback or administrator can confirm an unfunded wallet order.
export async function payWalletOrder(client, order) {
  if (order.payment_method !== "wallet" || order.payment_status !== "unpaid" || order.status !== "pending") fail(409,"Balans ödənişi üçün sifariş uyğun deyil.");
  await debitWallet(client,order);
  return confirmPayment(client,order.id,{provider:"wallet",reference:`wallet:${order.id}`,amount:order.total_cents,currency:order.currency});
}

function sandboxPaymentReceipt(row) {
  return {
    id: row.id,
    number: "TST-" + row.number,
    customerId: row.customer_id,
    items: row.items,
    subtotalCents: row.subtotal_cents,
    discountCents: row.discount_cents,
    bonusSpent: row.bonus_spent,
    totalCents: row.total_cents,
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
    test: true,
  };
}

export async function createSandboxPayment(customer, input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail(422, "Sınaq məlumatları yanlışdır.");
  if (input.gift || Number(input.familyBonus)) fail(422,"Sınaq ödənişində ailə bonusu və hədiyyə istifadə edilmir.");
  const settings = await getConfig("settings");
  if (settings.maintenance !== true || settings.sandboxPaymentsActive !== true)
    fail(403, "Sandbox ödənişi yalnız aktiv texniki rejimdə açıqdır.");
  if (input.paymentMethod !== "sandbox")
    fail(422, "Test ödəniş üsulunu seçin.");
  if (Object.keys(input).some((key) => /card|cvv|cvc|pan|expiry/i.test(key)))
    fail(422, "Sandbox sınağında kart məlumatı göndərilmir.");
  if (
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.length < 16 ||
    input.idempotencyKey.length > 100
  )
    fail(422, "Sınaq əməliyyatının açarı etibarlı deyil.");
  validateCartInput(input);
  const requestHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        items: input.items
          .map((item) => ({
            id: cartIdentity(item.id).key,
            quantity: item.quantity,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        coupon: String(input.coupon || "")
          .trim()
          .toUpperCase(),
        bonus: Number(input.bonus || 0),
        ...gameAccountFingerprint(input),
      }),
    )
    .digest("hex");
  return transaction(async (client) => {
    await validateLegal(
      "checkout",
      { type: "customer", id: customer.id },
      input.legal,
      client,
    );
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `sandbox:${customer.id}:${input.idempotencyKey}`,
    ]);
    const previous = (
      await client.query(
        "SELECT * FROM sandbox_payments WHERE customer_id=$1 AND idempotency_key=$2",
        [customer.id, input.idempotencyKey],
      )
    ).rows[0];
    if (previous) {
      if (previous.request_hash !== requestHash)
        fail(409, "Bu sınaq açarı başqa səbət üçün istifadə olunub.");
      return sandboxPaymentReceipt(previous);
    }
    const quote = await prepareCart(customer, input, client, true);
    const items = quote.items.map((item) => ({
      productId: item.id,
      name: item.name,
      variantName: item.variantName || "",
      quantity: item.quantity,
      unitCents: item.unit,
    }));
    const row = (
      await client.query(
        "INSERT INTO sandbox_payments(customer_id,idempotency_key,request_hash,items,subtotal_cents,discount_cents,bonus_spent,total_cents) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
        [
          customer.id,
          input.idempotencyKey,
          requestHash,
          JSON.stringify(items),
          quote.subtotal,
          quote.reduction,
          quote.spent,
          quote.total,
        ],
      )
    ).rows[0];
    await audit(
      client,
      null,
      "sandbox_payment_tested",
      "sandbox-payments",
      row.id,
      {
        number: row.number,
        totalCents: row.total_cents,
        status: row.status,
      },
    );
    await notification(client, {
      title: "Test ödənişi tamamlandı",
      message: `TST-${row.number} · Sınaq uğurludur. Real ödəniş və məhsul çatdırılması aparılmayıb.`,
    });
    return sandboxPaymentReceipt(row);
  });
}

export async function sandboxPaymentDetails(id, customerId = null) {
  if (
    typeof id !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      id,
    )
  )
    fail(404, "Test ödənişi tapılmadı.");
  const row = (
    await pool.query(
      `SELECT * FROM sandbox_payments WHERE id=$1${customerId ? " AND customer_id=$2" : ""}`,
      customerId ? [id, customerId] : [id],
    )
  ).rows[0];
  if (!row) fail(404, "Test ödənişi tapılmadı.");
  return sandboxPaymentReceipt(row);
}
export async function fulfill(client, orderId, actor = null, manualNote = "") {
  const order = (
    await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId])
  ).rows[0];
  if (!order) fail(404, "Sifariş tapılmadı.");
  if (order.status === "completed") return { alreadyCompleted: true };
  if (order.payment_status !== "paid" || !order.paid_at)
    fail(409, "Çatdırılma üçün serverdə təsdiqlənmiş ödəniş tələb olunur.");
  if (
    ["cancelled", "failed", "refund_pending", "refunded"].includes(order.status)
  )
    fail(409, "Ləğv olunmuş sifariş çatdırıla bilməz.");
  const items = (
    await client.query(
      "SELECT * FROM order_items WHERE order_id=$1 ORDER BY product_id",
      [orderId],
    )
  ).rows;
  if (
    items.some(
      (i) => !["automatic", "subscription_renewal"].includes(i.delivery),
    ) &&
    !manualNote
  )
    return { manualRequired: true };
  for (const item of items) {
    if (item.delivery !== "automatic") continue;
    let codes = (
      await client.query(
        "SELECT id FROM inventory_codes WHERE product_id=$1 AND order_id=$2 AND variant_sku=$3 AND state='reserved' ORDER BY id FOR UPDATE",
        [item.product_id, orderId, item.variant_sku],
      )
    ).rows;
    if (codes.length < item.quantity) {
      const more = (
        await client.query(
          "SELECT id FROM inventory_codes WHERE product_id=$1 AND variant_sku=$3 AND state='available' ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT $2",
          [item.product_id, item.quantity - codes.length, item.variant_sku],
        )
      ).rows;
      codes = [...codes, ...more];
    }
    if (codes.length < item.quantity)
      fail(
        409,
        "Kod ehtiyatı kifayət etmir. Ödəniş təsdiqlənib, çatdırılma ehtiyat gözləyir.",
      );
    for (const code of codes.slice(0, item.quantity))
      await client.query(
        "UPDATE inventory_codes SET state='delivered',order_id=$2,reserved_until=NULL,delivered_at=now() WHERE id=$1",
        [code.id, orderId],
      );
  }
  await lockLoyalty(client, order.customer_id);
  const bonus = await getConfig("bonus", client);
  const beforeLevel = await loyaltyFor(order.customer_id, client, bonus);
  await client.query(
    "UPDATE orders SET status='completed',note=CASE WHEN $2='' THEN note ELSE $2 END,completed_at=now(),updated_at=now() WHERE id=$1",
    [orderId, manualNote.slice(0, 8000)],
  );
  await client.query(
    "INSERT INTO order_history(order_id,actor_id,status,note) VALUES($1,$2,'completed',$3)",
    [
      orderId,
      actor?.id || null,
      manualNote || "Ödəniş təsdiqindən sonra avtomatik çatdırıldı",
    ],
  );
  let personalEarned = 0;
  if (bonus.active) {
    const cashback = Math.round(((order.total_cents - (order.fee_cents || 0)) * Number(bonus.percent || 0)) / 100);
    const requestedAmount =
      items.reduce((s, i) => s + i.quantity * i.bonus_per_unit, 0) +
      cashback +
      Math.round(((order.total_cents - (order.fee_cents || 0)) * Number(order.loyalty_bonus_percent || 0)) / 100) +
      Number(bonus.campaignBonus || 0);
    const amount = Math.min(
      requestedAmount,
      order.bonus_cap_cents ?? requestedAmount,
    );
    personalEarned = Math.max(0, amount);
    if (amount > 0)
      await client.query(
        "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key,order_id,cashback_points) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        [
          order.customer_id,
          amount,
          "Tamamlanmış alış bonusu",
          `earned:${orderId}`,
          orderId,
          Math.max(0, Math.min(amount, cashback)),
        ],
      );
  }
  await earnFamilyBonus(client, order, personalEarned);
  await notifyGiftReady(client, order);
  await notifyLevelIncrease(client, order.customer_id, beforeLevel, bonus);
  await notification(client, {
    customerId: order.customer_id,
    kind: "order",
    title: "Sifarişin tamamlandı",
    message: `DGN-${order.number}: məhsullarına şəxsi hesabından baxa bilərsən.`,
  });
  await audit(client, actor, "fulfilled", "orders", orderId, {
    manual: !!manualNote,
  });
  return { completed: true };
}
async function allocateStock(client, orderId, item) {
  if (item.codes) {
    for (const code of item.codes)
      await client.query(
        "UPDATE inventory_codes SET state='reserved',order_id=$2,reserved_until=now()+interval '30 minutes' WHERE id=$1",
        [code.id, orderId],
      );
  } else if (item.variantSku) {
    await client.query(
      "UPDATE entities SET data=jsonb_set(data,$2::text[],to_jsonb(((data#>>$2::text[])::int)-$3)),updated_at=now(),version=version+1 WHERE collection='products' AND id=$1",
      [
        item.id,
        ["variants", String(item.variantIndex), "stock"],
        item.quantity,
      ],
    );
  } else
    await client.query(
      "UPDATE entities SET data=jsonb_set(data,'{stock}',to_jsonb((data->>'stock')::int-$2)),updated_at=now(),version=version+1 WHERE collection='products' AND id=$1",
      [item.id, item.quantity],
    );
}

// The caller holds the order lock. Lock and check every line before consuming any stock.
async function allocatePaidCart(client, orderId) {
  const { rows } = await client.query(
    "SELECT product_id,variant_sku,quantity,delivery FROM order_items WHERE order_id=$1 ORDER BY product_id,variant_sku",
    [orderId],
  );
  const cart = [];
  for (const row of rows) {
    const { product_id: id, variant_sku: variantSku, quantity } = row;
    const product = (await client.query(
      "SELECT data FROM entities WHERE collection='products' AND id=$1 AND deleted_at IS NULL FOR UPDATE",
      [id],
    )).rows[0]?.data;
    if (!product || product.active === false || (product.delivery || "manual") !== row.delivery) return false;
    const variants = product.variants || [];
    const variantIndex = variants.findIndex(v => v.sku === variantSku && v.active !== false);
    if (variantSku ? variantIndex < 0 : variants.length > 0) return false;
    const item = { id, variantSku, variantIndex, quantity };
    if (row.delivery === "automatic") {
      item.codes = (await client.query(
        "SELECT id FROM inventory_codes WHERE product_id=$1 AND variant_sku=$2 AND state='available' ORDER BY created_at,id LIMIT $3 FOR UPDATE",
        [id, variantSku, quantity],
      )).rows;
      if (item.codes.length < quantity) return false;
    } else {
      const stock = Number((variantSku ? variants[variantIndex] : product).stock);
      if (!Number.isSafeInteger(stock) || stock < quantity) return false;
    }
    cart.push(item);
  }
  if (!cart.length) return false;
  for (const item of cart) await allocateStock(client, orderId, item);
  return true;
}

export async function confirmPayment(
  client,
  orderId,
  { provider, reference, amount, currency = "AZN" },
  actor = null,
) {
  const order = (
    await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId])
  ).rows[0];
  if (!order) fail(404, "Sifariş tapılmadı.");
  if (amount !== order.total_cents || currency !== order.currency)
    fail(422, "Ödəniş məbləği və ya valyutası sifarişlə uyğun deyil.");
  if ((provider === "wallet") !== (order.payment_method === "wallet")) fail(409,"Ödəniş provayderi sifarişin ödəniş üsuluna uyğun deyil.");
  if ((provider === "fizza") !== (order.payment_method === "fizza")) fail(409,"Fizza Pay təsdiqi tələb olunur.");
  if ((provider === "epoint") !== (order.payment_method === "epoint")) fail(409,"Ödəniş provayderi sifarişin ödəniş üsuluna uyğun deyil.");
  if (provider === "wallet") {
    const debit = (await client.query("SELECT 1 FROM customer_wallet_ledger WHERE order_id=$1 AND customer_id=$2 AND operation_type='order_payment' AND amount_cents=$3",[order.id,order.customer_id,-order.total_cents])).rowCount;
    if (!debit || reference !== `wallet:${order.id}`) fail(409,"Təsdiqlənmiş balans çıxarışı yoxdur.");
  }
  if (["failed", "refund_pending"].includes(order.status))
    fail(
      409,
      "Bu sifariş üçün avtomatik ödəniş təsdiqi dayandırılıb. Dəstəyə müraciət edin.",
    );
  if (order.payment_status === "refunded")
    fail(409, "Geri qaytarılmış ödəniş yenidən təsdiqlənə bilməz.");
  if (order.payment_status === "paid") return { alreadyPaid: true };
  await client.query(
    "INSERT INTO payments(order_id,provider,reference,amount_cents,currency,status) VALUES($1,$2,$3,$4,$5,'paid')",
    [orderId, provider, reference, amount, currency],
  );
  const cancelled = order.status === "cancelled";
  const allocated = order.stock_allocated !== false ||
    (!cancelled && await allocatePaidCart(client, orderId));
  const needsRefund = !cancelled && !allocated;
  const status = cancelled ? "cancelled" : needsRefund ? "refund_pending" : "payment_confirmed";
  const paid = (await client.query(
    "UPDATE orders SET payment_status='paid',paid_at=now(),status=$2,stock_allocated=$3,updated_at=now() WHERE id=$1 RETURNING paid_at",
    [orderId, status, allocated],
  )).rows[0];
  if (!cancelled && allocated) await applyPaidSubscriptions(client, order, paid.paid_at);
  await client.query(
    "INSERT INTO order_history(order_id,actor_id,status,note) VALUES($1,$2,$3,$4)",
    [orderId, actor?.id || null, status, needsRefund
      ? "Ödəniş təsdiqləndi, stok çatmadı. Geri ödəniş tələb olunur."
      : `Serverdə təsdiqləndi: ${provider}`],
  );
  await audit(client, actor, "payment_confirmed", "orders", orderId, {
    provider,
    reference,
    amount,
  });
  if (needsRefund) {
    await notification(client, {
      title: "Stok bitib, geri ödəniş tələb olunur",
      message: `DGN-${order.number} ödənilib. Çatdırılma dayandırılıb. Ödənişi yoxlayın və geri qaytarın.`,
    });
    await notification(client, {
      customerId: order.customer_id, kind: "payment",
      title: "Ödəniş qəbul edildi, məhsul tükəndi",
      message: `DGN-${order.number} üzrə geri ödəniş gözlənilir. Dəstək bölməsindən bizə yaza bilərsən.`,
    });
    return { paid: true, needsRefund: true };
  }
  if (!cancelled) await notification(client, {
    title: order.renewal_subscription_id ? "Abunəlik yenilənməsi" : "Yeni sifariş",
    message: `DGN-${order.number} sifarişinin ödənişi təsdiqləndi.`,
  });
  // debitWallet already records the payment notice, including the new balance.
  if (provider !== "wallet") await notification(client, {
    customerId: order.customer_id,
    kind: "payment",
    title: "Ödəniş təsdiqləndi",
    message: `DGN-${order.number}: ${order.total_cents / 100} AZN ödəniş serverdə təsdiqləndi.`,
  });
  if (order.status === "cancelled")
    await notification(client, {
      title: "Ödənişə diqqət tələb olunur",
      message: `Ləğv edilmiş DGN-${order.number} sifarişinə ödəniş daxil olub. Avtomatik çatdırılma aparılmadı.`,
    });
  return { paid: true };
}
export async function changeOrder(client, orderId, status, note, actor) {
  if (
    ![
      "pending",
      "payment_confirmed",
      "preparing",
      "delivering",
      "failed",
      "refund_pending",
      "completed",
      "cancelled",
      "refunded",
    ].includes(status)
  )
    fail(422, "Sifariş statusu yanlışdır.");
  const order = (
    await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId])
  ).rows[0];
  if (!order) fail(404, "Sifariş tapılmadı.");
  if (status === order.status && typeof note === "string") {
    const text = note.trim().slice(0, 8000);
    if (text === order.note) return { unchanged: true };
    await client.query(
      "UPDATE orders SET note=$2,updated_at=now() WHERE id=$1",
      [orderId, text],
    );
    await client.query(
      "INSERT INTO order_history(order_id,actor_id,status,note) VALUES($1,$2,$3,$4)",
      [orderId, actor.id, status, text],
    );
    await audit(client, actor, "note_updated", "orders", orderId);
    return { ok: true };
  }
  if (status === "completed") {
    const result = await fulfill(
      client,
      orderId,
      actor,
      String(note || "").trim(),
    );
    if (result.manualRequired)
      fail(422, "Manual çatdırılmanın necə yerinə yetirildiyini qeyddə yazın.");
    return result;
  }
  const transitions = {
    pending: ["cancelled", "failed"],
    payment_confirmed: ["preparing", "refund_pending"],
    preparing: ["payment_confirmed", "delivering", "refund_pending"],
    delivering: ["preparing", "refund_pending"],
    completed: ["refund_pending"],
    failed: [],
    refund_pending: [],
    cancelled: [],
    refunded: [],
  };
  if (status === "payment_confirmed" && order.payment_status !== "paid")
    fail(409, "Ödəniş statusunu sifariş statusu ilə dəyişmək olmaz.");
  if (status === "refunded")
    fail(
      409,
      "Geri qaytarma yalnız təsdiqlənmiş ödəniş geriödəmə əməliyyatı ilə qeyd olunur.",
    );
  if (!transitions[order.status]?.includes(status))
    fail(409, "Bu status keçidinə icazə verilmir.");
  if (order.status === "completed") await lockLoyalty(client, order.customer_id);
  if (["cancelled", "failed"].includes(status)) {
    if (order.payment_status === "paid")
      fail(
        409,
        "Ödənilmiş sifariş üçün əvvəlcə real geriödəmə təsdiqlənməlidir.",
      );
    await releaseOrder(client, order);
  }
  await client.query(
    "UPDATE orders SET status=$2,note=$3,updated_at=now() WHERE id=$1",
    [orderId, status, String(note || "").slice(0, 8000)],
  );
  await client.query(
    "INSERT INTO order_history(order_id,actor_id,status,note) VALUES($1,$2,$3,$4)",
    [orderId, actor.id, status, String(note || "").slice(0, 8000)],
  );
  await audit(client, actor, "status_changed", "orders", orderId, {
    from: order.status,
    to: status,
  });
  return { ok: true };
}
export async function releaseOrder(client, order) {
  await client.query(
    "UPDATE inventory_codes SET state='available',order_id=NULL,reserved_until=NULL WHERE state='reserved' AND order_id=$1",
    [order.id],
  );
  const items = (
    await client.query(
      "SELECT * FROM order_items WHERE order_id=$1 AND delivery NOT IN ('automatic','subscription_renewal') ORDER BY product_id",
      [order.id],
    )
  ).rows;
  if (
    order.stock_allocated !== false &&
    !order.completed_at &&
    !["completed", "cancelled", "failed", "refunded"].includes(order.status)
  )
    for (const item of items) {
      if (item.variant_sku) {
        const row = (
          await client.query(
            "SELECT data FROM entities WHERE collection='products' AND id=$1 FOR UPDATE",
            [item.product_id],
          )
        ).rows[0];
        const index = (row?.data.variants || []).findIndex(
          (v) => v.sku === item.variant_sku,
        );
        if (index >= 0)
          await client.query(
            "UPDATE entities SET data=jsonb_set(data,$2::text[],to_jsonb(coalesce((data#>>$2::text[])::int,0)+$3)),version=version+1 WHERE collection='products' AND id=$1",
            [
              item.product_id,
              ["variants", String(index), "stock"],
              item.quantity,
            ],
          );
      } else
        await client.query(
          "UPDATE entities SET data=jsonb_set(data,'{stock}',to_jsonb(coalesce((data->>'stock')::int,0)+$2)),version=version+1 WHERE collection='products' AND id=$1",
          [item.product_id, item.quantity],
        );
    }
  const personalSpent = order.bonus_spent - (order.family_bonus_spent || 0);
  if (personalSpent)
    await client.query(
      "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key,order_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [
        order.customer_id,
        personalSpent,
        "Ləğv olunmuş sifarişin bonusu",
        `release:${order.id}`,
        order.id,
      ],
    );
  await releaseFamilyBonus(client, order);
}
export async function refundPayment(client, orderId, reference, actor, settleManualFpay = false) {
  const order = (
    await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId])
  ).rows[0];
  if (settleManualFpay) {
    if (order?.payment_method !== "fizza" || order.payment_status !== "refunded")
      fail(409, "Bu sifarişdə əvvəlki manual FPay geri ödənişi yoxdur.");
    const legacy = (await client.query(
      `SELECT p.id, f.payment_key FROM payments p JOIN fpay_checkouts f USING(order_id)
       WHERE p.order_id=$1 AND p.provider='manual_refund' AND p.status='refunded'
         AND p.amount_cents=$2 AND p.currency=$3 FOR UPDATE OF p`,
      [order.id, order.total_cents, order.currency],
    )).rows;
    if (legacy.length !== 1) fail(409, "Tamamlanacaq manual geri ödəniş tapılmadı.");
    await refundFpay(order, legacy[0].payment_key);
    await client.query("UPDATE payments SET provider='fizza_refund', reference=$2 WHERE id=$1",
      [legacy[0].id, legacy[0].payment_key]);
    await audit(client, actor, "fpay_refund_settled", "payments", order.id, {reference});
    return;
  }
  if (!order || order.payment_status !== "paid")
    fail(409, "Geri qaytarılacaq təsdiqlənmiş ödəniş yoxdur.");
  let provider = "manual_refund";
  let paymentReference = reference;
  if (order.payment_method === "fizza") {
    const checkout = (await client.query("SELECT payment_key FROM fpay_checkouts WHERE order_id=$1", [order.id])).rows[0];
    if (!checkout) fail(409, "FPay ödəniş açarı tapılmadı.");
    await refundFpay(order, checkout.payment_key);
    provider = "fizza_refund";
    paymentReference = checkout.payment_key;
  }
  if (order.payment_method === "wallet") {
    provider = "wallet_refund";
    paymentReference = `wallet-refund:${order.id}`;
    await refundWallet(client, order, actor, reference);
  }
  await lockLoyalty(client, order.customer_id);
  await client.query(
    "INSERT INTO payments(order_id,provider,reference,amount_cents,currency,status) VALUES($1,$2,$3,$4,$5,'refunded')",
    [orderId, provider, paymentReference, order.total_cents, order.currency],
  );
  await client.query(
    "UPDATE orders SET status='refunded',payment_status='refunded',updated_at=now() WHERE id=$1",
    [orderId],
  );
  await refundSubscriptionPeriods(client, orderId);
  // Delivered activation codes are never returned to available stock.
  await releaseOrder(client, { ...order, bonus_spent: order.bonus_spent });
  await refundFamilyBonus(client, order);
  const earned = (
    await client.query("SELECT amount FROM bonus_ledger WHERE source_key=$1", [
      `earned:${orderId}`,
    ])
  ).rows[0];
  if (earned)
    await client.query(
      "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key,order_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [
        order.customer_id,
        -earned.amount,
        "Geriödəmə bonus düzəlişi",
        `refund:${orderId}`,
        orderId,
      ],
    );
  await client.query(
    "INSERT INTO order_history(order_id,actor_id,status,note) VALUES($1,$2,'refunded',$3)",
    [orderId, actor.id, reference],
  );
  await notification(client, {
    customerId: order.customer_id,
    kind: "payment",
    title: "Ödəniş geri qaytarıldı",
    message: `DGN-${order.number}: geriödəmə qeydə alındı.`,
  });
  await audit(client, actor, "refund_recorded", "payments", orderId, {
    reference,
  });
}
export async function orderDetails(id, customerId = null) {
  const order = (
    await pool.query(
      `SELECT o.*,(SELECT failure_reason FROM epoint_checkouts WHERE order_id=o.id) AS failure_reason,c.name AS customer_name,c.email AS customer_email,c.phone AS customer_phone FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=$1 ${customerId ? "AND o.customer_id=$2" : ""}`,
      [id, ...(customerId ? [customerId] : [])],
    )
  ).rows[0];
  if (!order) fail(404, "Sifariş tapılmadı.");
  order.items = (
    await pool.query(`SELECT i.*,p.data->>'image' AS catalog_image FROM order_items i
      LEFT JOIN entities p ON p.collection='products' AND p.id=i.product_id WHERE i.order_id=$1`, [id])
  ).rows;
  order.history = (
    await pool.query(
      "SELECT * FROM order_history WHERE order_id=$1 ORDER BY id",
      [id],
    )
  ).rows;
  const gift = (await pool.query("SELECT id,status FROM order_gifts WHERE order_id=$1",[id])).rows[0];
  if (gift) order.gift = gift;
  if (customerId && !gift && order.payment_status === "paid")
    order.codes = (
      await pool.query(
        "SELECT product_id,ciphertext FROM inventory_codes WHERE order_id=$1 AND state='delivered'",
        [id],
      )
    ).rows.map((r) => ({
      productId: r.product_id,
      code: decrypt(r.ciphertext),
    }));
  if (customerId) {
    delete order.note;
    delete order.stock_allocated;
    delete order.bonus_cap_cents;
    delete order.request_hash;
    delete order.idempotency_key;
    order.items = order.items.map(
      ({ cost_cents, cost_recorded, ...item }) => item,
    );
    order.history = order.history.map((h) => ({
      status: h.status,
      created_at: h.created_at,
      note:
        h.status === "completed"
          ? "Sifariş tamamlandı."
          : "Sifariş statusu yeniləndi.",
    }));
  }
  return order;
}
