import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
const source = await fs.readFile(
  new URL("../../frontend/assets/js/game-accounts.js", import.meta.url),
  "utf8",
);
class Element extends EventTarget {
  value = "";
  innerHTML = "";
  attributes = {};
  classes = new Set();
  classList = {
    add: (v) => this.classes.add(v),
    toggle: (v, on) => (on ? this.classes.add(v) : this.classes.delete(v)),
  };
  setAttribute(key, value) {
    this.attributes[key] = value;
  }
  matches() {
    return false;
  }
}
function fixture({ ready = true } = {}) {
  let time = Date.now(),
    counter = 0;
  const timers = new Map(),
    calls = [],
    storage = new Map(),
    document = new EventTarget();
  const input = new Element(),
    status = new Element(),
    indicator = new Element(),
    help = new Element(),
    host = new Element();
  host.querySelector = (selector) =>
    ({
      input,
      ".pg-lookup-status": status,
      ".pg-input-state": indicator,
      ".pg-help": help,
    })[selector];
  const window = {
    DigioneSite: { integrations: { pubgLookupAvailable: ready } },
    DigioneCategoryUI: { icon: (name) => `<svg>${name}</svg>` },
    DigioneApi: {
      request(path, options) {
        let resolve, reject;
        const promise = new Promise((a, b) => {
          resolve = a;
          reject = b;
        });
        calls.push({ path, ...options, resolve, reject });
        return promise;
      },
    },
  };
  const clock = {
    tick(ms) {
      const target = time + ms;
      while (true) {
        const next = [...timers]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        time = next[1].at;
        next[1].fn();
      }
      time = target;
    },
    now: () => time,
  };
  class ClockDate extends Date {
    static now() {
      return time;
    }
  }
  vm.runInNewContext(source, {
    window,
    document,
    sessionStorage: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
    },
    AbortController,
    Event,
    Date: ClockDate,
    setTimeout: (fn, delay) => {
      timers.set(++counter, { fn, at: time + delay });
      return counter;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  const mounted = window.DigioneGame.mountLookup(host, { required: true });
  return {
    window,
    input,
    status,
    host,
    calls,
    clock,
    mounted,
    type(value) {
      input.value = value;
      input.dispatchEvent(new Event("input"));
    },
    success(call = 0) {
      const request = calls[call];
      request.resolve({
        playerId: request.body.playerId,
        nickname: "Real provider fixture",
        verified: true,
        verificationToken: "signed-test-token",
        expiresAt: new Date(time + 600000).toISOString(),
      });
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
test("Player lookup debounces typing, rejects malformed IDs and deduplicates requests", async () => {
  const f = fixture();
  f.type("abc");
  f.clock.tick(1000);
  assert.equal(f.calls.length, 0);
  assert.equal(f.input.attributes["aria-invalid"], "true");
  f.type("51234");
  f.clock.tick(400);
  f.type("5123456789");
  f.clock.tick(599);
  assert.equal(f.calls.length, 0);
  f.clock.tick(1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.input.attributes["aria-busy"], "true");
  f.type("5123456789");
  f.clock.tick(1000);
  assert.equal(f.calls.length, 1);
  f.success();
  await settle();
  assert.equal(f.window.DigioneGame.current().verified, true);
  assert.match(f.status.innerHTML, /Oyunçu təsdiqləndi/);
  assert.equal(f.window.DigioneGame.orderAccount().playerId, "5123456789");
  f.mounted.destroy();
});
test("Player lookup aborts stale requests, ignores late results and invalidates a changed ID", async () => {
  const f = fixture();
  f.type("5123456789");
  f.clock.tick(600);
  const first = f.calls[0];
  f.type("5987654321");
  assert.equal(first.signal.aborted, true);
  assert.equal(f.window.DigioneGame.current().verified, false);
  f.clock.tick(600);
  first.resolve({
    playerId: "5123456789",
    nickname: "Stale",
    verified: true,
    verificationToken: "old",
    expiresAt: new Date(f.clock.now() + 100000).toISOString(),
  });
  await settle();
  assert.equal(f.window.DigioneGame.current().verified, false);
  f.success(1);
  await settle();
  assert.equal(f.window.DigioneGame.current().playerId, "5987654321");
  assert.match(f.status.innerHTML, /Real provider fixture/);
  f.type("5987654322");
  assert.throws(() => f.window.DigioneGame.orderAccount(), /təsdiqlənməsini/);
  f.mounted.destroy();
});
test("Player not found and provider outages have different states; unavailable integration never confirms", async () => {
  for (const status of [422, 502, 503]) {
    const f = fixture();
    f.type("5123456789");
    f.clock.tick(600);
    f.calls[0].reject(Object.assign(Error("provider"), { status }));
    await settle();
    assert.equal(f.host.classes.has("is-error"), status === 422);
    assert.equal(f.host.classes.has("is-unavailable"), status !== 422);
    assert.equal(f.window.DigioneGame.current().verified, false);
    assert.throws(() => f.window.DigioneGame.orderAccount());
    if (status === 422) assert.match(f.status.innerHTML, /Oyunçu tapılmadı/);
    else assert.doesNotMatch(f.status.innerHTML, /Oyunçu tapılmadı/);
    f.mounted.destroy();
  }
  const f = fixture({ ready: false });
  f.type("5123456789");
  f.clock.tick(600);
  assert.equal(f.calls.length, 0);
  assert.match(f.status.innerHTML, /qoşulmayıb/);
  assert.throws(() => f.window.DigioneGame.orderAccount(), /qoşulmayıb/);
  f.mounted.destroy();
});
test("Expired verification is invalidated and unmounted lookups cancel pending work", async () => {
  const f = fixture();
  f.type("5123456789");
  f.clock.tick(600);
  f.success();
  await settle();
  assert.equal(f.window.DigioneGame.current().verified, true);
  f.clock.tick(600021);
  assert.equal(f.window.DigioneGame.current().verified, false);
  assert.throws(() => f.window.DigioneGame.orderAccount());
  f.mounted.destroy();
  const count = f.calls.length;
  f.clock.tick(2000);
  assert.equal(f.calls.length, count);
  const other = fixture();
  other.type("5123456789");
  other.clock.tick(600);
  other.mounted.destroy();
  assert.equal(other.calls[0].signal.aborted, true);
});
