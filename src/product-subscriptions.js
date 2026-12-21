import { pool, transaction, audit, notification, fail } from "./db.js";
import { getConfig } from "./security.js";
import { recordLegal, validateLegal } from "./legal-core.js";
import { Router } from "express";
import { requirePermission } from "./modules.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function checkId(id) {
  if (typeof id !== "string" || !uuid.test(id))
    fail(404, "Abunəlik tapılmadı.");
}
export function subscriptionPlan(product, unitCents) {
  if (product.isSubscription !== "yes") return null;
  const duration = Number(product.subscriptionDuration);
  const unit = product.subscriptionUnit;
  if (
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > 3650 ||
    !["day", "week", "month", "year"].includes(unit) ||
    (unit === "year" && duration > 10) ||
    (unit === "month" && duration > 120)
  )
    fail(422, "Abunəlik müddəti etibarlı deyil.");
  const renewalCents =
    Math.round(Number(product.subscriptionRenewalPrice || 0) * 100) ||
    unitCents;
  if (
    !Number.isSafeInteger(renewalCents) ||
    renewalCents < 1 ||
    renewalCents > 100000000
  )
    fail(422, "Yenilənmə qiyməti etibarlı deyil.");
  return {
    duration,
    unit,
    renewalCents,
    image: product.image || "",
    autoRenewAvailable: product.subscriptionAutoRenew === true,
    expiryAction:
      product.subscriptionExpiryAction === "suspended"
        ? "suspended"
        : "expired",
  };
}
// Calendar months/years clamp to the last day (e.g. Jan 31 -> Feb 28/29).
export function extendPeriod(start, duration, unit) {
  const d = new Date(start);
  if (unit === "day" || unit === "week") {
    d.setUTCDate(d.getUTCDate() + duration * (unit === "week" ? 7 : 1));
  } else {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + duration * (unit === "year" ? 12 : 1));
    const last = new Date(d);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    d.setUTCDate(Math.min(day, last.getUTCDate()));
  }
  return d;
}
export async function applyPaidSubscriptions(client, order, paidAt) {
  if (order.status === "cancelled") return;
  if (order.renewal_subscription_id) {
    const s = (
      await client.query(
        "SELECT * FROM product_subscriptions WHERE id=$1 AND customer_id=$2 FOR UPDATE",
        [order.renewal_subscription_id, order.customer_id],
      )
    ).rows[0];
    if (!s) fail(409, "Abunəlik tapılmadı.");
    const start = new Date(
      Math.max(+new Date(paidAt), +new Date(s.expires_at)),
    );
    const end = extendPeriod(start, s.duration, s.duration_unit);
    const inserted = await client.query(
      "INSERT INTO product_subscription_periods(subscription_id,order_id,starts_at,ends_at) VALUES($1,$2,$3,$4) ON CONFLICT(subscription_id,order_id) DO NOTHING",
      [s.id, order.id, start, end],
    );
    if (inserted.rowCount) {
      await client.query(
        "UPDATE product_subscriptions SET expires_at=$2,updated_at=now() WHERE id=$1",
        [s.id, end],
      );
      await notification(client, {
        customerId: order.customer_id,
        kind: "order",
        title: "Abunəlik yeniləndi",
        message: s.name,
      });
    }
    return;
  }
  const items = (
    await client.query(
      "SELECT * FROM order_items WHERE order_id=$1 AND subscription_plan IS NOT NULL ORDER BY id",
      [order.id],
    )
  ).rows;
  for (const i of items) {
    const p = i.subscription_plan;
    const end = extendPeriod(paidAt, p.duration, p.unit);
    for (let seat = 1; seat <= i.quantity; seat++) {
      const s = (
        await client.query(
          "INSERT INTO product_subscriptions(customer_id,product_id,origin_item_id,seat,name,image,variant_sku,variant_name,category_id,duration,duration_unit,renewal_cents,auto_renew_available,expiry_action,started_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(origin_item_id,seat) DO NOTHING RETURNING id",
          [
            order.customer_id,
            i.product_id,
            i.id,
            seat,
            i.name,
            p.image,
            i.variant_sku || "",
            i.variant_name || "",
            i.category_id,
            p.duration,
            p.unit,
            p.renewalCents,
            p.autoRenewAvailable,
            p.expiryAction,
            paidAt,
            end,
          ],
        )
      ).rows[0];
      if (s)
        await client.query(
          "INSERT INTO product_subscription_periods(subscription_id,order_id,starts_at,ends_at) VALUES($1,$2,$3,$4)",
          [s.id, order.id, paidAt, end],
        );
    }
  }
}
// Never silently leave service access active on a refunded period. Preserve history
// and suspend access for admin review (including when later periods were purchased).
export async function refundSubscriptionPeriods(client, orderId) {
  await client.query(
    "UPDATE product_subscription_periods SET refunded_at=now() WHERE order_id=$1 AND refunded_at IS NULL",
    [orderId],
  );
  await client.query(
    "UPDATE product_subscriptions SET status='suspended',updated_at=now() WHERE status<>'cancelled' AND id IN (SELECT subscription_id FROM product_subscription_periods WHERE order_id=$1)",
    [orderId],
  );
}
const statusSql =
  "CASE WHEN s.status<>'active' THEN s.status WHEN s.expires_at<=now() THEN 'expired' WHEN s.expires_at<=now()+interval '7 days' THEN 'expiring' ELSE 'active' END";
