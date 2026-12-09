import { Router } from "express";
import { pool, fail } from "./db.js";
import { customerOnly } from "./security.js";
import { balance } from "./commerce.js";
import { wheelState } from "./lucky-wheel.js";
export const rewards = Router();
export const rewardSystems = Object.freeze(
  [
    {
      id: "referrals",
      icon: "users",
      title: "Dostlarını dəvət et və mükafatlar qazan",
      description:
        "Dostlarınla Digione-ni paylaşmaq üçün yeni imkanlar hazırlanır.",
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
        "Uzunmüddətli məqsədlərin üçün yeni nailiyyət sistemi hazırlanır.",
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
      systems: rewardSystems,
      authenticated: !!req.customer,
      bonusBalancePoints: req.customer ? await balance(req.customer.id) : null,
      rewardCount: stats?.won ?? null,
      wheel: req.customer ? await wheelState(req.customer.id) : null,
    });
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
