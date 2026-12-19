import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import "../env.js";

const target = new URL(process.env.TEST_DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(target.hostname) && target.pathname.endsWith("_test"));
process.env.DATABASE_URL = target.href;
process.env.NODE_ENV = "test";
const { pool, transaction } = await import("../src/db.js");
const { syncCatalogUrls } = await import("../src/catalog-urls.js");
const { reconcileRewards } = await import("../src/reward-program.js");
const { issueEmailVerification, confirmEmail } = await import("../src/email-verification.js");
const migrations = new URL("../migrations/", import.meta.url);
after(() => pool.end());

test("Referral migration preserves existing balances, flags inconsistent claims, and requires fresh email proof", async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  for (const name of (await fs.readdir(migrations)).filter((name) => /^0[0-3][0-9]_.*\.sql$/.test(name) && name < "035").sort()) {
    await transaction(async (client) => {
      await client.query(await fs.readFile(new URL(name, migrations), "utf8"));
      if (name === "029_catalog_urls.sql") await syncCatalogUrls(client, { initial: true });
    });
  }
  const inviter = (await pool.query("INSERT INTO customers(name,email,password_hash) VALUES('Legacy Inviter','legacy-inviter@test.invalid','unused') RETURNING id")).rows[0].id;
  const invitee = (await pool.query("INSERT INTO customers(name,email,password_hash) VALUES('Legacy Friend','legacy-friend@test.invalid','unused') RETURNING id")).rows[0].id;
  await pool.query("INSERT INTO reward_referrals(invitee_id,inviter_id,verified_at) VALUES($1,$2,now())", [invitee, inviter]);
  for (const [definition, signal, target, points] of [["register","registration",1,20],["friend-order","spending",1000,40]]) {
    const ledger = (await pool.query("INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,$2,'Legacy referral',$3) RETURNING id", [
      inviter, points, ["reward",inviter,definition,invitee].join(":"),
    ])).rows[0].id;
    await pool.query("INSERT INTO reward_claims(customer_id,definition_id,group_key,signal,target,scope,points,ledger_id) VALUES($1,$2,'referrals',$3,$4,$5,$6,$7)", [
      inviter, definition, signal, target, invitee, points, ledger,
    ]);
  }
  const snapshot = async () => (await pool.query("SELECT id,amount,source_key FROM bonus_ledger ORDER BY id")).rows;
  const original = await snapshot();
  await transaction(async (client) => client.query(await fs.readFile(new URL("035_customer_email_verification.sql", migrations), "utf8")));
  assert.deepEqual(await snapshot(), original);
  const claims = (await pool.query("SELECT definition_id,legacy_review_reason,revoked_at FROM reward_claims ORDER BY definition_id")).rows;
  assert.deepEqual(claims, [
    { definition_id: "friend-order", legacy_review_reason: "historical_requirement_mismatch", revoked_at: null },
    { definition_id: "register", legacy_review_reason: null, revoked_at: null },
  ]);
  assert.equal((await pool.query("SELECT email_verified_at FROM customers WHERE id=$1", [invitee])).rows[0].email_verified_at, null);
  const audit = JSON.parse(execFileSync(process.execPath, ["scripts/referral-audit.js", "--details"], { cwd: new URL("../", import.meta.url), encoding: "utf8" }));
  assert.equal(audit.summary.referrals, 1);
  assert.equal(audit.summary.legacy_verification_without_current_email_proof, 1);
  assert.equal(Number(audit.summary.net_referral_points), 60);
  assert.equal(audit.issues.find((r) => r.issue === "historical_requirement_mismatch").claims, 1);
  assert.equal(audit.details.length, 2);
  assert.ok(audit.details.some((r) => r.issues.includes("historical_requirement_mismatch")));

  await transaction((client) => reconcileRewards(client, invitee));
  assert.deepEqual(await snapshot(), original);
  await confirmEmail((await issueEmailVerification(invitee)).token);
  await transaction((client) => reconcileRewards(client, invitee));
  assert.deepEqual(await snapshot(), original);
});
