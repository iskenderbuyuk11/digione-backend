// Dedicated local-only visual QA fixture. Never points to the application database.
import "../env.js";
import pg from "pg";
import crypto from "node:crypto";
const source = new URL(process.env.DATABASE_URL);
if (!["localhost", "127.0.0.1"].includes(source.hostname))
  throw Error("QA requires local PostgreSQL");
const target = new URL(process.env.TEST_DATABASE_URL);
if (
  !["localhost", "127.0.0.1"].includes(target.hostname) ||
  !target.pathname.endsWith("_test")
)
  throw Error("Isolated local test database required");
const admin = new pg.Client({ connectionString: target.href });
await admin.connect();
await admin.query("CREATE SCHEMA IF NOT EXISTS digione_part1_ui");
await admin.end();
target.searchParams.set("options", "-c search_path=digione_part1_ui");
process.env.DATABASE_URL = target.href;
process.env.NODE_ENV = "test";
process.env.PORT = "4175";
for (const key of [
  "APP_ORIGIN",
  "API_ORIGIN",
  "SUPPORT_ORIGIN",
  "STREAMER_ORIGIN",
])
  process.env[key] = "http://127.0.0.1:4175";
for (const key of [
  "PAYMENT_WEBHOOK_SECRET",
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_PASS",
  "PUBG_LOOKUP_PROVIDER",
  "PUBG_LOOKUP_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
])
  process.env[key] = "";
const { pool } = await import("../src/db.js");
const { migrate } = await import("./migrate.js");
const { seed } = await import("./seed.js");
await migrate();
await seed();
await pool.query(
  `UPDATE entities SET data=data||'{"emailEnabled":false,"manualPayments":true,"paymentInstructions":"Yalnız lokal QA sınağı. Real ödəniş etməyin.","demoCheckoutActive":false}'::jsonb WHERE collection='settings' AND id='main'`,
);
await pool.query(
  `UPDATE entities SET data=data||'{"enabled":false}'::jsonb WHERE collection IN ('mood','live-support')`,
);
await pool.query(
  `INSERT INTO entities(collection,id,data) VALUES('products','qa-variant-product',$1) ON CONFLICT(collection,id) DO UPDATE SET data=$1`,
  [
    {
      name: "QA · Steam Wallet",
      slug: "qa-steam-wallet",
      description:
        "Bu məhsul yalnız izolə edilmiş lokal vizual sınaq mühitindədir.",
      categoryId: "steam",
      active: true,
      delivery: "manual",
      price: 10,
      oldPrice: 12,
      costPrice: 8,
      stock: 10,
      isSample: true,
      image: "/assets/images/products/steam-800.webp",
      region: "US",
      currency: "USD",
      showOnHome: true,
      variants: [
        {
          sku: "USD10",
          name: "10 USD",
          price: 10,
          oldPrice: 12,
          costPrice: 8,
          stock: 10,
          region: "US",
          currency: "USD",
        },
        {
          sku: "USD20",
          name: "20 USD",
          price: 20,
          oldPrice: 22,
          costPrice: 18,
          stock: 10,
          region: "US",
          currency: "USD",
        },
        {
          sku: "EUR10",
          name: "10 EUR",
          price: 11,
          oldPrice: 12,
          costPrice: 9,
          stock: 0,
          region: "EU",
          currency: "EUR",
        },
      ],
    },
  ],
);
const { passwordHash } = await import("../src/security.js");
await pool.query(
  "INSERT INTO customers(name,email,password_hash) VALUES('QA Sınaq','qa@digione.test',$1) ON CONFLICT(email) DO UPDATE SET password_hash=$1,active=true",
  [await passwordHash("Digione-QA-only-2026!")],
);
await pool.query(
  "INSERT INTO administrators(name,email,password_hash,role_id) VALUES('QA Admin','qa-admin@digione.test',$1,'super_admin') ON CONFLICT(email) DO UPDATE SET password_hash=$1,active=true",
  [await passwordHash("Digione-QA-only-2026!")],
);
await pool.query(
  "INSERT INTO administrators(name,email,password_hash,role_id,support_only) VALUES('QA Operator','qa-operator@digione.test',$1,'support_operator',true) ON CONFLICT(email) DO UPDATE SET password_hash=$1,active=true",
  [await passwordHash("Digione-QA-only-2026!")],
);
await pool.query(
  "INSERT INTO streamers(customer_id,first_name,last_name,email,phone,platform,username,password_hash,email_verified_at) SELECT id,'QA','Streamer','qa-streamer@digione.test','+994500000000','youtube','qa_streamer',$1,now() FROM customers WHERE email='qa@digione.test' ON CONFLICT(email) DO UPDATE SET password_hash=$1,email_verified_at=now(),active=true",
  [await passwordHash("Digione-QA-only-2026!")],
);
await pool.query(
  `UPDATE entities SET data=data||'{"enabled":true,"aiEnabled":false,"operatorsEnabled":true}'::jsonb WHERE collection='live-support'`,
);
await pool.query(
  `UPDATE entities SET data=data||'{"enabled":true,"volume":0,"superTrack":"/assets/audio/notification-chime.mp3","superTitle":"QA · Səssiz musiqi sınağı"}'::jsonb WHERE collection='mood'`,
);
const { createApp } = await import("../src/app.js");
const { attachSupportRealtime } = await import("../src/support-realtime.js");
const server = createApp().listen(4175, "127.0.0.1", () =>
  console.log(
    "Isolated visual QA: http://127.0.0.1:4175/product/qa-steam-wallet",
  ),
);
await attachSupportRealtime(server);
