import crypto from "node:crypto";
import { pool, fail, HttpError } from "./db.js";
import { getWheelSettings } from "./wheel-settings.js";
export const digest = (value) =>
  crypto
    .createHash("sha256")
    .update(Buffer.isBuffer(value) ? value : String(value))
    .digest("hex");
export const legalLock = (client) =>
  client.query("SELECT pg_advisory_xact_lock(891080)");
export const legalAudit = (client, actor, action, target, detail = {}) =>
  client.query(
    "INSERT INTO legal_audit_logs(actor_id,action,target,detail) VALUES($1,$2,$3,$4)",
    [actor?.id || actor || null, action, target, JSON.stringify(detail)],
  );
export const legalSettings = async (client = pool) =>
  (await client.query("SELECT * FROM company_legal_settings WHERE id=true"))
    .rows[0];
export function legalError(message, requirements = []) {
  const e = new HttpError(428, message);
  e.code = "LEGAL_ACCEPTANCE_REQUIRED";
  e.requirements = requirements;
  return e;
}
export async function currentVersions(client = pool) {
  return (
    await client.query(
      `SELECT DISTINCT ON(d.id) d.id AS document_id,d.slug,d.category,d.is_contract,v.id AS version_id,v.title,v.summary,v.version,v.body_html,v.content_hash,v.requires_reaccept,v.effective_at,v.published_at,v.updated_at,v.sources,v.company_snapshot,v.campaign_snapshot FROM legal_documents d JOIN legal_document_versions v ON v.document_id=d.id WHERE v.status='published' AND v.effective_at<=now() ORDER BY d.id,v.effective_at DESC,v.published_at DESC`,
    )
  ).rows;
}
export async function legalRequirements(context, actor = null, client = pool) {
  const settings = await legalSettings(client);
  if (!settings.enforcement_enabled)
    return { enabled: false, context, items: [], groups: [] };
  const rules = (
    await client.query(
      "SELECT * FROM legal_acceptance_requirements WHERE context=$1 ORDER BY group_key,document_slug",
      [context],
    )
  ).rows;
  if (!rules.length) fail(422, "Naməlum hüquqi təsdiq konteksti.");
  const versions = await currentVersions(client),
    items = [];
  for (const r of rules) {
    const v = versions.find((v) => v.slug === r.document_slug);
    if (!v) fail(503, "Tələb olunan hüquqi sənəd hələ qüvvəyə minməyib.");
    let accepted = false;
    if (actor && !r.per_operation)
      accepted = !!(
        await client.query(
          `SELECT 1 FROM legal_acceptances WHERE actor_type=$1 AND actor_id=$2 AND document_id=$3 AND (version_id=$4 OR $5=false) AND kind=$6 AND ($6<>'consent' OR (context=$7 AND evidence->>'requirementGroup'=$8 AND evidence->>'noticeLabel'=$9)) LIMIT 1`,
          [
            actor.type,
            actor.id,
            v.document_id,
            v.version_id,
            v.requires_reaccept,
            r.kind,
            context,
            r.group_key,
            r.label,
          ],
        )
      ).rowCount;
    const { body_html, sources, company_snapshot, campaign_snapshot, ...safe } =
      v;
    items.push({
      ...safe,
      kind: r.kind,
      label: r.label,
      group: r.group_key,
      perOperation: r.per_operation,
      accepted,
    });
  }
  return {
    enabled: true,
    context,
    items,
    earlyPerformance:
      context === "checkout" && settings.data.earlyPerformanceRequired
        ? {
            text: settings.data.earlyPerformanceText,
            hash: digest(settings.data.earlyPerformanceText),
          }
        : null,
    groups: [...new Set(items.filter((i) => !i.accepted).map((i) => i.group))],
  };
}
export async function validateLegal(context, actor, input = {}, client = pool) {
  await legalLock(client);
  // Recheck account scope under the same lock as publication and the business mutation.
  // The legal namespace also hosts topups, so routing middleware alone is insufficient.
  if (
    (actor?.type === "customer" &&
      ["checkout", "topup", "wheel"].includes(context)) ||
    (actor?.type === "streamer" && context === "widget")
  ) {
    const pending = await pendingLegal(actor, client);
    if (pending.length)
      throw legalError(
        "Əvvəlcə hesabın qüvvədə olan müqavilələrini təsdiqləyin.",
        pending,
      );
  }
  const result = await legalRequirements(context, actor, client);
  const proofs = Array.isArray(input?.items) ? input.items : [];
  const missing = result.items.filter(
    (i) =>
      !i.accepted &&
      !proofs.some(
        (p) =>
          p?.accepted === true &&
          p.versionId === i.version_id &&
          p.hash === i.content_hash,
      ),
  );
  if (
    result.earlyPerformance &&
    (input.earlyPerformance !== true ||
      input.earlyPerformanceHash !== result.earlyPerformance.hash)
  )
    throw legalError(
      "Rəqəmsal icranın ayrıca şərtini oxuyub təsdiqləyin.",
      result.items,
    );
  if (missing.length)
    throw legalError(
      "Davam etmək üçün qüvvədə olan sənədləri təsdiqləyin.",
      result.items,
    );
  return result;
}
export async function recordLegal(
  client,
  context,
  actor,
  input = {},
  operationId = null,
  { idRequired = false } = {},
) {
  const r = await validateLegal(context, actor, input, client);
  if (r.enabled && idRequired && input.idConfirmed !== true)
    throw legalError(
      "Daxil edilən oyunçu məlumatlarının düzgünlüyünü ayrıca təsdiqləyin.",
      r.items,
    );
  if (["checkout", "topup"].includes(context) && r.enabled && !operationId)
    fail(422, "Təsdiq real əməliyyatla əlaqələndirilməlidir.");
  const page =
    typeof input.page === "string" && input.page.startsWith("/")
      ? input.page.slice(0, 200)
      : "/" + context;
  for (const i of r.items.filter((i) => !i.accepted))
    await client.query(
      `INSERT INTO legal_acceptances(actor_type,actor_id,document_id,version_id,version,content_hash,context,kind,page,operation_id,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        actor.type,
        String(actor.id),
        i.document_id,
        i.version_id,
        i.version,
        i.content_hash,
        context,
        i.kind,
        page,
        operationId,
        JSON.stringify({
          requirementGroup: i.group,
          noticeLabel: i.label,
          ...(idRequired ? { idConfirmed: true } : {}),
          ...(r.earlyPerformance
            ? {
                earlyPerformance: {
                  accepted: true,
                  notice: r.earlyPerformance.text,
                  noticeHash: r.earlyPerformance.hash,
                },
              }
            : {}),
        }),
      ],
    );

  if (r.enabled && r.earlyPerformance) {
    const i = r.items.find((i) => i.slug === "sales-agreement");
    await client.query(
      `INSERT INTO legal_acceptances(actor_type,actor_id,document_id,version_id,version,content_hash,context,kind,page,operation_id,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,'consent',$8,$9,$10)`,
      [
        actor.type,
        String(actor.id),
        i.document_id,
        i.version_id,
        i.version,
        i.content_hash,
        context,
        page,
        operationId,
        JSON.stringify({
          purpose: "early-digital-performance",
          notice: r.earlyPerformance.text,
          noticeHash: r.earlyPerformance.hash,
        }),
      ],
    );
  }
  if (r.items.some((i) => !i.accepted))
    await legalAudit(client, actor, "accepted", context, {
      operationId,
      versions: r.items.filter((i) => !i.accepted).map((i) => i.version_id),
    });
  if (context === "checkout" && r.enabled)
    await client.query(
      `INSERT INTO legal_notification_jobs(event_key,customer_id,kind,payload) VALUES($1,$2,'order-acceptance',$3) ON CONFLICT DO NOTHING`,
      [
        "order:" + operationId,
        actor.id,
        JSON.stringify({
          operationId,
          versions: r.items.map((i) => ({
            title: i.title,
            version: i.version,
            hash: i.content_hash,
          })),
        }),
      ],
    );
  if (context === "registration" && r.enabled && input.marketing === true) {
    const notice = (await currentVersions(client)).find(
      (v) => v.slug === "email-notification-policy",
    );
    if (
      !notice ||
      input.marketingNotice?.versionId !== notice.version_id ||
      input.marketingNotice?.hash !== notice.content_hash
    )
      fail(409, "Marketinq bildiriş sənədinin cari versiyası ilə tanış olun.");
    await client.query(
      "INSERT INTO legal_marketing_preferences(customer_id,allowed,notice_version_id,notice_hash) VALUES($1,true,$2,$3)",
      [actor.id, notice.version_id, notice.content_hash],
    );
  }
  return r;
}
export async function pendingLegal(actor, client = pool) {
  return (
    await legalRequirements(
      actor.type === "streamer" ? "streamer-login" : "login",
      actor,
      client,
    )
  ).items.filter((i) => !i.accepted);
}
export async function customerLegalGate(req, res, next) {
  if (
    !req.customer ||
    !/^\/api\/(?:customer(?:\/|$)|wheel\/(?:state|spin)|demo\/orders$|streamer\/launch$)/.test(
      req.path,
    )
  )
    return next();
  if (
    /^\/api\/(?:legal(?:\/|$)|auth\/(?:csrf$|customer\/(?:session|logout)$)|streamer\/(?:public\/|qr$)|health$|storefront-data\.js$|catalog(?:\/|$))/.test(
      req.path,
    )
  )
    return next();
  // Administrators keep their separate authorization; a customer cookie never grants admin permissions.
  if (
    req.path.startsWith("/api/admin/") ||
    req.path.startsWith("/api/support-admin/")
  )
    return next();
  const missing = await pendingLegal({ type: "customer", id: req.customer.id });
  if (missing.length)
    throw legalError(
      "Hesabdan istifadəni davam etdirmək üçün yenilənmiş müqavilələri təsdiqləyin.",
      missing,
    );
  next();
}
export async function campaignSnapshot(client = pool) {
  const { campaignVersion, ...settings } = await getWheelSettings(client, true);
  return {
    ...settings,
    prizes: settings.prizes.map(({ quantity, ...prize }) => prize),
    timezone: "Asia/Baku",
    couponValidityDays: 30,
    weeklySpinLimit: settings.weeklyLimit,
  };
}
export async function assertWheelReviewed(client = pool) {
  const s = await legalSettings(client),
    actual = await campaignSnapshot(client),
    review = s.wheel_review;
  if (
    !review?.approved ||
    !review.reference ||
    !review.reviewer ||
    !review.startsAt ||
    !review.endsAt ||
    review.configHash !== digest(JSON.stringify(actual))
  )
    fail(
      403,
      "Şans çarxı hüquqi yoxlama və kampaniya təsdiqi tamamlanana qədər bağlıdır.",
    );
  if (
    Date.now() < Date.parse(review.startsAt) ||
    Date.now() >= Date.parse(review.endsAt)
  )
    fail(403, "Kampaniya hazırda aktiv deyil.");
  return { settings: actual, review };
}
