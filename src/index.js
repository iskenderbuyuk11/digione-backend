import { verifyDatabaseEnvironment, runGatewayJobs } from "./sandbox-gateway.js";
import { checkConfig, config } from "./config.js";
import { pool } from "./db.js";
import { createApp } from "./app.js";
import { runJobs } from "./jobs.js";
import { runTelegramJobs } from "./telegram.js";
import { attachSupportRealtime } from "./support-realtime.js";
import { startAiWorker } from "./support-ai.js";
import { closeServer } from "./shutdown.js";
checkConfig();
await pool.query("SELECT 1");
await verifyDatabaseEnvironment();
const server = createApp().listen(config.port, config.host, () =>
  console.log(`Digione.az: ${config.origin}`),
);
const realtime = config.sandbox ? {close: async () => {}} : await attachSupportRealtime(server);
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 100;
const stopSupportAi = config.sandbox ? () => {} : startAiWorker();
const gatewayTimer = config.sandbox ? setInterval(() => runGatewayJobs().catch(error => console.error("Sandbox worker:", error.code || "internal")), 1000) : null;
gatewayTimer?.unref();
const timer = setInterval(
  () =>
    runJobs().catch((error) =>
      console.error("Worker error:", error.code || "internal"),
    ),
  30000,
);
timer.unref();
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
  clearInterval(gatewayTimer);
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
