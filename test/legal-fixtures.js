import assert from "node:assert/strict";
export async function approveTestWheel() {
  const { config } = await import("../src/config.js");
  const { pool } = await import("../src/db.js");
  const { campaignSnapshot, digest } = await import("../src/legal-core.js");
  const db = new URL(config.database);
  assert.equal(process.env.NODE_ENV, "test");
  assert.ok(
    db.pathname.endsWith("_test") &&
      ["localhost", "127.0.0.1"].includes(db.hostname),
    "Never write test approvals outside an isolated local database",
  );
  config.rewardsParticipation = true;
  await pool.query(`UPDATE entities SET data=data||'{"enabled":true,"status":"active"}'::jsonb WHERE collection='wheel' AND id='main'`);
  const actual = await campaignSnapshot();
  await pool.query(
    "UPDATE company_legal_settings SET wheel_review=$1 WHERE id=true",
    [
      JSON.stringify({
        approved: true,
        reviewer: "TEST FIXTURE ONLY",
        reference: "TEST FIXTURE ONLY - not a real legal approval",
        startsAt: new Date(Date.now() - 86400000).toISOString(),
        endsAt: new Date(Date.now() + 86400000).toISOString(),
        configHash: digest(JSON.stringify(actual)),
      }),
    ],
  );
}
