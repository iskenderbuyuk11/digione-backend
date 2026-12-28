import { fpayAvailable } from "./fpay.js";
import { fail } from "./db.js";
import { epointAvailable } from "./epoint.js";

// One basis point is 0.01%. Calculate on the net amount, once per transaction.
const rates = Object.freeze({epoint:200, fizza:200, giftcard:200, wallet:200});
export function pricePayment(amountCents, method) {
  const feeBps = Object.hasOwn(rates,method) ? rates[method] : 0;
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > 2147483647)
    fail(422,"Məbləğ düzgün deyil.");
  const feeCents = Math.floor((amountCents * feeBps + 5000) / 10000);
  const totalCents = amountCents + feeCents;
  if (totalCents > 2147483647) fail(422,"Məbləğ icazə verilən həddi keçir.");
  return {feeBps,feeCents,totalCents};
}
export function paymentOptions(amount, balance, {cart=false}={}) {
  const options = [
    {id:"epoint",name:"Epoint",available:epointAvailable()},
    {id:"fizza",name:"Fizza Pay",available:cart && fpayAvailable()},
    {id:"giftcard",name:"Giftcard",available:false},
  ];
  if (balance != null) {
    const shortfallCents = Math.max(0,pricePayment(amount,"wallet").totalCents-balance);
    options.push({id:"wallet",name:"Digione Balansı",balanceCents:balance,shortfallCents,available:shortfallCents===0});
  }
  return options.map(m=>({...m,...pricePayment(amount,m.id)}));
}
