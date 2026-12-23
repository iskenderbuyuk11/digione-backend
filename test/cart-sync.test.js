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

test("A late poll cannot undo an acknowledged edit", async () => {
  let reads = 0, release;
  const h = await harness(async (_, options) => {
    if (options) return { items: options.body.items, updatedAt: "r2" };
    if (++reads === 1) return { items: [], updatedAt: null };
    return new Promise(resolve => { release = resolve; });
  });
  const poll = h.sync.refresh();
  h.shop.setCart({ game: 2 });
  await h.sync.flush();
  release({ items: [], updatedAt: null });
  await poll;
  assert.deepEqual(h.shop.getCart(), { game: 2 });
});

test("Rapid undo sends the empty cart even if the first save has not completed", async () => {
  const writes = [];
  let release;
  const h = await harness(async (_, options) => {
    if (!options) return { items: [], updatedAt: null };
    writes.push(options.body);
    if (writes.length === 1) await new Promise(resolve => { release = resolve; });
    return { items: options.body.items, updatedAt: "r" + writes.length };
  });
  h.shop.setCart({ card: 1 });
  h.shop.setCart({});
  release();
  await h.sync.flush();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].updatedAt, "r1");
  assert.equal(writes[1].items.length, 0);
  assert.deepEqual(h.shop.getCart(), {});
});

test("A 409 retry from the previous account cannot merge into a new account", async () => {
  let reads = 0, release, started;
  const blocked = new Promise(resolve => { started = resolve; });
  const h = await harness(async (_, options) => {
    if (options) throw Object.assign(Error("Conflict"), { status: 409 });
    if (++reads === 2) {
      started();
      return new Promise(resolve => { release = resolve; });
    }
    return { items: [{ id: "user" + reads, quantity: 1 }], updatedAt: "r" + reads };
  });
  h.shop.setCart({ user1: 2 });
  const old = h.sync.flush();
  await blocked;
  h.window.DigioneApi.session = async () => ({ id: "another" });
  h.document.dispatchEvent(new Event("digione:auth-change"));
  await h.sync.ready();
  release({ items: [{ id: "old", quantity: 3 }], updatedAt: "r2" });
  await old;
  assert.deepEqual(h.shop.getCart(), { user3: 1 });
});

test("Cross-tab revision updates pull server data without extra PUTs", async () => {
  let count = 0, writes = 0;
  const h = await harness(async (_, options) => {
    if (options) writes++;
    return { items: [{ id: "game", quantity: ++count }], updatedAt: "r" + count };
  });
  h.window.dispatchEvent(Object.assign(new Event("storage"), {
    key: "digione-cart-revision", newValue: "r2",
  }));
  await new Promise(resolve => setImmediate(resolve));
  h.document.dispatchEvent(new Event("digione:shop-update"));
  assert.deepEqual(h.shop.getCart(), { game: 2 });
  assert.equal(writes, 0);
});

test("Invalid product variants are not repeatedly resubmitted by the poller", async () => {
  let writes = 0;
  const h = await harness(async (_, options) => {
    if (!options) return { items: [], updatedAt: null };
    writes++;
    throw Object.assign(Error("Invalid variant"), { status: 422 });
  });
  h.shop.setCart({ "game::disabled": 1 });
  await assert.rejects(h.sync.flush(), /Invalid variant/);
  await h.sync.refresh();
  assert.deepEqual(h.shop.getCart(), {});
  assert.equal(writes, 1);
});
