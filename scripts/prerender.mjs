import fs from "node:fs/promises";
import path from "node:path";
import { config, frontendRoot, checkConfig } from "../src/config.js";
import { publicData } from "../src/storefront.js";
import { renderSeo, categorySlug, sitemap, robots } from "../src/seo.js";
import { pool } from "../src/db.js";
if (!config.production && !process.argv.includes("--allow-demo"))
  throw new Error(
    "Production konfiqurasiyası tələb olunur; lokal önizləmə üçün --allow-demo istifadə et.",
  );
const out = path.join(frontendRoot, "prerender");
if (config.production) checkConfig();
const previous = await fs.realpath(out).catch(() => null);
if (previous) {
  const actualRoot = await fs.realpath(frontendRoot);
  if (previous !== path.join(actualRoot, "prerender"))
    throw new Error("Prerender çıxış yolu etibarlı deyil.");
  const owned = await fs
    .access(path.join(previous, "manifest.json"))
    .then(() => true)
    .catch(() => false);
  if (!owned)
    throw new Error("Naməlum prerender qovluğunun üzərinə yazılmadı.");
  await fs.rm(previous, { recursive: true, force: true });
}
const d = await publicData();
let pages = 0;
async function write(relative, template, url, product) {
  const target = path.join(out, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const html = await fs.readFile(path.join(frontendRoot, template), "utf8");
  await fs.writeFile(target, renderSeo(html, url, d, { product }));
  pages++;
}
try {
  await write("index.html", "index.html", "/");
  for (const n of [
    "endirimler",
    "populyar",
    "kateqoriya",
    "xeberler",
    "melumat",
    "legal",
  ])
    await write(n + ".html", "pages/" + n + ".html", "/" + n);
  const seen = new Set();
  for (const p of d.products) {
    const pathname = new URL(p.url, config.origin).pathname;
    if (seen.has(pathname)) continue;
    seen.add(pathname);
    await write(pathname.slice(1) + ".html", "pages/product.html", pathname, p);
  }
  for (const c of d.categories)
    await write(
      "category/" + categorySlug(c) + ".html",
      "pages/kateqoriya.html",
      "/category/" + categorySlug(c),
    );
  await fs.writeFile(path.join(out, "sitemap.xml"), sitemap(d));
  await fs.writeFile(path.join(out, "robots.txt"), robots());
  await fs.writeFile(
    path.join(out, "manifest.json"),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        origin: config.origin,
        contentVersion: d.site.version,
        pages,
        mode: d.site.mode,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ pages, mode: d.site.mode, output: out }));
} finally {
  await pool.end();
}
