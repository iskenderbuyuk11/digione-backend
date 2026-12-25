import {
  ROOT_CATEGORIES,
  SUBCATEGORIES,
  PRODUCT_GROUPS,
  buildProductPayload,
} from "./catalog-expansion-data.js";
import { validateEntity } from "./modules.js";
import { slugify } from "./catalog-core.js";
import { syncCatalogUrls } from "./catalog-urls.js";

const norm = (value) =>
  String(value || "")
    .toLocaleLowerCase("az")
    .replace(/ə/g, "e")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u")
    .replace(/ğ/g, "g")
    .replace(/ş/g, "s")
    .replace(/ç/g, "c")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "");

export async function importCatalogExpansion(client) {
  const existingCats = (
    await client.query(
      "SELECT id, data FROM entities WHERE collection='categories' AND deleted_at IS NULL",
    )
  ).rows;

  const existingProds = (
    await client.query(
      "SELECT id, data FROM entities WHERE collection='products' AND deleted_at IS NULL",
    )
  ).rows;

  const catIdByKey = new Map();
  let categoriesAdded = 0;
  let subcategoriesAdded = 0;
  let productsAdded = 0;
  let productsSkipped = 0;

  // 1. Resolve or create root categories without modifying existing ones.
  for (const root of ROOT_CATEGORIES) {
    const aliasSet = new Set([norm(root.name), norm(root.id), ...(root.aliases || []).map(norm)]);
    const found = existingCats.find(
      (r) =>
        !String(r.data?.parentId || "").trim() &&
        (r.id === root.id ||
          aliasSet.has(norm(r.id)) ||
          aliasSet.has(norm(r.data?.name)) ||
          (root.game && r.data?.game === root.game)),
    );
    if (found) {
      catIdByKey.set(root.key, found.id);
      continue;
    }
    const data = validateEntity("categories", {
      name: root.name,
      description: root.description || "",
      image: root.image || "",
      adminIcon: root.adminIcon || "",
      game: root.game || "",
      showSection: false,
      count: 6,
      active: true,
      order: root.order || 0,
    });
    data.parentId = "";
    if (root.accent) data.accent = root.accent;
    const inserted = await client.query(
      "INSERT INTO entities(collection,id,data,position) VALUES('categories',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",
      [root.id, data, data.order],
    );
    if (inserted.rowCount) {
      categoriesAdded++;
      existingCats.push({ id: root.id, data });
    }
    catIdByKey.set(root.key, root.id);
  }

  // Ensure PUBG Mobile subcategories exist if PUBG root exists.
  const hasPubgFn = (
    await client.query(
      "SELECT 1 FROM pg_proc WHERE proname = 'ensure_pubg_categories'",
    )
  ).rowCount;
  if (hasPubgFn) {
    await client.query("SELECT ensure_pubg_categories()");
    const refreshed = (
      await client.query(
        "SELECT id, data FROM entities WHERE collection='categories' AND deleted_at IS NULL",
      )
    ).rows;
    existingCats.length = 0;
    existingCats.push(...refreshed);
  }

  // 2. Resolve or create subcategories strictly under their parent root category.
  for (const sub of SUBCATEGORIES) {
    const parentId = catIdByKey.get(sub.parent);
    if (!parentId) continue;

    const found = existingCats.find((r) => {
      if (r.id === sub.id) return true;
      if (r.data?.parentId !== parentId) return false;
      if (sub.pubgSection && r.data?.pubgSection === sub.pubgSection) return true;
      return norm(r.data?.name) === norm(sub.name);
    });
    if (found) {
      catIdByKey.set(sub.key, found.id);
      continue;
    }

    const data = validateEntity("subcategories", {
      parentId,
      name: sub.name,
      description: sub.description || "",
      image: sub.image || "",
      game: sub.game || "",
      active: true,
      order: sub.order || 0,
    });
    if (sub.accent) data.accent = sub.accent;
    if (sub.pubgSection) data.pubgSection = sub.pubgSection;

    const inserted = await client.query(
      "INSERT INTO entities(collection,id,data,position) VALUES('categories',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",
      [sub.id, data, data.order],
    );
    if (inserted.rowCount) {
      subcategoriesAdded++;
      existingCats.push({ id: sub.id, data });
    }
    catIdByKey.set(sub.key, sub.id);
  }

  // 3. Build existing product lookup sets for strict deduplication.
  const existingIds = new Set(existingProds.map((p) => p.id));
  const existingSlugs = new Set(
    existingProds
      .flatMap((p) => [p.data?.slug, slugify(p.data?.name)])
      .filter(Boolean),
  );
  const existingNormNames = new Set(existingProds.map((p) => norm(p.data?.name)));
  const existingCategoryNormNames = new Set(
    existingProds.map((p) => `${p.data?.categoryId || ""}::${norm(p.data?.name)}`),
  );

  // 4. Insert missing products without touching any existing product.
  let orderCounter = 1000;
  for (const { meta, items } of PRODUCT_GROUPS) {
    const categoryId = catIdByKey.get(meta.cat);
    if (!categoryId) continue;

    for (const item of items) {
      orderCounter += 10;
      const raw = buildProductPayload(meta, item, categoryId, orderCounter);
      const nameNorm = norm(raw.name);
      const labelNorm = norm(item.label);
      const candidateSlug = slugify(raw.name);
      const matchKeys = [nameNorm, ...(item.match || []).map(norm)];

      const duplicate =
        existingIds.has(item.id) ||
        (candidateSlug && existingSlugs.has(candidateSlug)) ||
        matchKeys.some((k) => existingNormNames.has(k)) ||
        existingCategoryNormNames.has(`${categoryId}::${nameNorm}`) ||
        existingCategoryNormNames.has(`${categoryId}::${labelNorm}`);

      if (duplicate) {
        productsSkipped++;
        continue;
      }

      const validated = validateEntity("products", raw);
      const inserted = await client.query(
        "INSERT INTO entities(collection,id,data,position) VALUES('products',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id",
        [item.id, validated, validated.order],
      );
      if (inserted.rowCount) {
        productsAdded++;
        existingIds.add(item.id);
        if (candidateSlug) existingSlugs.add(candidateSlug);
        existingNormNames.add(nameNorm);
        existingCategoryNormNames.add(`${categoryId}::${nameNorm}`);
      } else {
        productsSkipped++;
      }
    }
  }

  // 5. Sync canonical catalog URLs for all newly added categories and products.
  await syncCatalogUrls(client);

  return { categoriesAdded, subcategoriesAdded, productsAdded, productsSkipped };
}
