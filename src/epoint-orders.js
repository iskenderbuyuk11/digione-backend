import { settleTopup } from "./wallet-topups.js";
import { changeOrder, confirmPayment, fulfill } from "./commerce.js";
import { fail, transaction } from "./db.js";
import { readEpointResult, requestEpoint } from "./epoint.js";
import { changed } from "./events.js";

async function lockOrder(client, id) {
  const order = (
    await client.query(
      "SELECT * FROM orders WHERE id=$1 AND payment_method='epoint' FOR UPDATE",
      [id],
    )
  ).rows[0];
  if (!order) fail(404, "Epoint sifarişi tapılmadı.");
  return order;
}

async function markFailed(client, order) {
  if (order.status !== "pending" || order.payment_status !== "unpaid") return;
  // Reuse the normal stock, code and bonus release path exactly once.
  await changeOrder(
    client,
    order.id,
    "failed",
    "Epoint ödənişi təsdiqlənmədi.",
    {
      id: null,
      name: "Epoint",
    },
  );
  await client.query("UPDATE orders SET payment_status='failed' WHERE id=$1", [
    order.id,
  ]);
  if (order.coupon_id)
    await client.query("DELETE FROM coupon_redemptions WHERE order_id=$1", [
      order.id,
    ]);
}

export async function startEpoint(id) {
  // The cart transaction has committed. Only lock this order while requesting
  // the bank URL so a repeated submission reuses the same transaction.
  return transaction(async (client) => {
    const order = await lockOrder(client, id);
    if (order.status !== "pending" || order.payment_status !== "unpaid")
      return { order };
    const existing = (
      await client.query(
        "SELECT redirect_url FROM epoint_checkouts WHERE order_id=$1",
        [id],
      )
    ).rows[0];
    if (existing) return { order, redirectUrl: existing.redirect_url };
    let checkout;
    try {
      checkout = await requestEpoint(order);
    } catch {
      // No bank URL reached the customer. Release the reservation.
      await markFailed(client, order);
      return {
        order: { ...order, status: "failed", payment_status: "failed" },
      };
    }
    await client.query(
      "INSERT INTO epoint_checkouts(order_id,transaction_id,redirect_url) VALUES($1,$2,$3)",
      [id, checkout.reference, checkout.redirect],
    );
    return { order, redirectUrl: checkout.redirect };
  });
}

export async function epointCallback(req, res) {
  const result = readEpointResult(req.body);
  const paid = await transaction(async (client) => {
    if (await settleTopup(client,result)) return false;
    const order = await lockOrder(client, result.orderId);
    const checkout = (
      await client.query(
        "SELECT transaction_id FROM epoint_checkouts WHERE order_id=$1",
        [order.id],
      )
    ).rows[0];
    if (
      checkout?.transaction_id !== result.reference ||
      order.currency !== "AZN" ||
      order.total_cents !== result.amount
    )
      fail(422, "Epoint əməliyyatı sifarişlə uyğun gəlmir.");
    if (["paid", "refunded"].includes(order.payment_status)) return false;
    await client.query(
      "UPDATE epoint_checkouts SET redirect_url=NULL WHERE order_id=$1",
      [order.id],
    );
    if (!result.success) {
      await markFailed(client, order);
      return false;
    }
    await confirmPayment(client, order.id, {
      provider: "epoint",
      reference: result.reference,
      amount: result.amount,
      currency: "AZN",
    });
    return order.status === "pending";
  });
  if (paid) {
    try {
      await transaction((client) => fulfill(client, result.orderId));
    } catch (error) {
      // Payment is committed. The existing worker retries delivery.
      if (error.status !== 409)
        console.error("Epoint delivery retry", error.code || "internal");
    }
  }
  changed();
  res.json({ accepted: true });
}
