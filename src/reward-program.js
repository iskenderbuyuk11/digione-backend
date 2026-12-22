import { pool, transaction, notification, fail } from "./db.js";
import { bonusTermsFor } from "./bonus-terms.js";

export const rewardSignals = {
  referrals: ["registration", "spending", "reviews"],
  daily: ["login", "likes", "orders", "views", "all"],
  achievements: ["orders", "spending", "views", "likes", "reviews", "referrals", "streak", "tasks"],
};

export async function rewardConfig(client = pool) {
  const { data, version } = (
    await client.query("SELECT data,version FROM reward_program_settings WHERE id")
  ).rows[0];
  const definitions = (
    await client.query("SELECT * FROM reward_definitions WHERE deleted_at IS NULL ORDER BY position,id")
  ).rows;
  return { settings: data, version, definitions };
}

const active = (d, group) => d.filter((item) => item.active && item.group_key === group);
export const inviteCode = (value) => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
const receipt = (rule) => ({ signal: rule.signal, target: rule.target });

async function rewardDate(client) {
  return (await client.query(`
    SELECT (now() AT TIME ZONE 'Asia/Baku')::date::text AS day,
      (((now() AT TIME ZONE 'Asia/Baku')::date + 1)::timestamp AT TIME ZONE 'Asia/Baku') AS reset
  `)).rows[0];
}

export async function queueReward(client, id) {
  await client.query(
    "INSERT INTO reward_reconcile_queue(customer_id) VALUES($1) ON CONFLICT(customer_id) DO UPDATE SET queued_at=clock_timestamp()",
    [id],
  );
}

// Only the registration transactions call this function, after inserting a new customer.
export async function attributeReferral(client, id, input) {
  if (input == null || input === "") return;
  const code = inviteCode(input);
  if (!code) fail(422, "Dəvət kodu etibarlı deyil.");
  const { settings } = await rewardConfig(client);
  if (!settings.referrals) fail(409, "Dəvət proqramı hazırda aktiv deyil.");
  const inviter = (await client.query(`
    SELECT c.id FROM reward_invite_codes w JOIN customers c ON c.id=w.customer_id
    WHERE w.code=$1 AND c.id<>$2 AND c.active FOR UPDATE OF c
  `, [code, id])).rows[0];
  if (!inviter) fail(422, "Dəvət kodu etibarlı deyil.");
  const day = await rewardDate(client);
  const { attempts, samePhone, verified } = (await client.query(`
    SELECT
      (SELECT count(*)::int FROM reward_referrals WHERE inviter_id=$1
       AND (created_at AT TIME ZONE 'Asia/Baku')::date=$3::date AND blocked_reason IS NULL) AS attempts,
      EXISTS(SELECT 1 FROM customers c JOIN customers other ON c.id<>other.id
        AND regexp_replace(c.phone,'[^0-9]','','g')=regexp_replace(other.phone,'[^0-9]','','g')
        WHERE c.id=$2 AND regexp_replace(c.phone,'[^0-9]','','g')<>'') AS "samePhone",
      (SELECT email_verified_at IS NOT NULL FROM customers WHERE id=$2) AS verified
  `, [inviter.id, id, day.day])).rows[0];
  const blocked = samePhone ? "Telefon nömrəsi başqa hesabda istifadə olunur"
    : attempts >= settings.referralsPerDay ? "Gündəlik dəvət limiti" : null;
  const inserted = await client.query(`
    INSERT INTO reward_referrals(invitee_id,inviter_id,verified_at,blocked_reason)
    VALUES($1,$2,CASE WHEN $3::boolean AND $4::text IS NULL THEN now() END,$4)
    ON CONFLICT(invitee_id) DO NOTHING
  `, [id, inviter.id, verified, blocked]);
  if (inserted.rowCount && !blocked && verified) await queueReward(client, id);
}

export async function recordRewardView(id, product) {
  await pool.query(`
    INSERT INTO reward_activity(customer_id,kind,day,subject)
    SELECT $1,'views',(now() AT TIME ZONE 'Asia/Baku')::date,e.id
      FROM entities e
      WHERE e.collection='products' AND e.id=$2 AND e.deleted_at IS NULL
        AND e.data->>'isSample' IS DISTINCT FROM 'true'
        AND e.data->>'active' IS DISTINCT FROM 'false'
    ON CONFLICT DO NOTHING
  `, [id, product]);
}

