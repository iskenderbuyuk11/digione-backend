import { Router } from "express";
import { z } from "zod";
import { pool, transaction, fail, audit } from "./db.js";
import { can, requirePermission, validateEntity } from "./modules.js";
import { catalogLock, syncCatalogUrls } from "./catalog-urls.js";
import { changed } from "./events.js";

export const catalogWorkspace = Router();
const variants = `(CASE WHEN jsonb_typeof(e.data->'variants')='array' THEN e.data->'variants' ELSE '[]'::jsonb END)`;
const liveVariants = `SELECT v FROM jsonb_array_elements(${variants}) v WHERE coalesce(v->>'active','true')<>'false'`;
// Match checkout. A product with variants is purchasable only by SKU.
export const catalogStock = `(CASE WHEN e.data->>'delivery'='automatic' THEN
  (SELECT count(*) FROM inventory_codes ic WHERE ic.product_id=e.id AND ic.state='available'
    AND ((${variants}='[]'::jsonb AND ic.variant_sku='') OR ic.variant_sku IN (SELECT v->>'sku' FROM (${liveVariants}) choices)))
  WHEN ${variants}<>'[]'::jsonb THEN coalesce((SELECT sum((v->>'stock')::bigint) FROM (${liveVariants}) choices),0)
  ELSE coalesce(nullif(e.data->>'stock','')::bigint,0) END)`;
const threshold = `coalesce(nullif(e.data->>'lowStockThreshold','')::int,5)`;
const price = `nullif(e.data->>'price','')::numeric`;
export function catalogFilters(collection, query = {}) {
  const product = collection === "products";
  if (!["products", "categories", "subcategories"].includes(collection))
    fail(404, "Bölmə tapılmadı.");
  const values = [product ? "products" : "categories"];
  const param = (value) => "$" + values.push(value);
  const clauses = ["e.collection=$1", "e.deleted_at IS NULL"];
  if (!product)
    clauses.push(
      `coalesce(e.data->>'parentId','')${collection === "categories" ? "=" : "<>"}''`,
    );
  const text = (key) =>
    String(query[key] ?? "")
      .trim()
      .slice(0, 200);
  if (text("q")) {
    const q = param("%" + text("q").replace(/[\\%_]/g, "\\$&") + "%");
    clauses.push(
      `(e.id ILIKE ${q} OR e.data->>'name' ILIKE ${q} OR e.data->>'slug' ILIKE ${q} ${product ? `OR EXISTS (SELECT 1 FROM jsonb_array_elements(${variants}) v WHERE v->>'sku' ILIKE ${q})` : ""})`,
    );
  }
  if (["true", "false"].includes(text("status")))
    clauses.push(`coalesce(e.data->>'active','true')=${param(text("status"))}`);
  if (text("categoryId") && collection !== "categories")
    clauses.push(
      `e.data->>'${product ? "categoryId" : "parentId"}'=${param(text("categoryId"))}`,
    );
  if (product) {
    for (const [key, op] of [
      ["minPrice", ">="],
      ["maxPrice", "<="],
    ]) {
      if (!text(key)) continue;
      const amount = Number(text(key));
      if (!Number.isFinite(amount) || amount < 0)
        fail(422, "Qiymət aralığını yoxlayın.");
      clauses.push(`${price} ${op} ${param(amount)}`);
    }
    switch (text("stock")) {
      case "zero":
        clauses.push(`${catalogStock}<=0`);
        break;
      case "low":
        clauses.push(`${catalogStock} BETWEEN 1 AND ${threshold}`);
        break;
      case "ready":
        clauses.push(`${catalogStock}>${threshold}`);
        break;
      case "":
        break;
      default:
        fail(422, "Stok filtri yanlışdır.");
    }
  }
  const sorts = {
    position: "e.position,e.created_at",
    name: "e.data->>'name'",
    newest: "e.created_at DESC",
    oldest: "e.created_at",
    updated: "e.updated_at DESC",
    ...(product ? { priceAsc: price, priceDesc: price + " DESC" } : {}),
  };
  const sort = text("sort") || "position";
  if (!Object.hasOwn(sorts, sort)) fail(422, "Sıralama yanlışdır.");
  return { where: clauses.join(" AND "), values, order: sorts[sort] + ",e.id" };
}

