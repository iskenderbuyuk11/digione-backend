import pg from "pg";
import { config } from "./config.js";
export const pool = new pg.Pool({
  connectionString: config.database,
  max: 15,
  connectionTimeoutMillis: 5000,
  statement_timeout: 15000,
  idleTimeoutMillis: 30000,
});
// An idle connection can be lost during a database/network restart. Let the pool
// replace it rather than turn an unhandled EventEmitter error into a process exit.
pool.on("error", (error) => console.error("Database idle connection error:", error.code || "internal"));
export async function transaction(fn, db = pool) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
export async function audit(client, actor, action, resource, id, details = {}) {
  // Explicit allow-listed details only. Passwords, tokens and digital codes never enter this table.
  await client.query(
    "INSERT INTO audit_logs(actor_id,actor_name,action,resource,record_id,details) VALUES($1,$2,$3,$4,$5,$6)",
    [
      actor?.id || null,
      actor?.name || "Sistem",
      action,
      resource,
      String(id || ""),
      details,
    ],
  );
}
export async function notification(
  client,
  { adminId = null, customerId = null, title, message, kind = "info" },
) {
  const settings = (
    await client.query(
      "SELECT data FROM entities WHERE collection='settings' AND id='main' AND deleted_at IS NULL",
    )
  ).rows[0]?.data;
  if (settings?.notificationsEnabled === false) return { rowCount: 0 };
  return client.query(
    "INSERT INTO notifications(admin_id,customer_id,title,message,kind) VALUES($1,$2,$3,$4,$5)",
    [adminId, customerId, title, message, kind],
  );
}
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const fail = (status, message) => {
  throw new HttpError(status, message);
};
