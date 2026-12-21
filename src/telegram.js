import { pool, transaction, audit } from "./db.js";
import { config } from "./config.js";
import { sandboxTelegramRequest } from "./sandbox-telegram-bridge.js";
import { extensionPolicy, uuidPattern } from "./commerce-extensions.js";
import { publicData } from "./storefront.js";
import { effective, changeOrder } from "./commerce.js";
import { can } from "./modules.js";
import { changed } from "./events.js";

export function telegramConfig(bot, env = process.env) {
  if(config.sandbox) {
    const token=env.SANDBOX_TELEGRAM_BOT_TOKEN,chatId=env.SANDBOX_TELEGRAM_TEST_CHAT_ID;
    const external=/^\d+:[A-Za-z0-9_-]{20,}$/.test(token||"") && /^-?\d{1,20}$/.test(chatId||"");
    return {token,chatId,users:{},ready:true,simulated:!external};
  }
  const token =
    bot === "catalog"
      ? env.TELEGRAM_CATALOG_BOT_TOKEN
      : env.TELEGRAM_ADMIN_BOT_TOKEN;
  const chatId =
    bot === "catalog"
      ? env.TELEGRAM_CATALOG_CHAT_ID
      : env.TELEGRAM_ADMIN_CHAT_ID;
  const validToken =
    typeof token === "string" && /^\d+:[A-Za-z0-9_-]{20,}$/.test(token);
  const validChat = typeof chatId === "string" && /^-?\d{1,20}$/.test(chatId);
  let users = {};
  if (bot === "orders")
    try {
      const parsed = JSON.parse(env.TELEGRAM_ADMIN_USERS || "{}");
      users = Object.fromEntries(
        Object.entries(parsed).filter(
          ([id, value]) =>
            /^\d{1,20}$/.test(id) &&
            typeof value === "string" &&
            uuidPattern.test(value),
        ),
      );
    } catch {}
  return {
    token: validToken ? token : null,
    chatId: validChat ? chatId : null,
    users,
    ready: validToken && validChat,
  };
}
// Telegram does not accept a caller-side idempotency key for sendMessage/sendPhoto.
// Retry explicit rejections or connection failures before contact; never replay ambiguous deliveries.
export async function telegramRequest(token, method, body, fetcher = fetch) {
  try {
    const response = await fetcher(
      `https://api.telegram.org/bot${token}/${method}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(9000),
      },
    );
    let data;
    try {
      data = await response.json();
    } catch {
      return { ok: false, ambiguous: true, code: "invalid_response" };
    }
    if (response.ok && data.ok === true)
      return { ok: true, result: data.result };
    if (data.ok !== false)
      return { ok: false, ambiguous: true, code: "unknown_response" };
    const error = Number(data.error_code || response.status);
    return {
      ok: false,
      code: `telegram_${error}`,
      retry: error === 429 || error >= 500,
      retryAfter: Math.min(
        3600,
        Math.max(5, Number(data.parameters?.retry_after) || 0),
      ),
      badPhoto: method === "sendPhoto" && error === 400,
    };
  } catch (error) {
    return {
      ok: false,
      code: "connection_error",
      retry: ["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN"].includes(
        error.cause?.code,
      ),
      ambiguous: !["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN"].includes(
        error.cause?.code,
      ),
    };
  }
}
export async function enqueueTelegram(
  client,
  bot,
  eventKey,
  eventType,
  payload,
) {
  await client.query(
    "INSERT INTO telegram_outbox(bot,event_key,event_type,payload) VALUES($1,$2,$3,$4) ON CONFLICT(event_key) DO NOTHING",
    [bot, eventKey, eventType, payload],
  );
}
const price = (value) => `${Number(value || 0).toFixed(2)} AZN`;
function safeLink(path) {
  try {
    const url = new URL(path || "/", config.origin);
    return url.origin === new URL(config.origin).origin
      ? url.href
      : config.origin;
  } catch {
    return config.origin;
  }
}
function photoUrl(value) {
  if (!value) return "";
  if (/^[a-z0-9-]+$/.test(value))
    value = `/assets/images/products/${value}-400.webp`;
  try {
    const url = new URL(value, config.origin);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}
const events = {
  stockOut: "Stok bitdi",
  restock: "Yenidən stokda",
  newProduct: "Yeni məhsul",
  priceChange: "Qiymət / endirim yeniləndi",
  campaign: "Yeni kampaniya",
};
export function productSnapshot(p) {
  return {
    present: true,
    name: String(p.name || "Məhsul").slice(0, 200),
    price: Number(p.price || 0),
    oldPrice: Number(p.oldPrice || p.price || 0),
    inStock: !!p.inStock,
    image: p.image || "",
    url: p.url || "/",
    variants: (p.variants || [])
      .map((v) => [
        v.sku,
        Number(v.price),
        Number(v.oldPrice || v.price),
        !!v.inStock,
      ])
      .sort(([a], [b]) => a.localeCompare(b)),
  };
}
export function catalogTransitions(previous, next) {
  if (!previous || !previous.present) return ["newProduct"];
  return [
    ...(previous.inStock && !next.inStock
      ? ["stockOut"]
      : !previous.inStock && next.inStock
        ? ["restock"]
        : []),
    ...(previous.price !== next.price ||
    previous.oldPrice !== next.oldPrice ||
    JSON.stringify(previous.variants?.map((v) => v.slice(0, 3))) !==
      JSON.stringify(next.variants?.map((v) => v.slice(0, 3)))
      ? ["priceChange"]
      : []),
  ];
}
export async function scanTelegramCatalog(dataProvider = publicData) {
  return transaction(async (client) => {
    if (
      !(
        await client.query(
          "SELECT pg_try_advisory_xact_lock(hashtextextended('telegram-catalog-scan',0)) AS locked",
        )
      ).rows[0].locked
    )
      return;
    const policy = await extensionPolicy("telegram-catalog", client);
    if (!policy.enabled) return;
    const d = await dataProvider(),
      products = d.products.filter((p) => !p.isSample),
      rows = (await client.query("SELECT * FROM telegram_catalog_snapshot"))
        .rows,
      old = new Map(rows.map((r) => [r.entity_key, r]));
    const baseline = !old.has("__initialized"),
      present = new Set();
    for (const product of products) {
      const key = "product:" + product.id,
        next = productSnapshot(product),
        prior = old.get(key);
      present.add(key);
      const revision = Number(prior?.revision || 0) + 1;
      if (!baseline)
        for (const event of catalogTransitions(prior?.data, next))
          if (policy[event])
            await enqueueTelegram(
              client,
              "catalog",
              `${key}:${revision}:${event}`,
              event,
              next,
            );
      await client.query(
        "INSERT INTO telegram_catalog_snapshot(entity_key,data,revision) VALUES($1,$2,$3) ON CONFLICT(entity_key) DO UPDATE SET data=EXCLUDED.data,revision=EXCLUDED.revision WHERE telegram_catalog_snapshot.data IS DISTINCT FROM EXCLUDED.data",
        [key, next, revision],
      );
    }
    for (const row of rows)
      if (
        row.entity_key.startsWith("product:") &&
        !present.has(row.entity_key) &&
        row.data.present
      )
        await client.query(
          "UPDATE telegram_catalog_snapshot SET data=jsonb_set(data,'{present}','false'),revision=revision+1 WHERE entity_key=$1",
          [row.entity_key],
        );
    const campaigns = (
      await client.query(
        "SELECT collection,id,data FROM entities WHERE collection IN ('discounts','coupons','banners') AND deleted_at IS NULL",
      )
    ).rows;
    for (const c of campaigns) {
      const key = `campaign:${c.collection}:${c.id}`,
        prior = old.get(key),
        active = effective(c.data);
      present.add(key);
      if (active && !prior?.data.active && !baseline && policy.campaign)
        await enqueueTelegram(
          client,
          "catalog",
          `${key}:${Number(prior?.revision || 0) + 1}:started`,
          "campaign",
          {
            name: String(
              c.data.name || c.data.title || c.data.code || "Kampaniya",
            ).slice(0, 200),
            description: String(c.data.description || "").slice(0, 300),
            image: c.data.image || "",
            url: c.data.href || c.data.url || "/endirimler",
          },
        );
      if (!prior || prior.data.active !== active)
        await client.query(
          "INSERT INTO telegram_catalog_snapshot(entity_key,data,revision) VALUES($1,$2,$3) ON CONFLICT(entity_key) DO UPDATE SET data=EXCLUDED.data,revision=EXCLUDED.revision",
          [key, { active }, Number(prior?.revision || 0) + 1],
        );
    }
    for (const row of rows)
      if (
        row.entity_key.startsWith("campaign:") &&
        !present.has(row.entity_key) &&
        row.data.active
      )
        await client.query(
          "UPDATE telegram_catalog_snapshot SET data='{" +
            '"active":false' +
            "}'::jsonb,revision=revision+1 WHERE entity_key=$1",
          [row.entity_key],
        );
    await client.query(
      "INSERT INTO telegram_catalog_snapshot(entity_key,data) VALUES('__initialized','{}') ON CONFLICT DO NOTHING",
    );
  });
}
export async function orderSummary(client, idOrNumber) {
  const id = String(idOrNumber || ""),
    isUuid = uuidPattern.test(id),
    number = id.replace(/^DGN-/i, "");
  if (!isUuid && !/^\d{1,18}$/.test(number)) return null;
  const order = (
    await client.query(
      `SELECT o.id,o.number,o.customer_id,c.name,o.status,o.payment_status,o.total_cents FROM orders o JOIN customers c ON c.id=o.customer_id WHERE ${isUuid ? "o.id=$1" : "o.number=$1"}`,
      [isUuid ? id : number],
    )
  ).rows[0];
  if (!order) return null;
  order.items = (
    await client.query(
      "SELECT name,quantity FROM order_items WHERE order_id=$1 ORDER BY id",
      [order.id],
    )
  ).rows;
  return order;
}
export function orderText(order, payload = {}) {
  return [
    `DIGIONE · DGN-${order.number}`,
    `${order.name} · ${order.customer_id}`,
    `Məbləğ: ${price(order.total_cents / 100)}`,
    `Ödəniş: ${payload.paymentStatus || order.payment_status}`,
    `Status: ${payload.status || order.status}`,
    ...order.items.map((i) => `${i.name} × ${i.quantity}`),
  ]
    .join("\n")
    .slice(0, 3900);
}
async function renderEvent(row) {
  const p = row.payload;
  if (row.event_type === "commandReply" ||
      (!config.sandbox && row.bot==="orders" && row.event_key.startsWith("sandbox-test-notice:") && typeof p.sandboxText==="string"))
    return { text: String(p.sandboxText || p.text).slice(0, 3900) };
  if (row.bot === "orders") {
    const o = await orderSummary(pool, p.orderId);
    return o ? { text: orderText(o, p) } : null;
  }
  let message = `DIGIONE · ${events[row.event_type] || "Yenilik"}\n${p.name || ""}`;
  if (row.event_type === "campaign")
    message += p.description ? `\n${p.description}` : "";
  else {
    message += `\nQiymət: ${price(p.price)}`;
    if (p.oldPrice > p.price)
      message += ` · Əvvəl ${price(p.oldPrice)} (${Math.round((1 - p.price / p.oldPrice) * 100)}% endirim)`;
    message += `\n${p.inStock ? "Stokda var" : "Stokda yoxdur"}`;
  }
  message += `\n${safeLink(p.url)}`;
  return { text: message.slice(0, 1000), photo: photoUrl(p.image) };
}
async function claimOutbox(bot) {
  return transaction(
    async (client) =>
      (
        await client.query(
          `WITH picked AS (SELECT id FROM telegram_outbox WHERE bot=$1 AND status='queued' AND next_attempt_at<=now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE telegram_outbox o SET status='sending',attempts=attempts+1,attempted_at=now() FROM picked WHERE o.id=picked.id RETURNING o.*`,
          [bot],
        )
      ).rows[0],
  );
}
export async function drainTelegram(
  bot,
  { fetcher = fetch, env = process.env, limit = 8 } = {},
) {
  const cfg = telegramConfig(bot, env);
  if (!cfg.ready) return 0;
  const policy = await extensionPolicy(
    bot === "catalog" ? "telegram-catalog" : "telegram-orders",
  );
  if (!policy.enabled) return 0;
  let sent = 0;
  for (let i = 0; i < limit; i++) {
    const row = await claimOutbox(bot);
    if (!row) break;
    const current = await extensionPolicy(
      bot === "catalog" ? "telegram-catalog" : "telegram-orders",
    );
    if(!config.sandbox && row.event_key.startsWith("sandbox-test-notice:")){
      const {maintenanceConfig}=await import("./developer-access.js");
      const m=await maintenanceConfig();
      if(!m.enabled||!m.sandboxOverlay){
        await pool.query("UPDATE telegram_outbox SET status='skipped',last_error='sandbox_disabled' WHERE id=$1",[row.id]);
        continue;
      }
    }
    if (
      !current.enabled ||
      !current[row.event_type === "commandReply" ? "commands" : row.event_type]
    ) {
      await pool.query(
        "UPDATE telegram_outbox SET status='skipped',last_error='disabled' WHERE id=$1",
        [row.id],
      );
      continue;
    }
    let content;
    try {
      content = await renderEvent(row);
    } catch {
      await pool.query(
        "UPDATE telegram_outbox SET status=$2,next_attempt_at=now()+interval '1 minute',last_error='render_error' WHERE id=$1",
        [row.id, row.attempts >= 8 ? "failed" : "queued"],
      );
      continue;
    }
    if (!content) {
      await pool.query(
        "UPDATE telegram_outbox SET status='failed',last_error='missing_record' WHERE id=$1",
        [row.id],
      );
      continue;
    }
    if(config.sandbox) {
      content.text="[SANDBOX] "+content.text;
      if(cfg.simulated){
        await pool.query("UPDATE telegram_outbox SET status='sent',sent_at=now(),last_error='sandbox_simulated' WHERE id=$1",[row.id]);
        sent++;
        continue;
      }
    }
    const sendText = () =>
      telegramRequest(
        cfg.token,
        "sendMessage",
        {
          chat_id: cfg.chatId,
          text: content.text,
          link_preview_options: { is_disabled: true },
        },
        fetcher,
      );
    let result = content.photo
      ? await telegramRequest(
          cfg.token,
          "sendPhoto",
          { chat_id: cfg.chatId, photo: content.photo, caption: content.text },
          fetcher,
        )
      : await sendText();
    if (result.badPhoto) result = await sendText();
    if (result.ok) {
      await pool.query(
        "UPDATE telegram_outbox SET status='sent',sent_at=now(),last_error=NULL WHERE id=$1",
        [row.id],
      );
      sent++;
    } else {
      const retry = result.retry && row.attempts < 8;
      const status = result.ambiguous
        ? "uncertain"
        : retry
          ? "queued"
          : "failed";
      await pool.query(
        "UPDATE telegram_outbox SET status=$2,last_error=$3,next_attempt_at=now()+$4*interval '1 second' WHERE id=$1",
        [
          row.id,
          status,
          result.code,
          Math.min(
            3600,
            Math.max(result.retryAfter || 0, 15 * 2 ** row.attempts),
          ),
        ],
      );
    }
  }
  return sent;
}
async function commandActor(client, userId, cfg) {
  const id = cfg.users[String(userId)];
  if (!id) return null;
  return (
    await client.query(
      "SELECT a.id,a.name,a.role_id,r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=$1 AND a.active AND NOT a.support_only",
      [id],
    )
  ).rows[0];
}
export async function processTelegramUpdate(update, cfg) {
  const updateId = update?.update_id;
  if (!Number.isSafeInteger(updateId) || updateId < 0) return;
  return transaction(async (client) => {
    const fresh = await client.query(
      "INSERT INTO telegram_processed_updates(update_id) VALUES($1) ON CONFLICT DO NOTHING",
      [updateId],
    );
    if (!fresh.rowCount) return;
    const message = update.message;
    const age = Date.now() / 1000 - Number(message?.date);
    if (
      message &&
      age >= -60 &&
      age <= 900 &&
      String(message.chat?.id) === cfg.chatId &&
      !message.from?.is_bot &&
      typeof message.text === "string"
    ) {
      const actor = await commandActor(client, message.from?.id, cfg);
      const policy = await extensionPolicy("telegram-orders", client);
      if (!policy.enabled || !policy.commands || !can(actor, "orders")) {
        await audit(
          client,
          null,
          "telegram_command_denied",
          "telegram-orders",
          String(updateId),
        );
      } else {
        let reply = "";
        const [raw, number, status, ...note] = message.text
            .trim()
            .slice(0, 1000)
            .split(/\s+/),
          command = raw.split("@")[0].toLowerCase();
        await client.query("SAVEPOINT telegram_command");
        try {
          if (!config.sandbox && /^TST-DGN-/i.test(number||"") && ["/order","/accept","/status"].includes(command)) {
            if(actor?.role_id!=="super_admin" || (command!=="/order" && !can(actor,"orders","update")))
              reply="Test sifarişinə icazə yoxdur.";
            else {
              try{
                const result=await sandboxTelegramRequest({requestId:"telegram:"+updateId,command,number,status,note:note.join(" "),staffId:actor.id},client);
                reply=result?.text||"Test rejimi aktiv deyil.";
              }catch{reply="[TEST] Sandbox bağlantısı uğursuzdur.";}
            }
          } else if (command === "/orders") {
            const rows = (
              await client.query(
                "SELECT number,status,payment_status,total_cents FROM orders ORDER BY created_at DESC LIMIT 8",
              )
            ).rows;
            reply = rows.length
              ? rows
                  .map(
                    (o) =>
                      `DGN-${o.number} · ${o.status} · ${o.payment_status} · ${price(o.total_cents / 100)}`,
                  )
                  .join("\n")
              : "Sifariş yoxdur.";
            if(!config.sandbox && actor?.role_id==="super_admin"){
              try{
                const test=await sandboxTelegramRequest({requestId:"telegram:"+updateId,command:"/orders",staffId:actor.id},client);
                if(test?.text)reply+="\n\n"+test.text;
              }catch{reply+="\n[TEST] Sandbox bağlantısı uğursuzdur.";}
            }
          } else if (command === "/order") {
            const o = await orderSummary(client, number);
            reply = o ? orderText(o) : "Sifariş tapılmadı.";
          } else if (["/accept", "/status"].includes(command)) {
            const next = command === "/accept" ? "preparing" : status;
            if (
              !can(actor, "orders", "update") ||
              ![
                "preparing",
                "delivering",
                "completed",
                "cancelled",
                "failed",
              ].includes(next)
            ) {
              reply =
                "Status dəyişməyə icazə yoxdur. Ödəniş yalnız payment backend tərəfində təsdiqlənir.";
            } else {
              const o = await orderSummary(client, number);
              if (!o) reply = "Sifariş tapılmadı.";
              else {
                const reason =
                  command === "/accept"
                    ? "Telegram üzərindən qəbul edildi"
                    : note.join(" ").trim();
                if (next === "completed" && !reason)
                  reply = "Tamamlamaq üçün çatdırılma qeydini yazın.";
                else {
                  await changeOrder(
                    client,
                    o.id,
                    next,
                    reason || "Telegram status dəyişməsi",
                    actor,
                  );
                  await audit(
                    client,
                    actor,
                    "telegram_order_status_changed",
                    "orders",
                    o.id,
                    { status: next, updateId },
                  );
                  reply = `DGN-${o.number} · ${next}`;
                }
              }
            }
          } else if (command.startsWith("/"))
            reply =
              "/orders — son sifarişlər\n/order DGN-123 — məlumat\n/accept DGN-123 — qəbul et\n/status DGN-123 preparing|delivering|completed|cancelled|failed [qeyd]";
          await client.query("RELEASE SAVEPOINT telegram_command");
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT telegram_command");
          await client.query("RELEASE SAVEPOINT telegram_command");
          if (!error.status) throw error;
          reply = error.message;
        }
        if (reply) {
          await enqueueTelegram(
            client,
            "orders",
            `telegram-reply:${updateId}`,
            "commandReply",
            { text: reply },
          );
          await audit(
            client,
            actor,
            "telegram_command_processed",
            "telegram-orders",
            String(updateId),
            { command },
          );
        }
      }
    }
    await client.query(
      "UPDATE telegram_bot_state SET last_update_id=greatest(last_update_id,$1) WHERE bot='orders'",
      [updateId],
    );
  });
}
export async function pollTelegramOrders({
  fetcher = fetch,
  env = process.env,
} = {}) {
  const cfg = telegramConfig("orders", env),
    policy = await extensionPolicy("telegram-orders");
  if (
    !cfg.ready ||
    !policy.enabled ||
    !policy.commands ||
    !Object.keys(cfg.users).length
  )
    return;
  const state = (
    await pool.query(
      "SELECT last_update_id FROM telegram_bot_state WHERE bot='orders'",
    )
  ).rows[0];
  const result = await telegramRequest(
    cfg.token,
    "getUpdates",
    {
      offset: Number(state.last_update_id) + 1,
      limit: 25,
      timeout: 0,
      allowed_updates: ["message"],
    },
    fetcher,
  );
  if (!result.ok) return;
  const updates = (Array.isArray(result.result) ? result.result : []).sort(
    (a, b) => a.update_id - b.update_id,
  );
  for (const update of updates) await processTelegramUpdate(update, cfg);
  if (updates.length) changed();
}
let running = false;
export async function runTelegramJobs() {
  if (running || process.env.NODE_ENV === "test") return;
  running = true;
  try {
    await pool.query(
      "UPDATE telegram_outbox SET status='uncertain',last_error='worker_interrupted' WHERE status='sending' AND attempted_at<now()-interval '2 minutes'",
    );
    await scanTelegramCatalog().catch((e) =>
      console.error("Telegram catalog scan:", e.code || "internal"),
    );
    if (!config.sandbox && config.sandboxOverlayKey.length>=64) {
      try{
        const policy=await extensionPolicy("telegram-orders");
        if(policy.enabled && telegramConfig("orders").ready){
          const response=await sandboxTelegramRequest({requestId:"notices:"+Date.now(),command:"/notices"});
          for(const n of response?.notices||[]){
            if(!["newOrder","statusChange"].includes(n.eventType)||!policy[n.eventType])continue;
            await enqueueTelegram(pool,"orders","sandbox-test-notice:"+n.key,n.eventType,{sandboxText:n.text});
          }
        }
      }catch(error){console.error("Sandbox order notification bridge:",error.code||"internal");}
    }
    if (!config.sandbox) await pollTelegramOrders().catch((e) =>
      console.error("Telegram orders polling:", e.code || "internal"),
    );
    for (const bot of ["orders", "catalog"])
      await drainTelegram(bot).catch((e) =>
        console.error("Telegram outbox:", e.code || "internal"),
      );
  } finally {
    running = false;
  }
}