async function facts(client, id, day) {
  return (await client.query(`
    WITH qualified AS (
      SELECT id,total_cents,completed_at FROM orders
      WHERE customer_id=$1 AND status='completed' AND payment_status='paid'
    ), activity AS (
      SELECT kind,day,subject FROM reward_activity WHERE customer_id=$1
    ), streaks AS (
      SELECT day-(row_number() OVER(ORDER BY day))::int AS run
      FROM activity WHERE kind='login'
    ), daily_facts AS (
      SELECT day, count(*) FILTER (WHERE kind='login') AS login,
        count(*) FILTER (WHERE kind='likes') AS likes,
        count(*) FILTER (WHERE kind='views') AS views,
        count(*) FILTER (WHERE kind='orders') AS orders
      FROM (
        SELECT day,kind FROM activity
        UNION ALL
        SELECT (completed_at AT TIME ZONE 'Asia/Baku')::date,'orders' FROM qualified WHERE completed_at IS NOT NULL
      ) e GROUP BY day
    ), daily_done AS (
      SELECT r.id, d.day::text FROM daily_facts d CROSS JOIN reward_definitions r
      WHERE r.group_key='daily' AND r.active AND r.deleted_at IS NULL AND
        CASE r.signal WHEN 'login' THEN d.login WHEN 'likes' THEN d.likes
          WHEN 'views' THEN d.views WHEN 'orders' THEN d.orders ELSE 0 END >= r.target
      UNION
      SELECT definition_id,scope FROM reward_claims
      WHERE customer_id=$1 AND group_key='daily' AND signal<>'all' AND revoked_at IS NULL
    )
    SELECT
      (SELECT count(*)::int FROM qualified) AS orders,
      (SELECT count(*)::int FROM qualified WHERE (completed_at AT TIME ZONE 'Asia/Baku')::date=$2::date) AS day_orders,
      (SELECT coalesce(sum(total_cents),0)::float8 FROM qualified) AS spending,
      (SELECT coalesce(max(total_cents),0) FROM qualified) AS biggest_order,
      (SELECT count(DISTINCT subject)::int FROM activity WHERE kind='views') AS views,
      (SELECT count(DISTINCT subject)::int FROM activity WHERE kind='likes') AS likes,
      (SELECT count(*)::int FROM activity WHERE kind='views' AND day=$2::date) AS day_views,
      (SELECT count(*)::int FROM activity WHERE kind='likes' AND day=$2::date) AS day_likes,
      (SELECT count(*)::int FROM activity WHERE kind='login' AND day=$2::date) AS day_login,
      (SELECT coalesce(max(n),0) FROM (SELECT count(*)::int AS n FROM streaks GROUP BY run) s) AS streak,
      (SELECT count(*)::int FROM daily_done) AS tasks,
      (SELECT count(*)::int FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id
        WHERE r.inviter_id=$1 AND c.email_verified_at IS NOT NULL AND c.active AND r.blocked_reason IS NULL) AS referrals,
      (SELECT count(*)::int FROM entities r JOIN qualified q ON q.id::text=r.data#>>'{purchaseVerification,orderId}'
       WHERE r.collection='reviews' AND r.deleted_at IS NULL AND r.data->>'status'='published'
         AND r.data->>'active' IS DISTINCT FROM 'false' AND r.data->>'customerId'=$1::text
         AND r.data#>>'{purchaseVerification,source}'='server'
         AND r.data#>>'{purchaseVerification,verified}'='true') AS reviews
  `, [id, day])).rows[0];
}

function metric(rule, data, daily = []) {
  if (rule.signal === "all") {
    const core = daily.filter((r) => r.signal !== "all");
    return Number(core.length > 0 && core.every((r) => metric(r, data) >= r.target));
  }
  if (rule.group_key === "daily") return data["day_" + rule.signal] || 0;
  return data[rule.signal] || 0;
}

async function lockCustomer(client, id) {
  return !!(await client.query("SELECT active FROM customers WHERE id=$1 FOR UPDATE", [id])).rows[0]?.active;
}

