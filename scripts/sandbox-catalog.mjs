import crypto from "node:crypto";
import fs from "node:fs";
const mode = process.argv[2];
if (mode === "import") process.env.DIGIONE_ENV = "sandbox";
else if (mode !== "export") throw Error("Use export or import.");
const { config, checkConfig } = await import("../src/config.js");
const { pool, transaction } = await import("../src/db.js");
const { verifyDatabaseEnvironment } = await import("../src/sandbox-gateway.js");
const { moduleMap } = await import("../src/modules.js");
const collections = ["categories", "products", "discounts", "coupons", "bonus"];
const copySettings = [
  "families",
  "family-bonuses",
  "gifts",
  "upsell",
  "telegram-orders",
];
const allowedCollections = new Set(collections);
function exportData(row) {
  const collection = row.collection;
  const fields =
    moduleMap.get(
      collection === "categories" && row.data.parentId
        ? "subcategories"
        : collection,
    )?.fields || [];
  const keys = new Set(
    fields
      .map((f) => f.key)
      .concat(collection === "categories" ? ["parentId", "pubgSection"] : []),
  );
  const data = Object.fromEntries(
    Object.entries(row.data).filter(([k]) => keys.has(k)),
  );
  if (collection === "products") {
    // Product metadata only. No customer data, inventory codes, or true stock quantity.
    data.stock = 20;
    data.isSample = false;
    data.variants = (data.variants || []).map((v) =>
      Object.fromEntries(
        Object.entries({ ...v, stock: 20 }).filter(([k]) =>
          [
            "sku",
            "name",
            "price",
            "oldPrice",
            "costPrice",
            "stock",
            "image",
            "bonus",
            "active",
          ].includes(k),
        ),
      ),
    );
  }
  if (collection === "coupons" && row.data.customerId) return null;
  return { collection, id: row.id, position: row.position, data };
}
try {
  if (mode === "export") {
    if (config.sandbox)
      throw Error("Export must read LIVE catalogue metadata only.");
    await verifyDatabaseEnvironment();
    // A read-only transaction cannot mutate LIVE.
    const snapshot = await transaction(async (client) => {
      await client.query("SET TRANSACTION READ ONLY");
      const rows = (
        await client.query(
          "SELECT collection,id,position,data FROM entities WHERE collection=ANY($1) AND deleted_at IS NULL ORDER BY collection,id",
          [collections],
        )
      ).rows;
      const settings = (
        await client.query(
          "SELECT section,data FROM extension_settings WHERE section=ANY($1)",
          [copySettings],
        )
      ).rows;
      const rewards = (
        await client.query("SELECT data FROM reward_program_settings WHERE id")
      ).rows[0]?.data;
      const definitions = (
        await client.query(
          "SELECT id,group_key,signal,title,description,icon,target,points,position,active,deleted_at FROM reward_definitions",
        )
      ).rows;
      return {
        format: "digione-test-catalog-v1",
        rows: rows
          .filter((r) => r.data.isSample !== true)
          .map(exportData)
          .filter(Boolean),
        settings,
        rewards,
        definitions,
      };
    });
    process.stdout.write(JSON.stringify(snapshot));
  } else {
    checkConfig();
    await verifyDatabaseEnvironment();
    const raw = fs.readFileSync(0, "utf8");
    if (raw.length > 50000000) throw Error("Catalog export too large.");
    const snapshot = JSON.parse(raw);
    if (
      snapshot.format !== "digione-test-catalog-v1" ||
      !Array.isArray(snapshot.rows) ||
      snapshot.rows.length > 20000 ||
      snapshot.rows.some(
        (r) =>
          !allowedCollections.has(r.collection) ||
          typeof r.id !== "string" ||
          !r.data ||
          typeof r.data !== "object",
      )
    )
      throw Error("Invalid catalog input.");
    const { importCodes } = await import("../src/commerce.js");
    const { syncCatalogUrls } = await import("../src/catalog-urls.js");
    await transaction(async (client) => {
      const existing = (
        await client.query(
          "SELECT collection,id,data FROM entities WHERE collection=ANY($1)",
          [collections],
        )
      ).rows;
      const map = new Map(
        existing.map((r) => [r.collection + ":" + r.id, r.data]),
      );
      for (const incoming of snapshot.rows) {
        const r = exportData(incoming);
        if (!r) continue;
        const old = map.get(r.collection + ":" + r.id);
        if (r.collection === "products" && old && !old.isSample) {
          // Retain test stock already consumed by earlier test orders.
          r.data.stock = old.stock ?? 20;
          for (const v of r.data.variants || [])
            v.stock =
              (old.variants || []).find((x) => x.sku === v.sku)?.stock ?? 20;
        }
        await client.query(
          "INSERT INTO entities(collection,id,data,position) VALUES($1,$2,$3,$4) ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,position=excluded.position,deleted_at=NULL,updated_at=now(),version=entities.version+1",
          [r.collection, r.id, r.data, r.position || 0],
        );
        if (
          r.collection === "products" &&
          r.data.delivery === "automatic" &&
          r.data.active !== false
        ) {
          for (const sku of r.data.variants?.length
            ? r.data.variants
                .filter((v) => v.active !== false)
                .map((v) => v.sku)
            : [""]) {
            const count = (
              await client.query(
                "SELECT count(*)::int AS n FROM inventory_codes WHERE product_id=$1 AND variant_sku=$2",
                [r.id, sku],
              )
            ).rows[0].n;
            if (!count)
              await importCodes(
                client,
                r.id,
                Array.from(
                  { length: 20 },
                  () => "SANDBOX-" + crypto.randomUUID(),
                ),
                null,
                sku,
              );
          }
        }
      }
      for (const row of snapshot.settings || []) {
        if (
          !copySettings.includes(row.section) ||
          !row.data ||
          typeof row.data !== "object"
        )
          continue;
        const data = { ...row.data };
        if (row.section === "telegram-orders") data.commands = false; // LIVE bot is the sole poller.
        await client.query(
          "UPDATE extension_settings SET data=$2,updated_at=now() WHERE section=$1",
          [row.section, data],
        );
      }
      if (snapshot.rewards && typeof snapshot.rewards === "object")
        await client.query(
          "UPDATE reward_program_settings SET data=$1,version=version+1 WHERE id",
          [snapshot.rewards],
        );
      for (const d of snapshot.definitions || [])
        await client.query(
          `INSERT INTO reward_definitions(id,group_key,signal,title,description,icon,target,points,position,active,deleted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(id) DO UPDATE SET group_key=excluded.group_key,signal=excluded.signal,title=excluded.title,description=excluded.description,icon=excluded.icon,target=excluded.target,points=excluded.points,position=excluded.position,active=excluded.active,deleted_at=excluded.deleted_at`,
          [
            d.id,
            d.group_key,
            d.signal,
            d.title,
            d.description,
            d.icon,
            d.target,
            d.points,
            d.position,
            d.active,
            d.deleted_at,
          ],
        );
      await syncCatalogUrls(client, { initial: true });
      await client.query(
        "UPDATE sandbox_gateway_config SET enabled=true,updated_at=now() WHERE singleton",
      );
    });
    console.log(
      "Sandbox catalog metadata synchronized; synthetic inventory only. Test gateway enabled.",
    );
  }
} finally {
  await pool.end();
}
