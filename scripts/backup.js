import "../env.js";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { backupsRoot } from "../src/config.js";
const url = new URL(process.env.DATABASE_URL);
await fs.mkdir(backupsRoot, { recursive: true, mode: 0o700 });
const file = path.join(
  backupsRoot,
  `digione-${new Date().toISOString().replace(/[:.]/g, "-")}.dump`,
);
execFileSync(
  path.join(
    process.env.PG_BIN ||
      (process.platform === "win32"
        ? "C:/Program Files/PostgreSQL/18/bin"
        : ""),
    process.platform === "win32" ? "pg_dump.exe" : "pg_dump",
  ),
  [
    "--format=custom",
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
    "--file",
    file,
  ],
  {
    env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) },
    stdio: "pipe",
    windowsHide: true,
  },
);
console.log(
  `Ehtiyat nüsxə: ${file}. Şifrələmə açarını ayrıca təhlükəsiz yerdə qoruyun.`,
);
await fs.chmod(file, 0o600);
