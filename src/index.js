import { checkConfig, config } from "./config.js";
import { pool } from "./db.js";
import { createApp } from "./app.js";
import { runJobs } from "./jobs.js";
import { runMailQueue } from "./mail-worker.js";
import { runTelegramJobs } from "./telegram.js";
import { attachSupportRealtime } from "./support-realtime.js";
import { startAiWorker } from "./support-ai.js";
import { closeServer } from "./shutdown.js";
checkConfig();
await pool.query("SELECT 1");
const server = createApp().listen(config.port, config.host, () =>
  console.log(`Digione.az: ${config.origin}`),
);
const realtime = await attachSupportRealtime(server);
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 100;
const stopSupportAi = startAiWorker();
const timer = setInterval(
  () =>
    runJobs().catch((error) =>
      console.error("Worker error:", error.code || "internal"),
    ),
  30000,
);
timer.unref();
const mailTimer=setInterval(()=>runMailQueue().catch(e=>console.error("Mail worker:",e.code||"internal")),5000);
mailTimer.unref();
const telegramTimer=setInterval(()=>runTelegramJobs().catch(error=>console.error("Telegram worker:",error.code||"internal")),15000);
telegramTimer.unref();
runTelegramJobs().catch(error=>console.error("Telegram worker:",error.code||"internal"));
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  // Set the deadline before awaiting Socket.IO/HTTP: both can wait on SSE.
  const deadline = setTimeout(() => process.exit(1), 10000);
  deadline.unref();
  clearInterval(timer);
  clearInterval(mailTimer);
  clearInterval(telegramTimer);
  stopSupportAi();
  try {
    await closeServer(server, () => realtime.close());
    await pool.end();
    process.exit(0);
  } catch (error) {
    console.error("Shutdown error:", error.code || "internal");
    process.exit(1);
  }
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
