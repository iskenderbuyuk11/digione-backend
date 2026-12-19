import { createPrivateKey, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
import path from "node:path";
import { parseEnv } from "node:util";
import { newAdminHostname, validAdminHostname } from "../src/admin-hostname.js";

const envPath = "/srv/digione/backend/.env";
const nginxPath = "/etc/nginx/conf.d/digione-admin-private.conf";
const stateDir = "/root/.digione-admin-host";
const pendingPath = path.join(stateDir, "pending");
const previousPath = path.join(stateDir, "previous.json");
const journalPath = path.join(stateDir, "transaction.json");
const certDir = "/etc/letsencrypt/live/digione-admin-wildcard";
const serverIp = "79.98.30.36";
const template = new URL("../deploy/nginx-admin.conf.template", import.meta.url);

const error = (message) => Object.assign(new Error(message), { safe: true });
async function read(file) {
  try { return await fs.readFile(file, "utf8"); }
  catch (err) { if (err.code === "ENOENT") return null; throw err; }
}

async function write(file, content, mode = 0o600, owner) {
  const stage = await fs.mkdtemp(path.join(path.dirname(file), ".digione-host-"));
  const temporary = path.join(stage, "value");
  try {
    await fs.writeFile(temporary, content, { mode, flag: "wx" });
    if (owner) await fs.chown(temporary, owner.uid, owner.gid);
    await fs.rename(temporary, file);
  } finally {
    await fs.unlink(temporary).catch((err) => { if (err.code !== "ENOENT") throw err; });
    await fs.rmdir(stage);
  }
}

function validate(value) {
  if (value && !validAdminHostname(value)) throw error("ADMIN_HOSTNAME etibarlı deyil.");
  return value;
}
async function current() {
  const env = parseEnv(await fs.readFile(envPath, "utf8"));
  return {
    host: validate(env.ADMIN_HOSTNAME || ""),
    config: await read(nginxPath),
  };
}
async function setHost(host) {
  const contents = await fs.readFile(envPath, "utf8");
  const info = await fs.stat(envPath);
  const lines = contents.split(/\r?\n/).filter((line) => !/^\s*(?:export\s+)?ADMIN_HOSTNAME\s*=/.test(line));
  const next = lines.join("\n").trimEnd() + "\n" + (host ? "ADMIN_HOSTNAME=" + host + "\n" : "");
  await write(envPath, next, info.mode & 0o660, info);
}
async function configure(next) {
  await setHost(next.host);
  if (next.config === null) await fs.rm(nginxPath, { force: true });
  else await write(nginxPath, next.config, 0o640);
}
function run(bin, args) {
  try { execFileSync(bin, args, { stdio: "ignore", timeout: 90_000 }); }
  catch { throw error(bin + " yoxlaması və ya əməliyyatı uğursuz oldu."); }
}
const testNginx = () => run("nginx", ["-t"]);
const reloadNginx = () => run("systemctl", ["reload", "nginx"]);
const restartApi = () => run("systemctl", ["restart", "digione-api"]);

function status(host, url, sni = host) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port: 443, servername: sni,
      method: "GET", path: url, headers: { Host: host }, timeout: 3000,
    }, (res) => {
      res.resume();
      resolve({ code: res.statusCode, location: res.headers.location, robots: res.headers["x-robots-tag"] });
    });
    req.once("timeout", () => req.destroy(new Error("timeout")));
    req.once("error", reject);
    req.end();
  });
}

