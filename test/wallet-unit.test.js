import test from "node:test";
import assert from "node:assert/strict";
import { walletDelta, WALLET_MAX_CENTS } from "../src/wallet.js";
import fs from "node:fs/promises";
import vm from "node:vm";

test("wallet adjustments use integer cents and cannot produce a negative or excessive balance", () => {
  assert.equal(walletDelta(1000, "add", 250), 250);
  assert.equal(walletDelta(1000, "subtract", 1000), -1000);
  assert.equal(walletDelta(1000, "set", 0), -1000);
  assert.equal(walletDelta(1000, "set", 1200), 200);
  for (const args of [
    [100, "subtract", 101],
    [100, "set", 100],
    [0, "add", 0.5],
    [0, "add", -1],
    [0, "add", "100"],
    [WALLET_MAX_CENTS, "add", 1],
    [1, "unknown", 1],
  ]) {
    assert.throws(
      () => walletDelta(...args),
      (e) => [409, 422].includes(e.status),
    );
  }
});

test("wallet checkout submits the quoted cents and displays the shortfall; admin preview requires reason", async () => {
  const checkout = await fs.readFile(
    new URL("../../frontend/assets/js/cart.js", import.meta.url),
    "utf8",
  );
  const admin = await fs.readFile(
    new URL("../../frontend/admin/assets/admin.js", import.meta.url),
    "utf8",
  );
  const migration = await fs.readFile(
    new URL("../migrations/041_customer_wallet_payments.sql", import.meta.url),
    "utf8",
  );
  assert.match(checkout, /expectedTotalCents:approvedTotalCents/);
  assert.match(checkout, /latestQuote\.totalCents !== approvedTotalCents/);
  assert.match(checkout, /Yekun qiymət dəyişib\. Məbləği yenidən yoxlayın/);
  assert.match(checkout, /selected\.available===false/);
  assert.match(checkout, /shortfallCents/);
  assert.match(admin, /expectedBalanceCents:before/);
  assert.match(admin, /v\.reason\.length>=3/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /wallet_order_payment_once/);
  assert.match(migration, /BEFORE UPDATE OR DELETE/);
});

// Run the actual cart mount, quote and submit handlers with a small DOM double.
// No HTTP request or real money is involved.
async function checkoutHarness(quotes) {
  const source = await fs.readFile(new URL("../../frontend/assets/js/cart.js", import.meta.url), "utf8");
  const nodes = new Map(), handlers = new Map(), timers = new Map();
  let timerId = 0;
  const node = () => ({
    dataset: {}, classList: { add() {}, remove() {} },
    querySelector: select, querySelectorAll: () => [],
    setAttribute() {}, toggleAttribute() {}, append() {}, before() {}, after() {}, remove() {}, scrollIntoView() {},
    addEventListener(type, handler) { handlers.set(type, handler); },
  });
  function select(selector) {
    if (!nodes.has(selector)) nodes.set(selector, node());
    return nodes.get(selector);
  }
  select('[name="paymentMethod"]:checked').value = "wallet";
  const submissions = [], requests = [];
  const window = {
    DigioneShop: {
      products: [{ id: "qa", name: "QA", cents: 1000, oldCents: 1000 }],
      getCart: () => ({ qa: 1 }), setCart() {}, formatPrice: cents => (cents / 100).toFixed(2),
    },
    DigioneApi: { async request(path, options) {
      if (path === "customer/checkout/quote") {
        requests.push(JSON.parse(JSON.stringify(options.body)));
        return quotes.shift();
      }
      if (path.startsWith("upsell?")) return { rows: [] };
      return new Promise(() => {});
    } },
  };
  vm.runInNewContext(source, {
    window, document: { createElement: node, addEventListener() {} },
    location: { pathname: "/checkout" }, AbortController, URLSearchParams,
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  const controller = window.DigioneCart.mount(node(), {
    mode: "checkout", summary: {},
    async onSubmit(body) { submissions.push(JSON.parse(JSON.stringify(body))); },
  });
  async function tick() {
    const callbacks = [...timers.values()];
    timers.clear();
    for (const callback of callbacks) await callback();
  }
  await tick();
  return {
    nodes, submissions, requests, tick,
    submit: () => handlers.get("submit")({ target: { matches: () => true }, preventDefault() {} }),
    destroy: () => controller.destroy(),
  };
}
const walletQuote = totalCents => ({ totalCents, discountCents: 1000-totalCents, paymentMethods: [{ id: "wallet", name: "Wallet", available: true, balanceCents: 5000 }] });

test("wallet sends the approved server total, not the locally displayed product price", async () => {
  const harness = await checkoutHarness([walletQuote(850), walletQuote(850)]);
  assert.equal(harness.nodes.get("[data-cart-total]").textContent, "8.50");
  await harness.submit();
  assert.equal(harness.submissions.length, 1);
  assert.equal(harness.submissions[0].expectedTotalCents, 850);
  assert.equal(harness.submissions[0].paymentMethod, "wallet");
  assert.deepEqual(harness.requests[0], harness.requests[1]);
  assert.equal(harness.nodes.get("[data-cart-total]").textContent, "8.50");
  harness.destroy();
});

test("wallet price change requires a fresh confirmation and a missing total cannot submit", async () => {
  const harness = await checkoutHarness([walletQuote(850), walletQuote(900), walletQuote(900), walletQuote(900)]);
  await harness.submit();
  assert.equal(harness.submissions.length, 0);
  assert.match(harness.nodes.get("[data-checkout-error]").textContent, /Yekun qiymət dəyişib/);
  await harness.tick();
  assert.equal(harness.nodes.get("[data-cart-total]").textContent, "9.00");
  await harness.submit();
  assert.equal(harness.submissions[0].expectedTotalCents, 900);
  harness.destroy();

  const incomplete = await checkoutHarness([walletQuote(undefined)]);
  assert.equal(incomplete.nodes.get("button.ct-submit").disabled, true);
  await incomplete.submit();
  assert.equal(incomplete.submissions.length, 0);
  incomplete.destroy();
});
