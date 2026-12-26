import { pool } from "./db.js";
export async function supportCustomer(id) {
  const customer = (
    await pool.query(
      "SELECT id,name,email,phone,avatar,active,created_at,last_seen_at FROM customers WHERE id=$1",
      [id],
    )
  ).rows[0];
  const [totals, wallet, bonus, orders, payments, spins, walletHistory] =
    await Promise.all([
      pool.query(
        "SELECT count(*)::int AS count,count(*) FILTER(WHERE status='completed')::int AS completed,count(*) FILTER(WHERE status IN ('pending','payment_confirmed','preparing'))::int AS pending,coalesce(sum(total_cents) FILTER(WHERE payment_status='paid' AND status NOT IN ('cancelled','refunded')),0)::bigint AS spent FROM confirmed_orders WHERE customer_id=$1",
        [id],
      ),
      pool.query(
        "SELECT coalesce(sum(amount_cents),0) AS n FROM customer_wallet_ledger WHERE customer_id=$1",
        [id],
      ),
      pool.query(
        "SELECT coalesce(sum(amount),0) AS n FROM bonus_ledger WHERE customer_id=$1",
        [id],
      ),
      pool.query(
        "SELECT id,number,status,payment_status,total_cents,created_at FROM confirmed_orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 12",
        [id],
      ),
      pool.query(
        "SELECT p.id,p.provider,p.amount_cents,p.status,p.verified_at,o.number FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.customer_id=$1 ORDER BY p.verified_at DESC LIMIT 12",
        [id],
      ),
      pool.query(
        "SELECT id,prize,coupon_code,coupon_expires_at,claim_status,created_at FROM lucky_spins WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 20",
        [id],
      ),
      pool.query(
        "SELECT id,amount_cents,reason,created_at FROM customer_wallet_ledger WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 12",
        [id],
      ),
    ]);
  return {
    ...customer,
    orderCount: totals.rows[0].count,
    completedOrders: totals.rows[0].completed,
    pendingOrders: totals.rows[0].pending,
    totalSpentCents: Number(totals.rows[0].spent),
    walletCents: Number(wallet.rows[0].n),
    bonusPoints: Number(bonus.rows[0].n),
    orders: orders.rows,
    payments: payments.rows,
    walletHistory: walletHistory.rows,
    spins: spins.rows,
    coupons: spins.rows.filter((s) => s.coupon_code),
  };
}
