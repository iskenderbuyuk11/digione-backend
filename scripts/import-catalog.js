import { pool, transaction } from "../src/db.js";
import { importCatalogExpansion } from "../src/catalog-expansion.js";

const result = await transaction(async (client) => {
  await client.query("SELECT pg_advisory_xact_lock(891074)");
  return importCatalogExpansion(client);
});
await pool.end();
console.log("Kataloq idxalı tamamlandı:", result);
