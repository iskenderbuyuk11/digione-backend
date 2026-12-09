import "../env.js";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { root } from "../src/config.js";
if (process.env.LOCAL_PG_DATA) {
  const ctl = path.join(
    process.env.PG_BIN || "C:/Program Files/PostgreSQL/18/bin",
    "pg_ctl.exe",
  );
  try {
    execFileSync(ctl, ["-D", process.env.LOCAL_PG_DATA, "status"], {
      stdio: "pipe",
      windowsHide: true,
    });
  } catch {
    execFileSync(
      ctl,
      [
        "-D",
        process.env.LOCAL_PG_DATA,
        "-l",
        path.join(root, ".runtime/postgres.log"),
        "-o",
        "-p 55432 -h 127.0.0.1",
        "-w",
        "start",
      ],
      { stdio: "ignore", windowsHide: true, timeout: 30000 },
    );
  }
}
await import("../src/index.js");