async function grant(client, id, rule, scope, points, requirements = []) {
  const previous = await client.query(
    "SELECT id FROM reward_claims WHERE customer_id=$1 AND definition_id=$2 AND scope=$3",
    [id, rule.id, scope],
  );
  if (previous.rowCount) return 0;
  const source = `reward:${id}:${rule.id}:${scope}`;
  const ledger = (await client.query(`
    INSERT INTO bonus_ledger(customer_id,amount,reason,source_key) VALUES($1,$2,$3,$4) ON CONFLICT(source_key) DO NOTHING RETURNING id
  `, [id, points, rule.title, source])).rows[0];
  if (!ledger) return 0;
  await client.query(`
    INSERT INTO reward_claims(customer_id,definition_id,group_key,signal,target,scope,points,ledger_id,requirements)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
  `, [id, rule.id, rule.group_key, rule.signal, rule.target, scope, points, ledger.id, JSON.stringify(requirements)]);
  if (rule.group_key === "achievements")
    await notification(client, { customerId: id, kind: "reward", title: "Yeni nailiyyət", message: `${rule.title} · +${points} xal` });
  return points;
}

async function revoke(client, claim) {
  await client.query("UPDATE reward_claims SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL", [claim.id]);
  await client.query(`
    INSERT INTO bonus_ledger(customer_id,amount,reason,source_key)
    VALUES($1,$2,'Mükafat üzrə bonus düzəlişi',$3) ON CONFLICT DO NOTHING
  `, [claim.customer_id, -claim.points, "reward-reversal:" + claim.id]);
}

// Read-only readiness uses the same rule, scope, metrics and caps as claimReward.
export async function hasClaimableReward(id) {
  if (!(await bonusTermsFor(id)).acceptedAt) return false;
  const { settings, definitions } = await rewardConfig();
  const daily = active(definitions, "daily");
  const { day } = await rewardDate(pool);
  const candidates = definitions.filter(r => r.active && r.group_key !== "referrals" && settings[r.group_key]);
  if (!candidates.length) return false;
  const { rows } = await pool.query(
    "SELECT definition_id,scope,points,revoked_at,group_key FROM reward_claims WHERE customer_id=$1 AND scope IN ($2,'lifetime')",
    [id, day],
  );
  const used = rows.filter(r => r.group_key === "daily" && r.scope === day && !r.revoked_at).reduce((sum,r) => sum + r.points, 0);
  const pending = candidates.filter(r => !rows.some(c => c.definition_id === r.id && c.scope === (r.group_key === "daily" ? day : "lifetime")) &&
    (r.group_key !== "daily" || used + r.points <= settings.dailyLimit));
  if (!pending.length) return false;
  const data = await facts(pool, id, day);
  return pending.some(r => metric(r, data, daily) >= r.target);
}

export async function claimReward(id, definition, expectedDay) {
  return transaction(async (client) => {
    if (!await lockCustomer(client, id)) fail(403, "Bu hesab aktiv deyil.");
    if (!(await bonusTermsFor(id, client)).acceptedAt) fail(403, "Bonus şərtlərini qəbul edin.");
    const { settings, definitions } = await rewardConfig(client);
    const rule = definitions.find((r) => r.id === definition && r.active && r.group_key !== "referrals");
    if (!rule || !settings[rule.group_key]) fail(404, "Bu mükafat hazırda aktiv deyil.");
    const { day } = await rewardDate(client);
    if (rule.group_key === "daily" && expectedDay !== day) fail(409, "Yeni gün başlayıb. Tapşırıqları yeniləyin.");
    const scope = rule.group_key === "daily" ? day : "lifetime";
    if ((await client.query(
      "SELECT 1 FROM reward_claims WHERE customer_id=$1 AND definition_id=$2 AND scope=$3",
      [id, rule.id, scope],
    )).rowCount) return { points: 0 };
    const daily = active(definitions, "daily");
    const data = await facts(client, id, day);
    if (metric(rule, data, daily) < rule.target) fail(409, "Tapşırığın şərti hələ tamamlanmayıb.");
    if (rule.group_key === "daily") {
      const used = (await client.query(`
        SELECT coalesce(sum(points),0)::int AS points FROM reward_claims
        WHERE customer_id=$1 AND group_key='daily' AND scope=$2 AND revoked_at IS NULL
      `, [id, day])).rows[0].points;
      if (used + rule.points > settings.dailyLimit) fail(409, "Gündəlik bonus limitinə çatmısınız.");
    }
    const requirements = rule.signal === "all" ? daily.filter((r) => r.signal !== "all").map(receipt) : [];
    return { points: await grant(client, id, rule, scope, rule.points, requirements) };
  });
}

