import { Router } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { pool, fail } from "./db.js";
import { customerOnly } from "./security.js";
import { balance } from "./commerce.js";
import { wheelState, hasUnclaimedWheelPrize } from "./lucky-wheel.js";
import { bonusTerms, bonusTermsFor } from "./bonus-terms.js";
import { hasClaimableReward, claimReward, recordRewardView, rewardConfig, rewardDashboard } from "./reward-program.js";
export const rewards = Router();
const rewardLimit = rateLimit({
  windowMs: 60000,
  limit: 30,
  keyGenerator: (req) => req.customer?.id || ipKeyGenerator(req.ip),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Bir qədər gözləyin və yenidən cəhd edin." },
});
const readinessLimit = rateLimit({
  windowMs: 60000,
  limit: 30,
  keyGenerator: (req) => req.customer?.id || ipKeyGenerator(req.ip),
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
const noStore = (_, res, next) => { res.set("Cache-Control", "no-store"); next(); };
rewards.use(noStore);
export const rewardSystems = Object.freeze(
  [
    {
      id: "referrals",
      icon: "users",
      title: "Dostlarını dəvət et və mükafatlar qazan",
      description:
        "Dəvət linkini paylaş və dostunun tamamladığı addımlara görə xal qazan.",
    },
    {
      id: "daily",
      icon: "calendar-check",
      title: "Hər gün yeni tapşırıqlar",
      description: "Gündəlik tapşırıqlar və yeni mükafat imkanları bir yerdə.",
    },
    {
      id: "achievements",
      icon: "trophy",
      title: "Nailiyyətlərini tamamla",
      description:
        "Alışların, rəylərin və digər fəaliyyətlərinlə yeni nailiyyətlər aç.",
    },
    {
      id: "wheel",
      icon: "disc-3",
      title: "Şansını sına",
      description: "Şərtləri, mükafatları və şəxsi iştirak tarixçəni kəşf et.",
      url: "/rewards/wheel",
    },
  ].map((s) => Object.freeze({ ...s, status: "coming_soon", enabled: false })),
);
rewards.get("/", async (req, res) => {
  const { settings } = await rewardConfig();
  const terms = req.customer ? await bonusTermsFor(req.customer.id) : null;
  const stats = req.customer
    ? (
        await pool.query(
          "SELECT count(*) FILTER(WHERE prize->>'kind'<>'empty')::int AS won FROM lucky_spins WHERE customer_id=$1",
          [req.customer.id],
        )
      ).rows[0]
    : null;
  res
    .set("Cache-Control", "no-store")
    .json({
      systems: rewardSystems.map((s) => s.id === "wheel" ? s : {
        ...s, enabled: settings[s.id], status: settings[s.id] ? "active" : "inactive",
      }),
      authenticated: !!req.customer,
      bonusBalancePoints: terms?.acceptedAt ? await balance(req.customer.id) : null,
      rewardCount: stats?.won ?? null,
      wheel: req.customer ? await wheelState(req.customer.id) : null,
    });
});
rewards.get("/ready", customerOnly, readinessLimit, async (req, res) => {
  res.json({ ready: await hasClaimableReward(req.customer.id) || await hasUnclaimedWheelPrize(req.customer.id) });
});
rewards.get("/terms", customerOnly, async (req, res) => {
  res.json(await bonusTermsFor(req.customer.id));
});
rewards.post("/terms", customerOnly, rewardLimit, async (req, res) => {
  if (req.body.accepted !== true || req.body.version !== bonusTerms.version)
    fail(422, "Bonus şərtlərinin cari versiyasını təsdiqləyin.");
  await pool.query(`
    INSERT INTO bonus_terms_acceptances(customer_id,version) VALUES($1,$2)
    ON CONFLICT DO NOTHING
  `, [req.customer.id, bonusTerms.version]);
  res.json(await bonusTermsFor(req.customer.id));
});
rewards.get("/program", customerOnly, async (req, res) => {
  const terms = await bonusTermsFor(req.customer.id);
  if (!terms.acceptedAt) return res.json({ terms, program: null });
  const page = Number(req.query.page || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) fail(422, "Səhifə düzgün deyil.");
  res.json({ terms, program: await rewardDashboard(req.customer.id, page) });
});
rewards.post("/claim", customerOnly, rewardLimit, async (req, res) => {
  const { id, day } = req.body;
  if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id))
    fail(422, "Tapşırıq düzgün deyil.");
  const result = await claimReward(req.customer.id, id, day);
  res.json({ ...result, balance: await balance(req.customer.id) });
});
rewards.post("/views", customerOnly, rewardLimit, async (req, res) => {
  const product = req.body.product;
  if (typeof product !== "string" || !product || product.length > 200)
    fail(422, "Məhsul düzgün deyil.");
  if ((await bonusTermsFor(req.customer.id)).acceptedAt)
    await recordRewardView(req.customer.id, product);
  res.status(204).end();
});
rewards.post("/referrals/verify", rewardLimit, async (req, res) => {
  fail(410, "Köhnə dəvət linki artıq etibarlı deyil. Profilim bölməsindən yeni e-mail təsdiqləmə məktubu istəyin.");
});
rewards.get("/history", customerOnly, async (req, res) => {
  const page = Number(req.query.page || 1);
  if (!Number.isInteger(page) || page < 1 || page > 100000)
    fail(422, "Səhifə düzgün deyil.");
  const [items, count] = await Promise.all([
    pool.query(
      "SELECT id,prize,claim_status,created_at,campaign_version FROM lucky_spins WHERE customer_id=$1 ORDER BY created_at DESC,id LIMIT 10 OFFSET $2",
      [req.customer.id, (page - 1) * 10],
    ),
    pool.query(
      "SELECT count(*)::int AS total FROM lucky_spins WHERE customer_id=$1",
      [req.customer.id],
    ),
  ]);
  res
    .set("Cache-Control", "no-store")
    .json({
      items: items.rows,
      page,
      total: count.rows[0].total,
      pageSize: 10,
    });
});
