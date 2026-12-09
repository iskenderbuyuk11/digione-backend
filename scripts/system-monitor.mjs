import fs from "node:fs/promises";
import { pool } from "../src/db.js";
import { root, backupsRoot } from "../src/config.js";
const result = {
  checkedAt: new Date().toISOString(),
  database: false,
  disk: null,
};
try {
  await pool.query("SELECT 1");
  result.database = true;
} catch {
  process.exitCode = 2;
}
try {
  let s;
  try {
    s = await fs.statfs(backupsRoot);
  } catch {
    s = await fs.statfs(root);
  }
  result.disk = {
    freeBytes: s.bavail * s.bsize,
    usedPercent: Math.round((1 - s.bavail / s.blocks) * 100),
  };
  if (result.disk.usedPercent >= 90) process.exitCode = 2;
} catch {
  process.exitCode = 2;
}
console.log(JSON.stringify(result));
await pool.end();
