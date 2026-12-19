import { pool } from "../src/db.js";

// Read-only diagnostic; safe before and after migration 035. Never writes a
// balance, claim, customer's email address, or outbox token.
const client = await pool.connect();
try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const required = ["reward_referrals", "reward_claims", "reward_invite_codes", "reward_definitions", "customers", "bonus_ledger", "orders", "entities"];
  const missing = (await client.query("SELECT name FROM unnest($1::text[]) name WHERE to_regclass('public.'||name) IS NULL", [required])).rows.map((r) => r.name);
  if (missing.length) {
    console.log(JSON.stringify({ status: "schema_incomplete", missing, message: "Referral data cannot be audited on this database until its existing reward schema is available." }, null, 2));
    await client.query("COMMIT");
    process.exitCode = 2;
  } else {
  const columns = (await client.query(`
    SELECT table_name,column_name FROM information_schema.columns
    WHERE table_schema='public' AND ((table_name='customers' AND column_name='email_verified_at')
      OR (table_name='reward_claims' AND column_name='legacy_review_reason'))
  `)).rows;
  const migrated = columns.some((c) => c.column_name === "email_verified_at");
  const reviewFlag = columns.some((c) => c.column_name === "legacy_review_reason");
  const emailProof = migrated ? "c.email_verified_at" : "NULL::timestamptz";
  const flagged = reviewFlag ? "rc.legacy_review_reason" : "NULL::text";
  const summary = (await client.query(`
    SELECT
      (SELECT count(*)::int FROM reward_referrals) AS referrals,
      (SELECT count(*)::int FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id
        WHERE r.verified_at IS NOT NULL AND ${emailProof} IS NULL) AS legacy_verification_without_current_email_proof,
      (SELECT count(*)::int FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id
        WHERE ${emailProof} IS NOT NULL) AS current_email_verified,
      (SELECT count(*)::int FROM reward_referrals WHERE blocked_reason IS NOT NULL) AS blocked,
      (SELECT count(*)::int FROM reward_claims WHERE group_key='referrals') AS referral_claims,
      (SELECT coalesce(sum(points),0)::bigint FROM reward_claims WHERE group_key='referrals' AND revoked_at IS NULL) AS net_referral_points,
      (SELECT count(*)::int FROM reward_invite_codes WHERE code !~ '^[a-f0-9]{24}$') AS malformed_codes,
      (SELECT count(*)::int FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id
        WHERE r.created_at>c.created_at+interval '5 minutes') AS potentially_late_attribution,
      (SELECT count(*)::int FROM (SELECT lower(email) FROM customers GROUP BY lower(email) HAVING count(*)>1) d) AS duplicate_email_groups
  `)).rows[0];
  const evidenceSql = `
    WITH evidence AS (
      SELECT rc.id AS claim_id,rc.customer_id AS recipient_id,rc.scope AS invitee_id,rc.definition_id,
        rc.points,rc.revoked_at,rc.claimed_at,
        array_remove(ARRAY[
          CASE WHEN r.invitee_id IS NULL OR r.inviter_id<>rc.customer_id THEN 'relation_mismatch' END,
          CASE WHEN l.customer_id<>rc.customer_id OR l.amount<>rc.points OR
            l.source_key<>'reward:'||rc.customer_id::text||':'||rc.definition_id||':'||rc.scope THEN 'ledger_mismatch' END,
          CASE WHEN (rc.revoked_at IS NOT NULL) IS DISTINCT FROM EXISTS (
            SELECT 1 FROM bonus_ledger b WHERE b.source_key='reward-reversal:'||rc.id::text
              AND b.customer_id=rc.customer_id AND b.amount=-rc.points) THEN 'reversal_mismatch' END,
          CASE WHEN r.verified_at IS NULL OR r.verified_at>rc.claimed_at THEN 'legacy_timestamp_mismatch' END,
          CASE WHEN ${emailProof} IS NULL OR ${emailProof}>rc.claimed_at THEN 'current_email_proof_unavailable_at_award' END,
          CASE WHEN rc.revoked_at IS NULL AND (r.blocked_reason IS NOT NULL OR NOT c.active
            OR CASE rc.signal WHEN 'registration' THEN 1 WHEN 'spending' THEN coalesce(o.biggest_order,0)
              WHEN 'reviews' THEN coalesce(v.reviews,0) ELSE 0 END < rc.target)
            THEN 'historical_requirement_mismatch' END,
          ${flagged}
        ],NULL) AS issues
      FROM reward_claims rc
      LEFT JOIN reward_referrals r ON r.invitee_id::text=rc.scope
      LEFT JOIN customers c ON c.id=r.invitee_id
      JOIN bonus_ledger l ON l.id=rc.ledger_id
      LEFT JOIN LATERAL (
        SELECT max(total_cents) AS biggest_order FROM orders
        WHERE customer_id=r.invitee_id AND status='completed' AND payment_status='paid'
      ) o ON true
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS reviews FROM entities e JOIN orders q
          ON q.id::text=e.data#>>'{purchaseVerification,orderId}' AND q.customer_id=r.invitee_id
          AND q.status='completed' AND q.payment_status='paid'
        WHERE e.collection='reviews' AND e.data->>'customerId'=r.invitee_id::text AND e.deleted_at IS NULL
          AND e.data->>'status'='published' AND e.data->>'active' IS DISTINCT FROM 'false'
          AND e.data#>>'{purchaseVerification,source}'='server' AND e.data#>>'{purchaseVerification,verified}'='true'
      ) v ON true
      WHERE rc.group_key='referrals'
    )
    `;
  const issues = (await client.query(evidenceSql + `
    SELECT issue,count(*)::int AS claims,coalesce(sum(points) FILTER (WHERE revoked_at IS NULL),0)::bigint AS non_revoked_points
    FROM evidence CROSS JOIN LATERAL (SELECT DISTINCT unnest(issues) AS issue) u GROUP BY issue ORDER BY issue
  `)).rows;
  const details = process.argv.includes("--details") ? (await client.query(evidenceSql + `
    SELECT claim_id,recipient_id,invitee_id,definition_id,points,claimed_at,revoked_at,
      ARRAY(SELECT DISTINCT unnest(issues) ORDER BY 1) AS issues
    FROM evidence WHERE cardinality(issues)>0 ORDER BY claimed_at,claim_id
  `)).rows : undefined;
  const orphanCredits = (await client.query(`
    SELECT count(*)::int AS count,coalesce(sum(l.amount),0)::bigint AS points
    FROM bonus_ledger l JOIN reward_definitions d ON d.group_key='referrals' AND d.id=split_part(l.source_key,':',3)
    WHERE l.source_key LIKE 'reward:%' AND NOT EXISTS (SELECT 1 FROM reward_claims c WHERE c.ledger_id=l.id)
  `)).rows[0];
  console.log(JSON.stringify({ migrated, summary, issues, orphanCredits, details }, null, 2));
  await client.query("COMMIT");
  }
} catch (error) {
  await client.query("ROLLBACK");
  console.error("Referral audit failed:", error.code || error.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
