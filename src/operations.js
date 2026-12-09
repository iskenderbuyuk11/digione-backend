import fs from "node:fs/promises";
import { backupsRoot } from "./config.js";
let requests = 0,
  errors = 0,
  totalMs = 0;
export function observeRequest(req, res, next) {
  const start = performance.now();
  res.once("finish", () => {
    requests++;
    totalMs += performance.now() - start;
    if (res.statusCode >= 500) errors++;
  });
  next();
}
export async function operationStatus(pool) {
  const memory = process.memoryUsage();
  let disk = null;
  try {
    const s = await fs.statfs(backupsRoot);
    disk = {
      availableBytes: s.bavail * s.bsize,
      totalBytes: s.blocks * s.bsize,
      usedPercent: +((1 - s.bavail / s.blocks) * 100).toFixed(1),
    };
  } catch {}
  return {
    uptimeSeconds: Math.floor(process.uptime()),
    requests,
    serverErrors: errors,
    averageResponseMs: requests ? +(totalMs / requests).toFixed(2) : 0,
    memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed },
    database: {
      total: pool.totalCount,
      idle: pool.idleCount,
      waiting: pool.waitingCount,
    },
    disk,
  };
}
