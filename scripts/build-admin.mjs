import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontendRoot = path.resolve(root, process.env.FRONTEND_DIR || "../frontend");
const output = path.join(root, ".runtime/release/admin");
const shared = [
  "audio/notification-chime.mp3",
  "brands",
  "css/brand-logos.css",
  "css/legal.css",
  "css/page-loader.css",
  "css/rewards.css",
  "fonts/manrope-legal.ttf",
  "fonts/noto-sans-admin.woff2",
  "icons/favicon.svg",
  "icons/lucide.svg",
  "images",
  "js/branding.js",
  "js/legal-client.js",
  "js/page-loader.js",
  "js/rewards.js",
];
await fs.mkdir(path.dirname(output), { recursive: true });
const stage = await fs.mkdtemp(path.join(path.dirname(output), "admin-build-"));
await fs.cp(path.join(frontendRoot, "admin/pages"), path.join(stage, "pages"), { recursive: true });
await fs.cp(path.join(frontendRoot, "admin/assets"), path.join(stage, "assets"), { recursive: true });
for (const entry of shared) {
  const destination = path.join(stage, "shared", entry);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.cp(path.join(frontendRoot, "assets", entry), destination, {
    recursive: true,
    filter: entry === "images"
      ? (file) => !path.extname(file) || /\.(webp|png|jpe?g|avif|gif|svg)$/i.test(file)
      : undefined,
  });
}

const previous = stage + "-previous";
let moved = false;
try {
  await fs.rename(output, previous);
  moved = true;
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
try {
  await fs.rename(stage, output);
} catch (error) {
  if (moved) await fs.rename(previous, output);
  throw error;
}
if (moved) await fs.rm(previous, { recursive: true });
console.log(output);
