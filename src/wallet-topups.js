import { pool, transaction, notification, fail } from "./db.js";
import { getConfig } from "./security.js";
import { recordLegal } from "./legal-core.js";
import { requestEpoint } from "./epoint.js";
import { paymentOptions } from "./payment-pricing.js";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
async function quote(amount) {
  if (!Number.isInteger(amount) || amount<100 || amount>1000000)
    fail(422,"1–10 000 ₼ aralığında məbləğ daxil edin.");
  if ((await getConfig("settings")).maintenance) fail(503,"Hazırda texniki işlər aparılır.");
  return paymentOptions(amount,null);
}

export function mountTopups(store,auth,limit) {
  const path="/customer/wallet/topup";
  store.post(path+"/quote",auth,limit,async(req,res)=>{
    res.json({paymentMethods:await quote(req.body?.amountCents)});
  });
  store.get(path,auth,async(req,res)=>{
    const page = Number(req.query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) fail(422,"Səhifə nömrəsi yanlışdır.");
    const {rows} = await pool.query(
      `SELECT t.id,t.amount_cents,t.fee_cents,t.status,t.failure_reason,t.created_at,
              l.balance_before_cents,l.balance_after_cents
       FROM wallet_topups t LEFT JOIN customer_wallet_ledger l
         ON l.topup_id=t.id AND l.customer_id=t.customer_id
       WHERE t.customer_id=$1 ORDER BY t.created_at DESC,t.id DESC LIMIT 21 OFFSET $2`,
      [req.customer.id,(page-1)*20],
    );
    res.set("Cache-Control","private, no-store").json({items:rows.slice(0,20),hasMore:rows.length>20});
  });
  store.get(path+"/:id",auth,async(req,res)=>{
    if (!uuid.test(req.params.id)) fail(404,"Əməliyyat tapılmadı.");
    const {rows} = await pool.query('SELECT id,status,amount_cents AS "amountCents",fee_cents AS "feeCents",failure_reason AS "failureReason",created_at AS "createdAt" FROM wallet_topups WHERE id=$1 AND customer_id=$2',[req.params.id,req.customer.id]);
    if (!rows.length) fail(404,"Əməliyyat tapılmadı.");
    res.set("Cache-Control","private, no-store").json(rows[0]);
  });
  store.post(path,auth,limit,async(req,res)=>{
    const {amountCents,requestKey,paymentMethod,expectedTotalCents,legal}=req.body || {};
    const customerId=req.customer.id;
    const method=(await quote(amountCents)).find(m=>m.id===paymentMethod);
    if (!method?.available || paymentMethod!=="epoint") fail(422,"Ödəniş üsulu aktiv deyil.");
    if (!uuid.test(requestKey) || method.totalCents!==expectedTotalCents)
      fail(409,"Məbləği yenidən yoxlayın.");
    // Keep the same provider order ID even after a timeout.
    await transaction(async c=>{
      const created=await c.query(`INSERT INTO wallet_topups(customer_id,request_key,amount_cents,fee_cents,fee_bps)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(customer_id,request_key) DO NOTHING RETURNING id`,
        [customerId,requestKey,amountCents,method.feeCents,method.feeBps]);
      if (created.rowCount) await recordLegal(c,"topup",{type:"customer",id:customerId},legal,created.rows[0].id);
    });
    const result=await transaction(async c=>{
      const row=(await c.query("SELECT * FROM wallet_topups WHERE customer_id=$1 AND request_key=$2 FOR UPDATE",[customerId,requestKey])).rows[0];
      if (row.amount_cents!==amountCents || row.fee_cents!==method.feeCents)
        fail(409,"Əməliyyatın məbləği uyğun gəlmir.");
      if (row.status!=="pending" || row.redirect_url) return {id:row.id,redirectUrl:row.redirect_url};
      const bank=await requestEpoint({id:row.id,total_cents:method.totalCents,currency:"AZN"},{topup:true});
      await c.query("UPDATE wallet_topups SET transaction_id=$2,redirect_url=$3 WHERE id=$1",[row.id,bank.reference,bank.redirect]);
      return {id:row.id,redirectUrl:bank.redirect};
    });
    res.json(result);
  });
}

export async function settleTopup(c,result) {
  const row=(await c.query("SELECT * FROM wallet_topups WHERE id=$1 FOR UPDATE",[result.orderId])).rows[0];
  if (!row) return false;
  if (row.transaction_id!==result.reference || row.amount_cents+row.fee_cents!==result.amount)
    fail(422,"Epoint əməliyyatı balans sorğusuna uyğun gəlmir.");
  if (row.status==="paid") return true;
  if (!result.success) {
    await c.query("UPDATE wallet_topups SET status='failed',failure_reason=$2,redirect_url=NULL WHERE id=$1",[row.id,result.failureReason]);
    return true;
  }
  await c.query(`INSERT INTO customer_wallet_ledger(customer_id,amount_cents,reason,source_key,operation_type,topup_id)
    VALUES($1,$2,'Epoint ilə balans artırılması',$3,'epoint_topup',$4)`,
    [row.customer_id,row.amount_cents,"epoint_topup:"+row.id,row.id]);
  await c.query("UPDATE wallet_topups SET status='paid',failure_reason=NULL,paid_at=now(),redirect_url=NULL WHERE id=$1",[row.id]);
  await notification(c,{customerId:row.customer_id,kind:"payment",title:"Balans artırıldı",message:"Balansınıza "+(row.amount_cents/100).toFixed(2)+" ₼ əlavə edildi."});
  return true;
}
