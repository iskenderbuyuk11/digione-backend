import { EventEmitter } from "node:events";
import { pool } from "./db.js";
export const events = new EventEmitter();
events.setMaxListeners(1000);
export function changed(scope) {
  events.emit("content", { version: Date.now(), ...(scope ? { scope } : {}) });
}
export async function contentVersion() {
  const row = (
    await pool.query(
      "SELECT greatest(coalesce((SELECT max(updated_at) FROM entities WHERE collection<>'live-support'),to_timestamp(0)),coalesce((SELECT max(updated_at) FROM orders),to_timestamp(0))) AS version",
    )
  ).rows[0];
  return new Date(row.version).getTime();
}
