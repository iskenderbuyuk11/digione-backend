import { recordLegal } from "./legal-core.js";
import { pool, transaction, fail, audit, notification } from "./db.js";
import { getConfig } from "./security.js";
import { discountPrice } from "./commerce.js";
import { categoryGame, categoryPlayerIdRequired } from "./pubg.js";
import { validateGameAccount } from "./game-profiles.js";

export const demoTermsVersion = "2026-11-30";
export async function demoAvailable() {
  if (process.env.NODE_ENV === "production")
    fail(503, "Demo alış yalnız sınaq mühitində mümkündür.");
  const settings = await getConfig("settings");
  if (settings.maintenance)
    fail(503, "Texniki xidmət zamanı sifariş qəbul edilmir.");
  if (settings.demoCheckoutActive === false)
    fail(503, "Demo alış hazırda aktiv deyil.");
}
export async function demoQuote(id, client = pool) {
  if (typeof id !== "string" || !id || id.length > 200)
    fail(422, "Məhsul seçin.");
  const product = (
    await client.query(
      "SELECT id,data FROM entities WHERE collection='products' AND id=$1 AND deleted_at IS NULL",
      [id],
    )
  ).rows[0];
  if (!product || product.data.active === false)
    fail(422, "Məhsul artıq mövcud deyil.");
  const category = (
    await client.query(
      "SELECT data FROM entities WHERE collection='categories' AND id=$1 AND deleted_at IS NULL",
      [product.data.categoryId],
    )
  ).rows[0];
  if (!category) fail(422, "Kateqoriya aktiv deyil.");
  const game = await categoryGame(
    client,
    product.data.categoryId,
    category.data,
  );
  return {
    id: product.id,
    name: product.data.name,
    unitCents: await discountPrice({ ...product.data, id: product.id }, client),
    game,
    requiresPlayerId: await categoryPlayerIdRequired(
      client,
      product.data.categoryId,
      category.data,
      product.data,
    ),
    termsVersion: demoTermsVersion,
    demo: true,
  };
}
export function demoReceipt(row) {
  return {
    id: row.id,
    number: "DMO-" + row.number,
    name: row.product_name,
    quantity: row.quantity,
    unitCents: row.unit_cents,
    totalCents: row.total_cents,
    gameAccount: row.game_account,
    status: row.status,
    createdAt: row.created_at,
    demo: true,
  };
}
export async function createDemoOrder(customer, ownerHash, input) {
  await demoAvailable();
  if (input.termsAccepted !== true || input.termsVersion !== demoTermsVersion)
    fail(422, "Alış şərtlərini qəbul edin.");
  if (typeof input.code !== "string" || input.code.trim() !== "demo2026digione")
    fail(422, "Demo kod yanlışdır. Yenidən yoxlayın.");
  if (
    !Number.isInteger(input.quantity) ||
    input.quantity < 1 ||
    input.quantity > 99 ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      input.idempotencyKey || "",
    )
  )
    fail(422, "Miqdar və ya əməliyyat açarı etibarlı deyil.");
  return transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      "demo:" + ownerHash + input.idempotencyKey,
    ]);
    const previous = (
      await client.query(
        "SELECT * FROM demo_orders WHERE owner_hash=$1 AND idempotency_key=$2",
        [ownerHash, input.idempotencyKey],
      )
    ).rows[0];
    if (previous) {
      if (
        previous.product_id !== input.productId ||
        previous.quantity !== input.quantity ||
        previous.unit_cents !== input.expectedUnitCents ||
        (previous.game_account.playerId || "") !==
          String(input.playerId || "").trim() ||
        (previous.game_account.serverId || "") !== String(input.serverId || "").trim()
      )
        fail(409, "Bu əməliyyat açarı başqa seçim üçün istifadə edilib.");
      return { order: demoReceipt(previous), replayed: true };
    }
    const quote = await demoQuote(input.productId, client);
    if (input.expectedUnitCents !== quote.unitCents)
      fail(
        409,
        "Məhsulun qiyməti dəyişib. Pəncərəni yenidən açaraq məbləği yoxlayın.",
      );
    const gameAccount = quote.requiresPlayerId
      ? validateGameAccount(quote.game,
          {
            playerId: input.playerId,
            serverId: input.serverId,
            verificationToken: input.verificationToken,
          },
          customer?.id || null,
        )
      : {};
    const order = (
      await client.query(
        "INSERT INTO demo_orders(customer_id,owner_hash,idempotency_key,product_id,product_name,quantity,unit_cents,total_cents,game_account,terms_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *",
        [
          customer?.id || null,
          ownerHash,
          input.idempotencyKey,
          quote.id,
          quote.name,
          input.quantity,
          quote.unitCents,
          quote.unitCents * input.quantity,
          gameAccount,
          demoTermsVersion,
        ],
      )
    ).rows[0];
    await recordLegal(
      client,
      "checkout",
      {
        type: customer ? "customer" : "visitor",
        id: customer?.id || ownerHash,
      },
      input.legal,
      order.id,
      { idRequired: quote.requiresPlayerId },
    );
    await audit(client, null, "demo_order_created", "demo-orders", order.id, {
      productId: quote.id,
      quantity: input.quantity,
    });
    await notification(client, {
      title: "Demo sifariş qəbul edildi",
      message: `DMO-${order.number} · ${quote.name} · ${input.quantity} ədəd. Demo rejimi; real ödəniş yoxdur.`,
    });
    return { order: demoReceipt(order), replayed: false };
  });
}