// The legacy referral timestamp is retained for historical claim checks only.
const referralValue = (rule, r, data, requireEmail = true) =>
  !r || !(requireEmail ? r.email_verified_at : r.verified_at) || r.blocked_reason || !r.active
    ? 0
    : rule.signal === "registration" ? 1 : rule.signal === "spending" ? data.biggest_order : data.reviews;

export async function reconcileRewards(client, id) {
  const { day } = await rewardDate(client);
  const relation = (await client.query(
    "SELECT inviter_id FROM reward_referrals WHERE invitee_id=$1", [id],
  )).rows[0];
  const ids = [...new Set([id, relation?.inviter_id].filter(Boolean))].sort();
  const locked = new Set();
  // Lock both accounts in a stable order, then re-read eligibility. Never use
  // a stale verification snapshot taken before a concurrent profile edit.
  for (const owner of ids) {
    if (await lockCustomer(client, owner)) locked.add(owner);
  }
  const referral = (await client.query(`
    SELECT r.*,c.active,c.email_verified_at FROM reward_referrals r
      JOIN customers c ON c.id=r.invitee_id WHERE r.invitee_id=$1 FOR UPDATE OF r
  `, [id])).rows[0];
  const data = await facts(client, id, day);
  const claims = (await client.query(`
    SELECT * FROM reward_claims WHERE revoked_at IS NULL AND
      ((customer_id=$1 AND group_key<>'referrals' AND signal IN ('orders','spending','reviews','all','tasks'))
       OR (group_key='referrals' AND scope=$1::text AND customer_id=$2))
    ORDER BY (signal='tasks'),claimed_at
  `, [id, referral?.inviter_id || null])).rows;
  const days = new Map([[day, data]]);
  for (const claim of claims) {
    if (claim.group_key === "referrals" &&
        (claim.legacy_review_reason || (!referral?.verified_at && !referral?.blocked_reason))) continue;
    if (!days.has(claim.scope) && claim.group_key === "daily")
      days.set(claim.scope, await facts(client, id, claim.scope));
    const claimFacts = claim.signal === "tasks" ? await facts(client, id, day) : days.get(claim.scope) || data;
    const qualifies = claim.group_key === "referrals"
      ? referral && referralValue(claim, referral, data, false) >= claim.target
      : metric(claim, claimFacts,
          claim.requirements.map((r) => ({ ...r, group_key: "daily" }))) >= claim.target;
    if (!qualifies) await revoke(client, claim);
  }
  if (!referral || !locked.has(id) || !locked.has(referral.inviter_id) || !referral.email_verified_at || referral.blocked_reason) return;
  const { settings, definitions } = await rewardConfig(client);
  if (!settings.referrals) return;
  let remaining = settings.referralLimit - (await client.query(`
    SELECT coalesce(sum(points),0)::int AS points FROM reward_claims
    WHERE customer_id=$1 AND group_key='referrals' AND scope=$2
  `, [referral.inviter_id, id])).rows[0].points;
  for (const rule of active(definitions, "referrals")) {
    if (rule.points <= remaining && referralValue(rule, referral, data) >= rule.target)
      remaining -= await grant(client, referral.inviter_id, rule, id, rule.points);
  }
}

