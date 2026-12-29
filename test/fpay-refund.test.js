import test from "node:test";
import assert from "node:assert/strict";
import {refundFpay} from "../src/fpay.js";

const order = {id: "order-id", total_cents: 500, currency: "AZN"};
const key = "checkout-key";
const paid = {paymentKey: key, merchantTransactionId: order.id, merchantName: "test",
  transactionType: "SMS", currency: "AZN", status: "SUCCESS", amount: 500, totalAmount: 520};
const refunded = {...paid, status: "REFUNDED", amount: 0, totalAmount: 0, refundedAmount: 520};

function mockProvider(t, responses) {
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const [path, data] = responses.shift();
    assert.equal(new URL(url).pathname, path);
    assert.deepEqual(JSON.parse(options.body), path === "/refund" ? {paymentKey: key, amount: 520} : {paymentKey: key});
    return Response.json({status: "OK", data});
  });
  t.after(() => assert.equal(responses.length, 0));
}

process.env.FPAY_MERCHANT_NAME = "test";
process.env.FPAY_AUTH_KEY = "test";

test("refunds the full charge including the cardholder fee and verifies settlement", async t => {
  mockProvider(t, [["/result", paid], ["/refund", {}], ["/result", refunded]]);
  await refundFpay(order, key);
});

test("recovers an already settled refund without sending another refund", async t => {
  mockProvider(t, [["/result", refunded]]);
  await refundFpay(order, key);
});

test("rejects a mismatched transaction before moving money", async t => {
  mockProvider(t, [["/result", {...paid, merchantTransactionId: "different"}]]);
  await assert.rejects(refundFpay(order, key), {status: 422});
});

test("does not book a refund while the payment still has a remaining balance", async t => {
  mockProvider(t, [["/result", paid], ["/refund", {}], ["/result", {...paid, status: "PARTIAL_REFUNDED"}]]);
  await assert.rejects(refundFpay(order, key), {status: 409});
});
