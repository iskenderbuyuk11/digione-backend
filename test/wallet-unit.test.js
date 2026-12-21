import test from "node:test";
import assert from "node:assert/strict";
import { walletDelta, WALLET_MAX_CENTS } from "../src/wallet.js";
import fs from "node:fs/promises";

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
  assert.match(checkout, /expectedTotalCents:quote\.totalCents/);
  assert.match(checkout, /selected\.available===false/);
  assert.match(checkout, /shortfallCents/);
  assert.match(admin, /expectedBalanceCents:before/);
  assert.match(admin, /v\.reason\.length>=3/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /wallet_order_payment_once/);
  assert.match(migration, /BEFORE UPDATE OR DELETE/);
});
