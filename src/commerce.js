import crypto from "node:crypto";
import { pool, transaction, audit, notification, fail } from "./db.js";
import { getConfig, encrypt, decrypt, hmac } from "./security.js";
import { categoryGame, pubgAccount } from "./pubg.js";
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
export async function discountPrice(product, client = pool) {
  let price = cents(product.price);
  const base = cents(product.oldPrice || product.price);
  const rules = (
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
    price = Math.min(price, Math.max(1, base - reduction));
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
      await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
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
export async function importCodes(client, productId, codes, actor) {
  const row = (
    await client.query(
      "SELECT data FROM entities WHERE collection='products' AND id=$1 AND deleted_at IS NULL FOR UPDATE",
      [productId],
    )
  ).rows[0];
  if (!row) fail(404, "Məhsul tapılmadı.");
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
      "INSERT INTO inventory_codes(product_id,ciphertext,fingerprint) VALUES($1,$2,$3) ON CONFLICT(fingerprint) DO NOTHING",
      [productId, encrypt(code), hmac(`inventory:${code}`)],
    );
    inserted += result.rowCount;
  }
  await audit(client, actor, "codes_imported", "inventory", productId, {
    inserted,
    duplicates: incoming.length - inserted,
  });
  return { inserted, duplicates: incoming.length - inserted };
}
export async function createOrder(customer, input) {
  const settings = await getConfig("settings");
  if (settings.maintenance)
    fail(503, "Texniki xidmət zamanı yeni sifariş qəbul edilmir.");
  if (!settings.manualPayments && !process.env.PAYMENT_WEBHOOK_SECRET)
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
  return transaction(async (client) => {
    await client.query(
      "SELECT id FROM customers WHERE id=$1 AND active FOR UPDATE",
      [customer.id],
    );
    const previous = (
      await client.query(
        "SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2",
        [customer.id, input.idempotencyKey],
      )
    ).rows[0];
    if (previous) return previous;
    const items = [];
    const seen = new Set();
    let subtotal = 0;
    for (const item of [...input.items].sort((a, b) =>
      String(a.id).localeCompare(String(b.id)),
    )) {
      if (
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 99 ||
        seen.has(item.id)
      )
        fail(422, "Məhsul miqdarı etibarlı deyil.");
      seen.add(item.id);
      const row = (
        await client.query(
          "SELECT id,data FROM entities WHERE collection='products' AND id=$1 AND deleted_at IS NULL FOR UPDATE",
          [item.id],
        )
      ).rows[0];
      if (!row || row.data.active === false)
        fail(422, "Məhsul artıq mövcud deyil.");
      const category = (
        await client.query(
          "SELECT data FROM entities WHERE collection='categories' AND id=$1 AND deleted_at IS NULL",
          [row.data.categoryId],
        )
      ).rows[0];
      if (!category || category.data.active === false)
        fail(422, "Kateqoriya aktiv deyil.");
      const game = await categoryGame(
        client,
        row.data.categoryId,
        category.data,
      );
      const gameAccount =
        game === "pubg-mobile"
          ? pubgAccount(input.gameAccount, customer.id)
          : {};
      const price = await discountPrice({ ...row.data, id: row.id }, client);
      const automatic = row.data.delivery === "automatic";
      let available;
      if (automatic) {
        available = (
          await client.query(
            "SELECT id FROM inventory_codes WHERE product_id=$1 AND state='available' ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT $2",
            [row.id, item.quantity],
          )
        ).rows;
        if (available.length < item.quantity)
          fail(409, `${row.data.name}: kifayət qədər aktiv kod yoxdur.`);
      } else if (Number(row.data.stock || 0) < item.quantity)
        fail(409, `${row.data.name}: ehtiyat kifayət etmir.`);
      subtotal += price * item.quantity;
      items.push({
        ...row.data,
        id: row.id,
        quantity: item.quantity,
        unit: price,
        codes: available,
        gameAccount,
      });
    }
    if (subtotal > 100000000) fail(422, "Səbətin məbləği limitdən böyükdür.");
    let reduction = 0,
      couponId = null;
    if (input.coupon) {
      const coupon = (
        await client.query(
          "SELECT id,data FROM entities WHERE collection='coupons' AND upper(data->>'code')=$1 AND deleted_at IS NULL FOR UPDATE",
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
      reduction = Math.min(
        eligible,
        c.type === "percent"
          ? Math.round((eligible * c.value) / 100)
          : cents(c.value),
      );
      couponId = coupon.id;
    }
    const bonus = await getConfig("bonus", client);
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
    const total = subtotal - reduction - spent;
    if (total <= 0) fail(422, "Sifarişin ödəniləcək məbləği müsbət olmalıdır.");
    const order = (
      await client.query(
        "INSERT INTO orders(customer_id,subtotal_cents,discount_cents,bonus_spent,total_cents,coupon_id,idempotency_key,payment_method) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
        [
          customer.id,
          subtotal,
          reduction,
          spent,
          total,
          couponId,
          input.idempotencyKey,
          settings.manualPayments ? "manual" : "webhook",
        ],
      )
    ).rows[0];
    for (const item of items) {
      await client.query(
        "INSERT INTO order_items(order_id,product_id,name,category_id,quantity,unit_cents,bonus_per_unit,delivery,game_account) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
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
        ],
      );
      if (item.codes) {
        for (const code of item.codes)
          await client.query(
            "UPDATE inventory_codes SET state='reserved',order_id=$2,reserved_until=now()+interval '30 minutes' WHERE id=$1",
            [code.id, order.id],
          );
      } else
        await client.query(
          "UPDATE entities SET data=jsonb_set(data,'{stock}',to_jsonb((data->>'stock')::int-$2)),updated_at=now(),version=version+1 WHERE collection='products' AND id=$1",
          [item.id, item.quantity],
        );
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
    await notification(client, {
      title: "Yeni sifariş",
      message: `DGN-${order.number} sifarişi ödəniş gözləyir.`,
    });
    return order;
  });
}
export async function fulfill(client, orderId, actor = null, manualNote = "") {
  const order = (
    await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId])
  ).rows[0];
  if (!order) fail(404, "Sifariş tapılmadı.");
  if (order.status === "completed") return { alreadyCompleted: true };
  if (order.payment_status !== "paid" || !order.paid_at)
    fail(409, "Çatdırılma üçün serverdə təsdiqlənmiş ödəniş tələb olunur.");
  if (["cancelled", "refunded"].includes(order.status))
    fail(409, "Ləğv olunmuş sifariş çatdırıla bilməz.");
  const items = (
    await client.query(
      "SELECT * FROM order_items WHERE order_id=$1 ORDER BY product_id",
      [orderId],
    )
  ).rows;
  if (items.some((i) => i.delivery !== "automatic") && !manualNote)
    return { manualRequired: true };
  for (const item of items) {
    if (item.delivery !== "automatic") continue;
    let codes = (
      await client.query(
        "SELECT id FROM inventory_codes WHERE product_id=$1 AND order_id=$2 AND state='reserved' ORDER BY id FOR UPDATE",
        [item.product_id, orderId],
      )
    ).rows;
    if (codes.length < item.quantity) {
      const more = (
        await client.query(
          "SELECT id FROM inventory_codes WHERE product_id=$1 AND state='available' ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT $2",
          [item.product_id, item.quantity - codes.length],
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
  const bonus = await getConfig("bonus", client);
  if (bonus.active) {
    const amount =
      items.reduce((s, i) => s + i.quantity * i.bonus_per_unit, 0) +
      Math.round((order.total_cents * Number(bonus.percent || 0)) / 100) +
      Number(bonus.campaignBonus || 0);
    if (amount > 0)
      await client.query(
        "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key,order_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        [
          order.customer_id,
          amount,
          "Tamamlanmış alış bonusu",
          `earned:${orderId}`,
          orderId,
        ],
      );
  }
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
  if (order.payment_status === "refunded")
    fail(409, "Geri qaytarılmış ödəniş yenidən təsdiqlənə bilməz.");
  if (order.payment_status === "paid") return { alreadyPaid: true };
  await client.query(
    "INSERT INTO payments(order_id,provider,reference,amount_cents,currency,status) VALUES($1,$2,$3,$4,$5,'paid')",
    [orderId, provider, reference, amount, currency],
  );
  await client.query(
    "UPDATE orders SET payment_status='paid',paid_at=now(),status=CASE WHEN status='cancelled' THEN status ELSE 'payment_confirmed' END,updated_at=now() WHERE id=$1",
    [orderId],
  );
  await client.query(
    "INSERT INTO order_history(order_id,actor_id,status,note) VALUES($1,$2,'payment_confirmed',$3)",
    [orderId, actor?.id || null, `Serverdə təsdiqləndi: ${provider}`],
  );
  await audit(client, actor, "payment_confirmed", "orders", orderId, {
    provider,
    reference,
    amount,
  });
  await notification(client, {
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
    pending: ["cancelled"],
    payment_confirmed: ["preparing"],
    preparing: ["payment_confirmed"],
    completed: [],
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
  if (status === "cancelled") {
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
      "SELECT * FROM order_items WHERE order_id=$1 AND delivery<>'automatic' ORDER BY product_id",
      [order.id],
    )
  ).rows;
  if (!["completed", "cancelled", "refunded"].includes(order.status))
    for (const item of items)
      await client.query(
        "UPDATE entities SET data=jsonb_set(data,'{stock}',to_jsonb(coalesce((data->>'stock')::int,0)+$2)),version=version+1 WHERE collection='products' AND id=$1",
        [item.product_id, item.quantity],
      );
  if (order.bonus_spent)
    await client.query(
      "INSERT INTO bonus_ledger(customer_id,amount,reason,source_key,order_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [
        order.customer_id,
        order.bonus_spent,
        "Ləğv olunmuş sifarişin bonusu",
        `release:${order.id}`,
        order.id,
      ],
    );
}
export async function refundPayment(client, orderId, reference, actor) {
  const order = (
    await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId])
  ).rows[0];
  if (!order || order.payment_status !== "paid")
    fail(409, "Geri qaytarılacaq təsdiqlənmiş ödəniş yoxdur.");
  await client.query(
    "INSERT INTO payments(order_id,provider,reference,amount_cents,currency,status) VALUES($1,'manual_refund',$2,$3,$4,'refunded')",
    [orderId, reference, order.total_cents, order.currency],
  );
  await client.query(
    "UPDATE orders SET status='refunded',payment_status='refunded',updated_at=now() WHERE id=$1",
    [orderId],
  );
  // Delivered activation codes are never returned to available stock.
  await releaseOrder(client, { ...order, bonus_spent: order.bonus_spent });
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
      `SELECT o.*,c.name AS customer_name,c.email AS customer_email,c.phone AS customer_phone FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=$1 ${customerId ? "AND o.customer_id=$2" : ""}`,
      [id, ...(customerId ? [customerId] : [])],
    )
  ).rows[0];
  if (!order) fail(404, "Sifariş tapılmadı.");
  order.items = (
    await pool.query("SELECT * FROM order_items WHERE order_id=$1", [id])
  ).rows;
  order.history = (
    await pool.query(
      "SELECT * FROM order_history WHERE order_id=$1 ORDER BY id",
      [id],
    )
  ).rows;
  if (customerId && order.payment_status === "paid")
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
