import crypto from "node:crypto";
process.env.DIGIONE_ENV = "sandbox";
const command = process.argv[2];
const { config, checkConfig } = await import("../src/config.js");
checkConfig();
if (command === "start") {
  await import("../src/index.js");
} else {
  const { pool, transaction } = await import("../src/db.js");
  const { migrate } = await import("./migrate.js");
  const { seed } = await import("./seed.js");
  const { verifyDatabaseEnvironment } =
    await import("../src/sandbox-gateway.js");
  const { validateEntity } = await import("../src/modules.js");
  const { importCodes } = await import("../src/commerce.js");
  try {
    if (command === "reset") {
      if (process.argv[3] !== "--confirm=RESET_SANDBOX_ONLY")
        throw new Error(
          "Stop sandbox service first; use --confirm=RESET_SANDBOX_ONLY.",
        );
      await verifyDatabaseEnvironment();
      await transaction(async (client) => {
        const active = (
          await client.query(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()",
          )
        ).rows[0].n;
        if (active > 0)
          throw new Error("Stop all sandbox connections before resetting.");
        await client.query("DROP SCHEMA public CASCADE");
        await client.query("CREATE SCHEMA public");
      });
    } else if (command !== "init") throw new Error("Use init, reset or start.");
    await migrate();
    await verifyDatabaseEnvironment();
    await seed();
    await transaction(async (client) => {
      await client.query(
        "INSERT INTO entities(collection,id,data) VALUES('categories','sandbox-category',$1) ON CONFLICT DO NOTHING",
        [{ name: "SANDBOX test məhsulları", active: true }],
      );
      for (const [id, name, delivery, extra] of [
        ["sandbox-giftcard", "SANDBOX · Rəqəmsal kod", "automatic", {}],
        ["sandbox-manual", "SANDBOX · Manual xidmət", "manual", {}],
        [
          "sandbox-subscription",
          "SANDBOX · 1 aylıq abunəlik",
          "automatic",
          {
            isSubscription: "yes",
            subscriptionDuration: 1,
            subscriptionUnit: "month",
            subscriptionExpiryAction: "expired",
            subscriptionRenewalPrice: 5,
          },
        ],
      ]) {
        const data = validateEntity("products", {
          name,
          categoryId: "sandbox-category",
          price: 5,
          oldPrice: 5,
          costPrice: 1,
          stock: 20,
          active: true,
          delivery,
          playerIdRequirement: "none",
          ...extra,
        });
        await client.query(
          "INSERT INTO entities(collection,id,data) VALUES('products',$1,$2) ON CONFLICT DO NOTHING",
          [id, data],
        );
        if (delivery === "automatic") {
          const count = (
            await client.query(
              "SELECT count(*)::int AS n FROM inventory_codes WHERE product_id=$1",
              [id],
            )
          ).rows[0].n;
          if (!count)
            await importCodes(
              client,
              id,
              Array.from(
                { length: 20 },
                () => "SANDBOX-" + crypto.randomUUID(),
              ),
              null,
            );
        }
      }
      const { syncCatalogUrls } = await import("../src/catalog-urls.js");
      await syncCatalogUrls(client, { initial: true });
    });
    console.log(
      "Isolated sandbox schema and synthetic products ready. Gateway initially disabled; use Sandbox admin.",
    );
  } finally {
    await pool.end();
  }
}
