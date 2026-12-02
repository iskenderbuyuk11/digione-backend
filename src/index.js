import { checkConfig, config } from "./config.js";
import { pool } from "./db.js";
import { createApp } from "./app.js";
import { runJobs } from "./jobs.js";
checkConfig();
await pool.query("SELECT 1");
const server = createApp().listen(config.port, config.host, () =>
  console.log(`Digione.az: ${config.origin} · Admin: ${config.origin}/admin`),
);
const timer = setInterval(
  () =>
    runJobs().catch((error) =>
      console.error("Worker error:", error.code || "internal"),
    ),
  30000,
);
timer.unref();
async function stop() {
  clearInterval(timer);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