export async function processRewardQueue() {
  const queued = (await pool.query("SELECT customer_id FROM reward_reconcile_queue ORDER BY queued_at LIMIT 50")).rows;
  for (const { customer_id: id } of queued) {
    try {
      const queuedAt = await transaction(async (client) => {
        // Serialize workers without holding the queue row while acquiring customer locks.
        const available = (await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS ok", ["reward-queue:" + id])).rows[0].ok;
        if (!available) return;
        const current = (await client.query("SELECT queued_at::text FROM reward_reconcile_queue WHERE customer_id=$1", [id])).rows[0];
        if (!current) return;
        await reconcileRewards(client, id);
        return current.queued_at;
      });
      if (queuedAt)
        await pool.query("DELETE FROM reward_reconcile_queue WHERE customer_id=$1 AND queued_at=$2::timestamptz", [id, queuedAt]);
    } catch (error) {
      console.error("Rewards reconciliation:", error.code || "internal");
    }
  }
  await pool.query("DELETE FROM reward_referral_tokens WHERE expires_at<now()");
  await pool.query("DELETE FROM customer_email_verifications WHERE expires_at<now()");
  await pool.query("DELETE FROM customer_email_verification_requests WHERE requested_at<now()-interval '1 day'");
}

export async function rewardDashboard(id, page, { createInvite = true } = {}) {
  const { settings, definitions } = await rewardConfig();
  const { day, reset } = await rewardDate(pool);
  const [data, totals, claimRows, referrals] = await Promise.all([
    facts(pool, id, day),
    pool.query(`
      SELECT coalesce(sum(amount),0)::float8 AS balance,
        coalesce(sum(amount) FILTER (WHERE amount>0),0)::float8 AS earned
      FROM bonus_ledger WHERE customer_id=$1
    `, [id]),
    pool.query(`
      SELECT definition_id,scope,points,revoked_at FROM reward_claims WHERE customer_id=$1 AND (scope IN ($2,'lifetime'))
    `, [id, day]),
    pool.query(`
      SELECT r.invitee_id,r.created_at,r.verified_at,r.blocked_reason,c.active,c.email_verified_at,
        left(split_part(c.name,' ',1),1)||'***' AS name,
        coalesce(o.biggest_order,0) AS biggest_order,coalesce(v.reviews,0) AS reviews
      FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id
      LEFT JOIN LATERAL (
        SELECT max(total_cents) AS biggest_order FROM orders
        WHERE customer_id=r.invitee_id AND status='completed' AND payment_status='paid'
      ) o ON true
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS reviews FROM entities e
        JOIN orders q ON q.id::text=e.data#>>'{purchaseVerification,orderId}' AND q.customer_id=r.invitee_id
          AND q.status='completed' AND q.payment_status='paid'
        WHERE e.collection='reviews' AND e.data->>'customerId'=r.invitee_id::text
          AND e.deleted_at IS NULL AND e.data->>'status'='published' AND e.data->>'active' IS DISTINCT FROM 'false'
          AND e.data#>>'{purchaseVerification,source}'='server' AND e.data#>>'{purchaseVerification,verified}'='true'
      ) v ON true
      WHERE inviter_id=$1 ORDER BY r.created_at DESC,r.invitee_id LIMIT 12 OFFSET $2
    `, [id, (page - 1) * 12]),
  ]);
  const definitionsFor = (group) => settings[group] ? active(definitions, group) : [];
  const daily = definitionsFor("daily");
  const decorate = (rule) => {
    const claim = claimRows.rows.find((c) => c.definition_id === rule.id);
    const progress = metric(rule, data, daily);
    return { ...rule, progress, claimed: !!claim && !claim.revoked_at, revoked: !!claim?.revoked_at };
  };
  const referralRules = definitionsFor("referrals");
  const friends = referrals.rows;
  const [friendClaims, referralTotals, invite] = await Promise.all([
    pool.query(`
      SELECT definition_id,scope,points,revoked_at FROM reward_claims
      WHERE customer_id=$1 AND group_key='referrals' AND scope=ANY($2::text[])
    `, [id, friends.map((r) => r.invitee_id)]),
    pool.query(`
      WITH summary AS (
        SELECT r.*,c.active,c.email_verified_at,
          (EXISTS (SELECT 1 FROM reward_definitions d WHERE d.group_key='referrals' AND d.active AND d.deleted_at IS NULL)
            AND NOT EXISTS (
              SELECT 1 FROM reward_definitions d WHERE d.group_key='referrals' AND d.active AND d.deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM reward_claims rc WHERE rc.customer_id=$1
                  AND rc.definition_id=d.id AND rc.scope=r.invitee_id::text AND rc.revoked_at IS NULL)
            )) AS all_paid
        FROM reward_referrals r JOIN customers c ON c.id=r.invitee_id WHERE r.inviter_id=$1
      )
      SELECT count(*)::int AS invited,
        count(*) FILTER (WHERE email_verified_at IS NOT NULL AND blocked_reason IS NULL AND active)::int AS registered,
        count(*) FILTER (WHERE email_verified_at IS NOT NULL AND blocked_reason IS NULL AND active AND all_paid)::int AS completed,
        count(*) FILTER (WHERE blocked_reason IS NULL AND active AND (email_verified_at IS NULL OR NOT all_paid))::int AS "pendingCount",
        count(*) FILTER (WHERE blocked_reason IS NOT NULL OR NOT active)::int AS blocked,
        count(*) FILTER (WHERE email_verified_at IS NOT NULL AND blocked_reason IS NULL AND active AND EXISTS (SELECT 1 FROM orders o WHERE o.customer_id=r.invitee_id AND o.status='completed' AND o.payment_status='paid'))::int AS buyers,
        (SELECT coalesce(sum(points),0)::int FROM reward_claims WHERE customer_id=$1 AND group_key='referrals' AND revoked_at IS NULL) AS points,
        coalesce(sum(CASE WHEN r.blocked_reason IS NULL AND r.active AND $3::boolean THEN least(
          (SELECT coalesce(sum(d.points),0) FROM reward_definitions d
            WHERE d.group_key='referrals' AND d.active AND d.deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM reward_claims c WHERE c.customer_id=$1 AND c.definition_id=d.id AND c.scope=r.invitee_id::text)),
          greatest(0,$2::int-(SELECT coalesce(sum(c.points),0) FROM reward_claims c
            WHERE c.customer_id=$1 AND c.group_key='referrals' AND c.scope=r.invitee_id::text))
        ) ELSE 0 END),0)::float8 AS pending
      FROM summary r
    `, [id, settings.referralLimit, settings.referrals]),
    createInvite && settings.referrals ? pool.query(`
      INSERT INTO reward_invite_codes(customer_id) VALUES($1)
      ON CONFLICT DO NOTHING RETURNING code
    `, [id]) : null,
  ]);
  let code = invite?.rows[0]?.code;
  if (invite && !code) {
    // A concurrent request can create the customer's code; re-read it in a
    // fresh statement. Retry a rare random-code collision without replacing it.
    for (let attempt = 0; attempt < 4 && !code; attempt++) {
      code = (await pool.query("SELECT code FROM reward_invite_codes WHERE customer_id=$1", [id])).rows[0]?.code;
      if (!code) code = (await pool.query(
        "INSERT INTO reward_invite_codes(customer_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING code", [id],
      )).rows[0]?.code;
    }
    if (!code) fail(503, "Dəvət kodu hazırda yaradıla bilmədi. Yenidən cəhd edin.");
  }
  return {
    now: new Date(),
    day,
    reset,
    settings,
    totals: { ...totals.rows[0], tasks: data.tasks, achievements: claimRows.rows.filter((r) => r.scope === "lifetime" && !r.revoked_at).length },
    daily: daily.map(decorate),
    dailyEarned: claimRows.rows.filter((r) => r.scope === day && !r.revoked_at).reduce((sum, r) => sum + r.points, 0),
    achievements: definitionsFor("achievements").map(decorate),
    referrals: {
      code,
      page,
      totals: referralTotals.rows[0],
      rules: referralRules,
      friends: friends.map(({ invitee_id, name, created_at, verified_at, email_verified_at, blocked_reason, active, ...values }) => {
        const claims = friendClaims.rows.filter((r) => r.scope === invitee_id);
        const remaining = Math.max(0, settings.referralLimit - claims.reduce((n, c) => n + c.points, 0));
        const blocked = !!blocked_reason || !active;
        const tasks = referralRules.map((rule) => {
          const claim = claims.find((r) => r.definition_id === rule.id);
          const ready = referralValue(rule, { email_verified_at, blocked_reason, active }, values) >= rule.target;
          const status = claim ? (claim.revoked_at ? "revoked" : "paid")
            : blocked ? "blocked" : !email_verified_at ? "email"
              : rule.points > remaining ? "limit" : ready ? "queued" : "requirement";
          return { id: rule.id, status, ready, points: claim && !claim.revoked_at ? claim.points : 0 };
        });
        return {
          name, createdAt: created_at, verified: !!email_verified_at, blocked,
          completed: !!email_verified_at && !blocked && tasks.length > 0 && tasks.every((t) => t.status === "paid"),
          tasks,
        };
      }),
    },
  };
}
