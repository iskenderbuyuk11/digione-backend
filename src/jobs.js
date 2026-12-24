import {runLegalNotifications} from './legal-notifications.js';
import { pool, transaction, notification } from "./db.js";
import { fulfill, releaseOrder } from "./commerce.js";
import { audit } from "./db.js";
import { changed } from "./events.js";
import { processRewardQueue } from "./reward-program.js";
let running = false;
export async function runJobs() {
  if (running) return;
  running = true;
  try {
    // Referral processing must not be blocked by an unrelated notification job.
    await processRewardQueue().catch((error) => console.error("Rewards worker:", error.code || "internal"));
    await runLegalNotifications();
    const expiredCampaigns = (
      await pool.query(
        "UPDATE entities SET data=jsonb_set(data,'{active}','false'::jsonb),version=version+1,updated_at=now() WHERE collection IN ('discounts','coupons','banners') AND deleted_at IS NULL AND data->>'active'='true' AND nullif(data->>'endsAt','')::timestamptz<=now() RETURNING collection,id",
      )
    ).rows;
    const scheduled = (
      await pool.query(
        "UPDATE entities SET data=jsonb_set(data,'{status}','\"published\"'::jsonb),version=version+1,updated_at=now() WHERE collection='news' AND deleted_at IS NULL AND data->>'status'='scheduled' AND nullif(data->>'publishAt','')::timestamptz<=now() RETURNING id",
      )
    ).rows;
    const started = (
      await pool.query(
        "UPDATE entities SET data=jsonb_set(data,'{startNotified}','true'::jsonb) WHERE collection IN ('banners','discounts','coupons') AND deleted_at IS NULL AND data->>'active'='true' AND nullif(data->>'startsAt','')::timestamptz<=now() AND coalesce(data->>'startNotified','false')='false' RETURNING id",
      )
    ).rows;
    for (const row of expiredCampaigns)
      await audit(pool, null, "expired", row.collection, row.id);
    for (const row of scheduled)
      await audit(pool, null, "scheduled_published", "news", row.id);
    if (expiredCampaigns.length || scheduled.length || started.length)
      changed();
    await pool.query("DELETE FROM sessions WHERE expires_at<now()");
    await pool.query("DELETE FROM auth_challenges WHERE expires_at<now()");
    await pool.query("DELETE FROM google_login_states WHERE expires_at<now()");
    await pool.query("DELETE FROM google_pending_links WHERE expires_at<now()");
    await pool.query("DELETE FROM streamer_sessions WHERE expires_at<now()");
    await pool.query("DELETE FROM streamer_handoffs WHERE expires_at<now()");
    await pool.query("DELETE FROM streamer_tokens WHERE expires_at<now()");
    await pool.query("DELETE FROM admin_security_events WHERE created_at<now()-interval '90 days'");
    await pool.query("DELETE FROM admin_security_ip_state WHERE first_seen_at<now()-interval '30 days' AND coalesce(locked_until,now())<now() AND coalesce(last_failure_at,first_seen_at)<now()-interval '30 days'");
    await pool.query("DELETE FROM admin_security_geo_cache WHERE expires_at<now()-interval '30 days'");
    const expired = (
      await pool.query(
        "SELECT id FROM orders WHERE status='pending' AND payment_status='unpaid' AND created_at<now()-interval '30 minutes' LIMIT 100",
      )
    ).rows;
    for (const { id } of expired)
      await transaction(async (client) => {
        const order = (
          await client.query(
            "SELECT * FROM orders WHERE id=$1 AND status='pending' AND payment_status='unpaid' FOR UPDATE SKIP LOCKED",
            [id],
          )
        ).rows[0];
        if (!order) return;
        await releaseOrder(client, order);
        if (order.payment_method === "epoint") {
          await client.query("UPDATE epoint_checkouts SET redirect_url=NULL WHERE order_id=$1", [id]);
          if (order.coupon_id)
            await client.query("DELETE FROM coupon_redemptions WHERE order_id=$1", [id]);
        }
        await client.query(
          "UPDATE orders SET status='cancelled',note='Ödəniş üçün 30 dəqiqəlik müddət bitdi',updated_at=now() WHERE id=$1",
          [id],
        );
        await client.query(
          "INSERT INTO order_history(order_id,status,note) VALUES($1,'cancelled','Ödəniş müddəti bitdi')",
          [id],
        );
      });
    const pending = (
      await pool.query(
        "SELECT id FROM orders WHERE payment_status='paid' AND status IN ('payment_confirmed','preparing') ORDER BY paid_at LIMIT 50",
      )
    ).rows;
    for (const { id } of pending) {
      try {
        const result = await transaction((client) => fulfill(client, id));
        if (result.completed) changed();
      } catch (error) {
        if (error.status !== 409)
          console.error("Fulfillment worker error:", error.code || "internal");
      }
    }
    const low = (
      await pool.query(
        "SELECT e.id,e.data->>'name' AS name FROM entities e WHERE e.collection='products' AND e.deleted_at IS NULL AND e.data->>'delivery'='automatic' AND (SELECT count(*) FROM inventory_codes c WHERE c.product_id=e.id AND c.state='available')<=coalesce((e.data->>'lowStockThreshold')::int,5) AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.kind='low_stock' AND n.message LIKE '%'||e.id||'%' AND n.created_at>now()-interval '24 hours')",
      )
    ).rows;
    for (const p of low)
      await notification(pool, {
        title: "Kod ehtiyatı azalır",
        message: `${p.name} — ${p.id}: yeni kod əlavə edin.`,
        kind: "low_stock",
      });
  } finally {
    running = false;
  }
}