async function ready(host) {
  for (let i = 0; i < 12; i++) {
    try {
      const login = await status(host, "/login");
      const api = await status(host, "/api/admin/meta");
      const spoofed = await status(host, "/login", "digione.az");
      if (login.code === 200 && login.robots?.includes("noindex") &&
          api.code === 401 && spoofed.code === 404) return;
    } catch { /* Retry while the API starts. */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw error("Admin hostunun TLS, giriş və API yoxlaması uğursuz oldu.");
}

async function prerequisites(host) {
  let certificate;
  try {
    certificate = new X509Certificate(await fs.readFile(path.join(certDir, "fullchain.pem")));
    const key = createPrivateKey(await fs.readFile(path.join(certDir, "privkey.pem")));
    const names = (certificate.subjectAltName || "").split(",").map((name) => name.trim());
    if (!names.includes("DNS:*.digione.az") || names.includes("DNS:" + host) ||
        !certificate.checkPrivateKey(key) || Date.parse(certificate.validTo) < Date.now() + 86400000)
      throw new Error();
  } catch { throw error("Etibarlı *.digione.az sertifikatı və ona uyğun açar tələb olunur."); }
  const ip = await resolve4(host).catch(() => []);
  if (!ip.length || ip.some((address) => address !== serverIp))
    throw error("Wildcard DNS qeydi bu serverə yönəlməyib.");
  const env = parseEnv(await fs.readFile(envPath, "utf8"));
  const root = process.env.DIGIONE_ADMIN_PREFLIGHT_BUILD || env.ADMIN_FRONTEND_DIR || "/srv/digione/backend/.runtime/release/admin";
  for (const file of ["pages/login.html", "pages/index.html", "assets/runtime.js", "shared/js/branding.js"]) {
    if (!path.isAbsolute(root) || !await fs.stat(path.join(root, file)).then((item) => item.isFile()).catch(() => false))
      throw error("Ayrıca admin build-i göstərilən qovluğa yerləşdirilməyib.");
  }
}

async function activate(next, before) {
  const snapshot = JSON.stringify(before);
  await write(journalPath, snapshot);
  try {
    await configure(next);
    testNginx();
    restartApi();
    reloadNginx();
    if (next.host) await ready(next.host);
    await write(previousPath, snapshot);
    await fs.rm(journalPath);
  } catch (err) {
    try {
      await configure(before);
      testNginx();
      restartApi();
      reloadNginx();
      if (before.host) await ready(before.host);
      await fs.rm(journalPath);
    } catch { throw error("Avtomatik bərpa tamamlanmadı. rollback əmrini işlədin."); }
    throw err;
  }
}

async function main() {
  await fs.mkdir(stateDir, { mode: 0o700, recursive: true });
  await fs.chmod(stateDir, 0o700);
  let [command, option] = process.argv.slice(2);
  const before = await current();
  let pending = validate((await read(pendingPath))?.trim() || "");
  if (command === "show") {
    console.log((option === "--pending" ? pending : before.host) || "Subdomain təyin edilməyib.");
    return;
  }
  if (command === "generate" || command === "rotate") {
    if (!pending || option === "--new") {
      const previous = JSON.parse(await read(previousPath) || "{}");
      pending = newAdminHostname([before.host, previous.host, pending]);
      await write(pendingPath, pending + "\n");
    }
    if (command === "generate") {
      console.log("Namizəd saxlanıldı. Göstərmək üçün show --pending işlədin.");
      return;
    }
    command = "apply";
  }
  const journal = await read(journalPath);
  if (journal && command !== "rollback") throw error("Yarımçıq dəyişiklik aşkarlandı. Əvvəlcə rollback işlədin.");
  switch (command) {
    case "preflight": {
      const host = pending || before.host;
      if (!host) throw error("Əvvəlcə generate əmrini işlədin.");
      await prerequisites(host);
      testNginx();
      break;
    }
    case "apply": {
      const host = pending || before.host;
      if (!host) throw error("Əvvəlcə generate əmrini işlədin.");
      await prerequisites(host);
      const config = (await fs.readFile(template, "utf8")).replaceAll("@ADMIN_HOSTNAME@", host);
      if (before.host !== host || before.config !== config) await activate({ host, config }, before);
      else { testNginx(); await ready(host); }
      await fs.rm(pendingPath, { force: true });
      break;
    }
    case "check":
      if (!before.host) throw error("Aktiv admin hostu yoxdur.");
      await prerequisites(before.host);
      testNginx();
      await ready(before.host);
      break;
    case "disable":
      if (before.host) {
        const fallback = before.config?.split("# Private host begins here.")[0] || null;
        await activate({ host: "", config: fallback }, before);
      }
      break;
    case "rollback": {
      const serialized = journal || await read(previousPath);
      if (!serialized) throw error("Bərpa üçün əvvəlki konfiqurasiya yoxdur.");
      const previous = JSON.parse(serialized);
      validate(previous.host);
      if (journal) {
        await configure(previous);
        testNginx();
        restartApi();
        reloadNginx();
        if (previous.host) await ready(previous.host);
        await fs.rm(journalPath);
      } else await activate(previous, before);
      break;
    }
    default:
      throw error("İstifadə: admin-host.sh show [--pending] | generate [--new] | preflight | apply | rotate | check | disable | rollback");
  }
  console.log("Əməliyyat tamamlandı.");
}

main().catch((err) => {
  console.error(err.safe ? err.message : "Admin hostu əməliyyatı tamamlanmadı.");
  process.exitCode = 1;
});
