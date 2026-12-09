import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
const source = await fs.readFile(
  new URL("../../frontend/assets/js/cart-sync.js", import.meta.url),
  "utf8",
);
async function harness(request) {
  const document = new EventTarget();
  document.hidden = false;
  let cart = {};
  const window = new EventTarget();
  window.DigioneShop = {
    getCart: () => ({ ...cart }),
    setCart: (value) => {
      cart = { ...value };
      document.dispatchEvent(new Event("digione:shop-update"));
    },
  };
  window.DigioneApi = { session: async () => ({ id: "qa" }), request };
  vm.runInNewContext(source, {
    window,
    document,
    Event,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    console,
  });
  await window.DigioneCartSync.ready();
  return {
    window,
    document,
    shop: window.DigioneShop,
    sync: window.DigioneCartSync,
  };
}
test("Cart sync awaits an already running save before checkout navigation", async () => {
  let release, started;
  const entered = new Promise((resolve) => (started = resolve));
  const h = await harness(async (path, options) => {
    if (!options) return { items: [], updatedAt: null };
    started();
    await new Promise((resolve) => (release = resolve));
    return { items: options.body.items, updatedAt: "revision-1" };
  });
  h.shop.setCart({ "product::USD10": 2 });
  await entered;
  let finished = false;
  const promise = h.sync.flush().then(() => (finished = true));
  await Promise.resolve();
  assert.equal(finished, false);
  release();
  await promise;
  assert.equal(finished, true);
  assert.equal(h.shop.getCart()["product::USD10"], 2);
});
test("Cart sync merges a device conflict and retains untouched remote lines", async () => {
  let reads = 0,
    writes = 0,
    saved;
  const h = await harness(async (path, options) => {
    if (!options)
      return ++reads === 1
        ? { items: [{ id: "a", quantity: 1 }], updatedAt: "r1" }
        : {
            items: [
              { id: "a", quantity: 1 },
              { id: "remote", quantity: 3 },
            ],
            updatedAt: "r2",
          };
    if (++writes === 1) throw Object.assign(Error("Conflict"), { status: 409 });
    saved = options.body;
    return { items: saved.items, updatedAt: "r3" };
  });
  h.shop.setCart({ a: 2 });
  await h.sync.flush();
  assert.equal(h.shop.getCart().a, 2);
  assert.equal(h.shop.getCart().remote, 3);
  assert.equal(saved.updatedAt, "r2");
});
