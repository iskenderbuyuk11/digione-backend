import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool, transaction } from "../src/db.js";
import { root, config } from "../src/config.js";
import { syncCatalogUrls } from "../src/catalog-urls.js";
export async function migrate(db = pool) {
  const actual = (await db.query("SELECT current_database() AS name")).rows[0].name;
  if (config.sandbox !== /_sandbox$/i.test(actual))
    throw new Error("Migration refused: database environment mismatch.");

  await db.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())",
  );
  for (const name of (await fs.readdir(path.join(root, "migrations")))
    .filter((x) => x.endsWith(".sql"))
    .sort()) {
    await transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(891074)");
      if (
        (
          await client.query("SELECT 1 FROM schema_migrations WHERE name=$1", [
            name,
          ])
        ).rowCount
      )
        return;
      await client.query(
        await fs.readFile(path.join(root, "migrations", name), "utf8"),
      );
      if(name==='029_catalog_urls.sql')await syncCatalogUrls(client,{initial:true});
      await client.query("INSERT INTO schema_migrations(name) VALUES($1)", [
        name,
      ]);
    }, db);
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await migrate();
  await pool.end();
  console.log("Miqrasiyalar tamamlandı.");
}
