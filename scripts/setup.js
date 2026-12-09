import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { root } from "../src/config.js";
const runtime = path.join(root, ".runtime");
await fs.mkdir(runtime, { recursive: true });
const envPath = path.join(root, ".env");
let existing = "";
try {
  existing = await fs.readFile(envPath, "utf8");
} catch {}
if (existing) {
  console.log(
    ".env artıq mövcuddur. Mövcud açarlar və baza dəyişdirilmir. npm run migrate və npm run seed istifadə edin.",
  );
  process.exit(0);
}
const bin = process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
const data = path.join(runtime, "postgres");
if (
  await fs
    .access(data)
    .then(() => true)
    .catch(() => false)
)
  throw new Error(
    "Qismən quraşdırılmış lokal klaster var. Məlumatları silmədən .env konfiqurasiyasını bərpa edin.",
  );
const owner = crypto.randomBytes(32).toString("hex"),
  appPassword = crypto.randomBytes(32).toString("hex");
const temporary = path.join(runtime, "init-password");
await fs.writeFile(temporary, owner, { mode: 0o600 });
try {
  execFileSync(
    path.join(bin, "initdb.exe"),
    [
      "-D",
      data,
      "-U",
      "digione_owner",
      "--encoding=UTF8",
      "--locale=C",
      "--auth=scram-sha-256",
      `--pwfile=${temporary}`,
    ],
    { stdio: "pipe", windowsHide: true },
  );
} finally {
  await fs.unlink(temporary);
}
execFileSync(
  path.join(bin, "pg_ctl.exe"),
  [
    "-D",
    data,
    "-l",
    path.join(runtime, "postgres.log"),
    "-o",
    "-p 55432 -h 127.0.0.1",
    "-w",
    "start",
  ],
  { stdio: "ignore", windowsHide: true, timeout: 30000 },
);
const admin = new pg.Client({
  connectionString: `postgresql://digione_owner:${owner}@127.0.0.1:55432/postgres`,
});
await admin.connect();
try {
  await admin.query(
    `CREATE ROLE digione_app LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
  );
  await admin.query("CREATE DATABASE digione OWNER digione_app");
  await admin.query("CREATE DATABASE digione_test OWNER digione_app");
} finally {
  await admin.end();
}
const token = crypto.randomBytes(32).toString("hex");
const env = `NODE_ENV=development\nHOST=127.0.0.1\nPORT=4173\nAPP_ORIGIN=http://127.0.0.1:4173\nDATABASE_URL=postgresql://digione_app:${appPassword}@127.0.0.1:55432/digione\nTEST_DATABASE_URL=postgresql://digione_app:${appPassword}@127.0.0.1:55432/digione_test\nSESSION_SECRET=${crypto.randomBytes(32).toString("hex")}\nINVENTORY_KEY=${crypto.randomBytes(32).toString("hex")}\nSETUP_TOKEN=${token}\nPG_BIN=${bin}\nLOCAL_PG_DATA=${data.replaceAll("\\", "/")}\nPAYMENT_WEBHOOK_SECRET=\nSMTP_HOST=\nSMTP_PORT=587\nSMTP_USER=\nSMTP_PASS=\nSMTP_FROM=\n`;
await fs.writeFile(envPath, env, { mode: 0o600 });
await fs.writeFile(
  path.join(runtime, "admin-setup-key.txt"),
  `Birdəfəlik administrator quraşdırma açarı:\n${token}\n\nhttp://127.0.0.1:4173/admin/login ünvanında İlkin quraşdırma formasına daxil edin. Öz e-poçtunuzu və şifrənizi seçin.\n`,
  { mode: 0o600 },
);
console.log(
  "Ayrıca PostgreSQL klasteri və iki Digione bazası yaradıldı. Mövcud PostgreSQL xidməti dəyişdirilmədi. Administrator şifrəsi yaradılmadı.",
);
