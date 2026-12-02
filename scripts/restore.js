import "../env.js";
import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { execFileSync } from "node:child_process";

// Restore only into an explicitly selected, empty database. Never overwrite the live database.
const target = process.env.RESTORE_DATABASE_URL;
if (!target)
  throw new Error("RESTORE_DATABASE_URL ilə ayrıca boş hədəf bazasını seçin.");
const url = new URL(target),
  live = new URL(process.env.DATABASE_URL);
if (url.host === live.host && url.pathname === live.pathname)
  throw new Error(
    "Aktiv DATABASE_URL bazasının üzərinə bərpa qadağandır. Ayrıca boş baza seçin.",
  );
const file = path.resolve(process.argv[2] || "");
if (!file.endsWith(".dump") || !(await fs.stat(file)).isFile())
  throw new Error("Etibarlı .dump ehtiyat nüsxəsi seçin.");
const client = new pg.Client({ connectionString: target });
await client.connect();
try {
  const count = Number(
    (
      await client.query(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')",
      )
    ).rows[0].count,
  );
  if (count)
    throw new Error(
      "Hədəf baza boş deyil. Mövcud məlumatların üzərinə yazılmadı.",
    );
} finally {
  await client.end();
}
const binary = path.join(
  process.env.PG_BIN ||
    (process.platform === "win32" ? "C:/Program Files/PostgreSQL/18/bin" : ""),
  process.platform === "win32" ? "pg_restore.exe" : "pg_restore",
);
try {
  execFileSync(
    binary,
    [
      "--exit-on-error",
      "--single-transaction",
      "--no-owner",
      "--no-acl",
      "--host",
      url.hostname,
      "--port",
      url.port || "5432",
      "--username",
      decodeURIComponent(url.username),
      "--dbname",
      url.pathname.slice(1),
      file,
    ],
    {
      env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) },
      stdio: "pipe",
      windowsHide: true,
    },
  );
} catch {
  throw new Error(
    "Bərpa tamamlanmadı. Hədəf bazasını yoxlayın; aktiv baza dəyişdirilmədi.",
  );
}
console.log(
  "Ehtiyat nüsxə ayrıca hədəf bazasına bərpa edildi. Tətbiqi yönləndirməzdən əvvəl məlumatları yoxlayın.",
);
