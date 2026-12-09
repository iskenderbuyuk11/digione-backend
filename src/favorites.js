import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool, transaction, fail } from "./db.js";
import { customerOnly } from "./security.js";
export const favorites = Router();
favorites.use(customerOnly);
favorites.use(
  rateLimit({
    windowMs: 60000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Bir qədər gözləyin və yenidən cəhd edin." },
  }),
);
async function ids(id, client = pool) {
  return (
    await client.query(
      "SELECT f.product_id FROM customer_favorites f JOIN entities e ON e.collection='products' AND e.id=f.product_id AND e.deleted_at IS NULL AND coalesce((e.data->>'active')::boolean,true) WHERE f.customer_id=$1 ORDER BY f.created_at DESC",
      [id],
    )
  ).rows.map((r) => r.product_id);
}
favorites.get("/", async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ids: await ids(req.customer.id) });
});
favorites.post("/merge", async (req, res) => {
  const v = z
    .array(z.string().min(1).max(200))
    .max(200)
    .safeParse(req.body.ids);
  if (!v.success) fail(422, "Favori məhsul siyahısını yoxlayın.");
  const result = await transaction(async (client) => {
    await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
      req.customer.id,
    ]);
    const count = Number(
      (
        await client.query(
          "SELECT count(*) FROM customer_favorites WHERE customer_id=$1",
          [req.customer.id],
        )
      ).rows[0].count,
    );
    await client.query(
      "INSERT INTO customer_favorites(customer_id,product_id) SELECT $1,id FROM entities WHERE collection='products' AND id=ANY($2::text[]) AND deleted_at IS NULL AND coalesce((data->>'active')::boolean,true) ORDER BY id LIMIT $3 ON CONFLICT DO NOTHING",
      [req.customer.id, [...new Set(v.data)], Math.max(0, 500 - count)],
    );
    return ids(req.customer.id, client);
  });
  res.json({ ids: result });
});
favorites.put("/:id", async (req, res) => {
  if (!z.string().min(1).max(200).safeParse(req.params.id).success)
    fail(422, "Məhsulu yoxlayın.");
  await transaction(async (client) => {
    await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
      req.customer.id,
    ]);
    if (
      Number(
        (
          await client.query(
            "SELECT count(*) FROM customer_favorites WHERE customer_id=$1",
            [req.customer.id],
          )
        ).rows[0].count,
      ) >= 500
    )
      fail(422, "Favorilərdə maksimum 500 məhsul saxlamaq olar.");
    const r = await client.query(
      "INSERT INTO customer_favorites(customer_id,product_id) SELECT $1,id FROM entities WHERE collection='products' AND id=$2 AND deleted_at IS NULL AND coalesce((data->>'active')::boolean,true) ON CONFLICT DO NOTHING RETURNING product_id",
      [req.customer.id, req.params.id],
    );
    if (
      !r.rowCount &&
      !(
        await client.query(
          "SELECT 1 FROM customer_favorites WHERE customer_id=$1 AND product_id=$2",
          [req.customer.id, req.params.id],
        )
      ).rowCount
    )
      fail(404, "Məhsul tapılmadı.");
  });
  res.json({ ok: true });
});
favorites.delete("/:id", async (req, res) => {
  await pool.query(
    "DELETE FROM customer_favorites WHERE customer_id=$1 AND product_id=$2",
    [req.customer.id, req.params.id],
  );
  res.json({ ok: true });
});
favorites.delete("/", async (req, res) => {
  await pool.query("DELETE FROM customer_favorites WHERE customer_id=$1", [
    req.customer.id,
  ]);
  res.json({ ok: true });
});
