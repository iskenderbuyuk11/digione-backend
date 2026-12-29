import {config} from "./config.js";
import {fail,pool,transaction} from "./db.js";
import {changeOrder,confirmPayment,fulfill} from "./commerce.js";
import {changed} from "./events.js";
import {fpayOrigin,fpayRequest,paymentKeyPattern} from "./fpay.js";

export function startFpay(id) {
  return transaction(async client => {
    const order = (await client.query("SELECT * FROM orders WHERE id=$1 AND payment_method='fizza' FOR UPDATE",[id])).rows[0];
    if (!order) fail(404,"Fizza Pay sifarişi tapılmadı.");
    if (order.status !== "pending" || order.payment_status !== "unpaid") return {order};
    const existing = (await client.query("SELECT redirect_url FROM fpay_checkouts WHERE order_id=$1",[id])).rows[0];
    if (existing) return {order,redirectUrl:existing.redirect_url};
    const profile = (await client.query("SELECT name,phone FROM customers WHERE id=$1",[order.customer_id])).rows[0];
    const data = await fpayRequest("/get-payment-key",{
      merchantName:process.env.FPAY_MERCHANT_NAME,merchantTransactionId:id,amount:order.total_cents,
      transactionType:"SMS",paymentMethod:"CARD",lang:"az",description:"DIGIONE DGN-"+order.number,
      customer:{fullName:profile.name,phone:profile.phone},
      callbackUrl:new URL("/api/payments/fpay/return",config.apiOrigin).href,
      webhookUrl:new URL("/api/payments/fpay/result",config.apiOrigin).href,
    });
    const url = URL.canParse(data.redirectUrl) && new URL(data.redirectUrl);
    if (!paymentKeyPattern.test(data.paymentKey) || !url || url.origin !== fpayOrigin || url.username || url.password)
      fail(502,"Fizza Pay ödəniş ünvanı etibarsızdır.");
    await client.query("INSERT INTO fpay_checkouts(order_id,payment_key,redirect_url) VALUES($1,$2,$3)",[id,data.paymentKey,url.href]);
    return {order,redirectUrl:url.href};
  });
}
async function checkout(key) {
  if (!paymentKeyPattern.test(key)) fail(404,"Ödəniş tapılmadı.");
  const row = (await pool.query("SELECT order_id FROM fpay_checkouts WHERE payment_key=$1",[key])).rows[0];
  if (!row) fail(404,"Ödəniş tapılmadı.");
  return row.order_id;
}
async function reconcile(id,key) {
  const payment = await fpayRequest("/result",{paymentKey:key});
  const deliver = await transaction(async client => {
    const order = (await client.query("SELECT * FROM orders WHERE id=$1 AND payment_method='fizza' FOR UPDATE",[id])).rows[0];
    if (!order || payment.paymentKey !== key || payment.merchantTransactionId !== id ||
        payment.merchantName !== process.env.FPAY_MERCHANT_NAME || payment.transactionType !== "SMS" ||
        payment.currency !== order.currency || order.currency !== "AZN")
      fail(422,"Fizza Pay əməliyyatı sifarişlə uyğun gəlmir.");
    if (order.payment_status !== "unpaid") return false;
    if (payment.amount !== order.total_cents) fail(422, "FPay məbləği sifarişlə uyğun gəlmir.");
    if (payment.status === "SUCCESS") {
      const confirmation = await confirmPayment(client,id,{provider:"fizza",reference:key,amount:payment.amount,currency:payment.currency});
      return order.status === "pending" && !confirmation.needsRefund;
    }
    if (order.status === "pending" && ["ERROR","CANCELED","TIMEOUT"].includes(payment.status)) {
      await changeOrder(client,id,"failed","Fizza Pay ödənişi tamamlanmadı.",{id:null,name:"Fizza Pay"});
      await client.query("UPDATE orders SET payment_status='failed' WHERE id=$1",[id]);
      if (order.coupon_id) await client.query("DELETE FROM coupon_redemptions WHERE order_id=$1",[id]);
    }
    return false;
  });
  if (deliver) {
    try { await transaction(client=>fulfill(client,id)); }
    catch(error) { if (error.status !== 409) console.error("Fizza delivery retry",error.code || "internal"); }
  }
  changed();
}
export async function fpayWebhook(req,res) {
  const key = req.params.key;
  await reconcile(await checkout(key),key);
  res.json({accepted:true});
}
export async function fpayReturn(req,res) {
  const key = req.params.key;
  const id = await checkout(key);
  try { await reconcile(id,key); } catch(error) { console.error("Fizza return check",error.status || "internal"); }
  const url = new URL("/checkout",config.origin);
  url.searchParams.set("order",id);
  res.redirect(303,url.href);
}