const select = `SELECT s.*, ${statusSql} AS current_status,
 CASE WHEN s.status='active' AND s.expires_at<=now() THEN s.expiry_action ELSE s.status END AS access_status,
 (SELECT o.id FROM orders o WHERE o.renewal_subscription_id=s.id AND o.status='pending' AND o.payment_status='unpaid' LIMIT 1) AS pending_order_id,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('order_id',p.order_id,'number',o.number,'starts_at',p.starts_at,'ends_at',p.ends_at,'refunded_at',p.refunded_at) ORDER BY p.id DESC),'[]'::jsonb) FROM product_subscription_periods p JOIN orders o ON o.id=p.order_id WHERE p.subscription_id=s.id) AS history`;
export async function listCustomerSubscriptions(customerId) {
  return (
    await pool.query(
      `${select} FROM product_subscriptions s WHERE s.customer_id=$1 ORDER BY s.expires_at DESC,s.id`,
      [customerId],
    )
  ).rows;
}
export async function createRenewalOrder(customer, input, payWalletOrder) {
  const id = input.renewalSubscriptionId;
  checkId(id);
  if (
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.length < 16 ||
    input.idempotencyKey.length > 100
  )
    fail(422, "Əməliyyat açarı etibarlı deyil.");
  const settings = await getConfig("settings");
  const useWallet = input.paymentMethod === "wallet";
  if (input.paymentMethod && !["manual","wallet"].includes(input.paymentMethod)) fail(422,"Ödəniş üsulu etibarlı deyil.");
  if(useWallet && typeof payWalletOrder !== "function") fail(503,"Ödəniş xidməti əlçatan deyil.");
  if (
    settings.maintenance ||
    (!useWallet && (!settings.manualPayments ||
    !String(settings.paymentInstructions || "").trim()))
  )
    fail(503, "Real ödəniş üsulu hazırda aktiv deyil.");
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
    if(!activeCustomer.rowCount) fail(403,"Hesab aktiv deyil.");
    const s = (
      await client.query(
        "SELECT * FROM product_subscriptions WHERE id=$1 AND customer_id=$2 FOR UPDATE",
        [id, customer.id],
      )
    ).rows[0];
    if (!s) fail(404, "Abunəlik tapılmadı.");
    const previous = (
      await client.query(
        "SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2",
        [customer.id, input.idempotencyKey],
      )
    ).rows[0];
    if (previous) {
      if (previous.renewal_subscription_id !== id || (previous.payment_method === "wallet") !== useWallet)
        fail(409, "Əməliyyat açarı artıq istifadə olunub.");
      return previous;
    }
    if (s.status !== "active")
      fail(409, "Bu abunəliyi yeniləmək üçün dəstəyə müraciət edin.");
    if(useWallet && input.expectedTotalCents!==s.renewal_cents) fail(409,"Yenilənmə məbləği dəyişib. Səhifəni yeniləyin.");
    const pending = (
      await client.query(
        "SELECT * FROM orders WHERE renewal_subscription_id=$1 AND status='pending' AND payment_status='unpaid'",
        [id],
      )
    ).rows[0];
    if (pending) {
      if (useWallet) fail(409,"Bu abunəlik üçün artıq bank köçürməsi sifarişi mövcuddur. Əvvəlcə onu tamamlayın və ya ləğv edin.");
      return pending;
    }
    const order = (
      await client.query(
        "INSERT INTO orders(customer_id,subtotal_cents,total_cents,idempotency_key,payment_method,bonus_cap_cents,renewal_subscription_id) VALUES($1,$2,$2,$3,$5,0,$4) RETURNING *",
        [customer.id, s.renewal_cents, input.idempotencyKey, id, useWallet ? "wallet" : "manual"],
      )
    ).rows[0];
    await client.query(
      "INSERT INTO order_items(order_id,product_id,name,category_id,quantity,unit_cents,delivery,variant_sku,variant_name) VALUES($1,$2,$3,$4,1,$5,'subscription_renewal',$6,$7)",
      [
        order.id,
        s.product_id,
        s.name + " — abunəlik yenilənməsi",
        s.category_id,
        s.renewal_cents,
        s.variant_sku,
        s.variant_name,
      ],
    );
    await client.query(
      "INSERT INTO order_history(order_id,status,note) VALUES($1,'pending','Abunəlik yenilənməsi üçün ödəniş gözlənilir')",
      [order.id],
    );
    await recordLegal(
      client,
      "checkout",
      { type: "customer", id: customer.id },
      input.legal,
      order.id,
      { idRequired: false },
    );
    await notification(client, {
      title: "Abunəlik yenilənməsi",
      message: `DGN-${order.number} ödəniş gözləyir.`,
    });
    if(useWallet){
      await payWalletOrder(client,order);
      return (await client.query("SELECT * FROM orders WHERE id=$1",[order.id])).rows[0];
    }
    return order;
  });
}
export const subscriptionAdmin = Router();
subscriptionAdmin.get(
  "/",
  requirePermission("product-subscriptions"),
  async (req, res) => {
    const q = String(req.query.q || "").slice(0, 200),
      status = String(req.query.status || "");
    const page = Math.max(1, Math.min(100000, parseInt(req.query.page) || 1));
    const args = [q, status, (page - 1) * 25];
    const rows = (
      await pool.query(
        `${select},c.name AS customer_name,c.email AS customer_email,count(*) OVER() AS total_count
    FROM product_subscriptions s JOIN customers c ON c.id=s.customer_id
    WHERE ($1='' OR s.name ILIKE '%'||$1||'%' OR c.name ILIKE '%'||$1||'%' OR c.email ILIKE '%'||$1||'%' OR s.id::text ILIKE '%'||$1||'%')
    AND ($2='' OR ${statusSql}=$2) ORDER BY s.expires_at DESC,s.id LIMIT 25 OFFSET $3`,
        args,
      )
    ).rows;
    res.json({ rows, total: Number(rows[0]?.total_count || 0), page });
  },
);
subscriptionAdmin.patch(
  "/:id",
  requirePermission("product-subscriptions", "update"),
  async (req, res) => {
    checkId(req.params.id);
    const status = req.body?.status;
    if (!["active", "suspended", "cancelled"].includes(status))
      fail(422, "Status yanlışdır.");
    await transaction(async (client) => {
      const s = (
        await client.query(
          "SELECT * FROM product_subscriptions WHERE id=$1 FOR UPDATE",
          [req.params.id],
        )
      ).rows[0];
      if (!s) fail(404, "Abunəlik tapılmadı.");
      await client.query(
        "UPDATE product_subscriptions SET status=$2,updated_at=now() WHERE id=$1",
        [s.id, status],
      );
      await audit(
        client,
        req.admin,
        "status_changed",
        "product-subscriptions",
        s.id,
        { from: s.status, to: status },
      );
    });
    res.json({ ok: true });
  },
);