catalogWorkspace.get("/:collection", async (req, res) => {
  const { collection } = req.params;
  if (!can(req.admin, collection)) fail(403, "Baxmaq səlahiyyəti yoxdur.");
  const { where, values, order } = catalogFilters(collection, req.query);
  const limit = Math.min(
    100,
    Math.max(1, Number.parseInt(req.query.limit) || 24),
  );
  const page = Math.min(
    1000000,
    Math.max(1, Number.parseInt(req.query.page) || 1),
  );
  const product = collection === "products";
  const computed = product ? `${catalogStock}::int AS stock` : `0 AS stock`;
  // Full descriptions, galleries and category product arrays belong to the editor only.
  const { rows } = await pool.query(
    `SELECT e.id,e.version,
      e.data - ARRAY['description','gallery','instructions','refundPolicy','productIds','seoDescription'] AS data,
      ${computed},count(*) OVER() AS full_count
    FROM entities e WHERE ${where} ORDER BY ${order}
    LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, limit, (page - 1) * limit],
  );
  if (rows.length) {
    const ids = rows.map((r) => r.id);
    const counts = product
      ? await pool.query(
          `SELECT i.product_id AS id,sum(i.quantity)::int AS sales
      FROM order_items i JOIN orders o ON o.id=i.order_id
      WHERE i.product_id=ANY($1::text[]) AND o.payment_status='paid' GROUP BY i.product_id`,
          [ids],
        )
      : await pool.query(
          `SELECT coalesce(data->>'categoryId',data->>'parentId') AS id,
      count(*) FILTER (WHERE collection='products')::int AS products,
      count(*) FILTER (WHERE collection='categories')::int AS children
      FROM entities WHERE deleted_at IS NULL AND
      ((collection='products' AND data->>'categoryId'=ANY($1::text[])) OR
       (collection='categories' AND data->>'parentId'=ANY($1::text[]))) GROUP BY 1`,
          [ids],
        );
    const byId = new Map(counts.rows.map((row) => [row.id, row]));
    for (const row of rows) {
      Object.assign(row, byId.get(row.id));
      if (product && Array.isArray(row.data.variants)) {
        row.data.variants = row.data.variants.map(({ name, sku, active }) => ({
          name,
          sku,
          active,
        }));
      }
    }
  }
  res.json({
    items: rows,
    total: Number(rows[0]?.full_count || 0),
    page,
    limit,
  });
});

const amount = z.number().finite().min(-1000000).max(1000000);
const id = z.string().min(1).max(200);
const bulk = z.object({
  items: z
    .array(z.object({ id, version: z.number().int().nonnegative() }))
    .min(1)
    .max(100),
  change: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("price"),
      mode: z.enum(["percent", "amount", "set"]),
      value: amount,
    }),
    z.object({
      type: z.literal("discount"),
      mode: z.enum(["percent", "amount"]),
      value: amount.nonnegative(),
    }),
    z.object({
      type: z.literal("stock"),
      value: z.number().int().min(0).max(10000000),
    }),
    z.object({ type: z.literal("category"), categoryId: id }),
  ]),
});

function adjustPrice(item, change) {
  const current = Math.round(item.price * 100);
  const regular = Math.round((item.oldPrice || item.price) * 100);
  const discount = change.type === "discount";
  const source = discount ? regular : current;
  const delta =
    change.mode === "percent"
      ? Math.round((source * change.value) / 100)
      : Math.round(change.value * 100);
  const next =
    change.mode === "set" ? delta : source + (discount ? -delta : delta);
  const oldPrice = discount
    ? regular
    : regular === current
      ? next
      : Math.max(regular, next);
  return { price: next / 100, oldPrice: oldPrice / 100 };
}

// Only write the changed fields. Existing legacy metadata and variant keys stay intact.
export function productChange(data, change) {
  const patch = {};
  if (change.type === "category") patch.categoryId = change.categoryId;
  else {
    if (change.type === "stock" && data.delivery === "automatic")
      fail(
        422,
        "Avtomatik məhsulların stoku kodlarla idarə edilir. Yalnız manual məhsulları seçin.",
      );
    const adjust = (item) =>
      change.type === "stock"
        ? { stock: change.value }
        : adjustPrice(item, change);
    if (change.type !== "stock" || !data.variants?.length)
      Object.assign(patch, adjust(data));
    if (data.variants?.length)
      patch.variants = data.variants.map((item) => ({
        ...item,
        ...adjust(item),
      }));
  }
  const checked = validateEntity("products", patch, {
    oldPrice: data.price,
    ...data,
  });
  if (Object.hasOwn(patch, "price")) patch.discount = checked.discount;
  return patch;
}

async function runBulk(req, res, apply) {
  const parsed = bulk.safeParse(req.body);
  if (!parsed.success)
    fail(422, "Məhsul seçimini və əməliyyatın dəyərini yoxlayın.");
  const { items, change } = parsed.data;
  const versions = new Map(items.map((item) => [item.id, item.version]));
  if (versions.size !== items.length)
    fail(422, "Məhsul yalnız bir dəfə seçilə bilər.");
  const result = await transaction(async (client) => {
    if (apply && change.type === "category") await catalogLock(client);
    if (change.type === "category") {
      const category = (
        await client.query(
          `SELECT coalesce((
          SELECT child.id FROM entities child WHERE child.collection='categories' AND child.deleted_at IS NULL
          AND parent.data->>'game'='pubg-mobile' AND coalesce(parent.data->>'parentId','')=''
          AND child.data->>'parentId'=parent.id AND child.data->>'pubgSection'='id-yukleme' LIMIT 1),parent.id) AS id
        FROM entities parent WHERE parent.collection='categories' AND parent.deleted_at IS NULL AND parent.id=$1${apply ? " FOR SHARE" : ""}`,
          [change.categoryId],
        )
      ).rows[0];
      if (!category) fail(422, "Kateqoriya tapılmadı.");
      change.categoryId = category.id;
    }
    const { rows } = await client.query(
      `SELECT id,version,data FROM entities WHERE collection='products' AND deleted_at IS NULL AND id=ANY($1::text[]) ORDER BY id${apply ? " FOR UPDATE" : ""}`,
      [[...versions.keys()]],
    );
    if (
      rows.length !== items.length ||
      rows.some((r) => r.version !== versions.get(r.id))
    )
      fail(409, "Məhsullar dəyişib. Siyahını yeniləyib təkrar yoxlayın.");
    const preview = [];
    for (const row of rows) {
      const { data, id } = row;
      let patch;
      try {
        patch = productChange(data, change);
      } catch (e) {
        if (e.status === 422) fail(422, `${data.name} · ${e.message}`);
        throw e;
      }
      const key =
        change.type === "category"
          ? "categoryId"
          : change.type === "stock"
            ? "stock"
            : "price";
      function compare(name, from, to) {
        preview.push({ name, from: from[key] ?? 0, to: to[key] });
      }
      if (Object.hasOwn(patch, key)) compare(data.name, data, patch);
      patch.variants?.forEach((variant, i) =>
        compare(`${data.name} / ${variant.name}`, data.variants[i], variant),
      );
      if (apply) {
        await client.query(
          "UPDATE entities SET data=data||$2::jsonb,version=version+1,updated_at=now() WHERE collection='products' AND id=$1",
          [id, JSON.stringify(patch)],
        );
        await audit(
          client,
          req.admin,
          "bulk_" + change.type,
          "products",
          id,
          change,
        );
      }
    }
    if (apply && change.type === "category") await syncCatalogUrls(client);
    return preview;
  });
  if (apply) changed("products");
  res.json(apply ? { ok: true } : { preview: result });
}
for (const action of ["preview", "apply"]) {
  catalogWorkspace.post(
    "/products/" + action,
    requirePermission("products"),
    requirePermission("products", "update"),
    (req, res) => runBulk(req, res, action === "apply"),
  );
}
