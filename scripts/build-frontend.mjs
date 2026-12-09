import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { transform } from "esbuild";
import sharp from "sharp";
import { root, frontendRoot } from "../src/config.js";
const output = path.join(root, ".runtime/release/frontend");
if (
  path.resolve(frontendRoot) === path.resolve(output) ||
  !path.relative(output, frontendRoot).startsWith("..")
)
  throw new Error("Build mənbəyi çıxış qovluğunun daxilində ola bilməz.");
const previousOutput = await fs.realpath(output).catch(() => null);
if (previousOutput) {
  const allowed = path.resolve(root, ".runtime/release") + path.sep;
  if (
    !previousOutput.startsWith(allowed) ||
    previousOutput !== path.resolve(output)
  )
    throw new Error("Build çıxış yolu etibarlı deyil.");
  await fs.rm(previousOutput, { recursive: true, force: true });
}
await fs.mkdir(output, { recursive: true });
const walk = async (dir) =>
  (
    await Promise.all(
      (await fs.readdir(dir, { withFileTypes: true }))
        .filter((e) => e.name !== ".git")
        .map(async (e) =>
          e.isDirectory()
            ? walk(path.join(dir, e.name))
            : [path.join(dir, e.name)],
        ),
    )
  ).flat();
let originalBytes = 0,
  minifiedBytes = 0,
  gzipBytes = 0,
  brotliBytes = 0,
  avifBytes = 0,
  webpBytes = 0,
  avifFiles = 0;
for (const entry of [
  "assets",
  "pages",
  "admin",
  "support",
  "streamer",
  "index.html",
  "maintenance-gateway.php",
  ".htaccess",
  ".cpanel.yml",
]) {
  const source = path.join(frontendRoot, entry),
    stat = await fs.stat(source);
  const files = stat.isDirectory() ? await walk(source) : [source];
  for (const file of files) {
    const target = path.join(output, path.relative(frontendRoot, file));
    await fs.mkdir(path.dirname(target), { recursive: true });
    let bytes = await fs.readFile(file);
    if (
      /\.(?:js|css)$/.test(file) &&
      !file.includes(path.sep + "vendor" + path.sep)
    ) {
      originalBytes += bytes.length;
      bytes = Buffer.from(
        (
          await transform(bytes.toString(), {
            loader: file.endsWith(".css") ? "css" : "js",
            minify: true,
            target: "es2022",
            legalComments: "eof",
          })
        ).code,
      );
      minifiedBytes += bytes.length;
      const gz = zlib.gzipSync(bytes, { level: 9 }),
        br = zlib.brotliCompressSync(bytes, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 },
        });
      gzipBytes += gz.length;
      brotliBytes += br.length;
      await fs.writeFile(target + ".gz", gz);
      await fs.writeFile(target + ".br", br);
    }
    await fs.writeFile(target, bytes);
    if (file.endsWith(".webp")) {
      const avif = await sharp(bytes)
        .avif({ quality: 55, effort: 4 })
        .toBuffer();
      await fs.writeFile(target.replace(/\.webp$/, ".avif"), avif);
      avifBytes += avif.length;
      webpBytes += bytes.length;
      avifFiles++;
    }
  }
}
for (const file of (await walk(output)).filter((f) => f.endsWith(".html"))) {
  let html = await fs.readFile(file, "utf8");
  html = html.replace(
    /((?:src|href)=")(\/?assets\/(?:js|css)\/[^"?]+)(?:\?[^\"]*)?(\")/g,
    (all, start, url, end) => start + url + end,
  );
  for (const match of [
    ...html.matchAll(/(?:src|href)="(\/?assets\/(?:js|css)\/[^"?]+)"/g),
  ]) {
    const asset = await fs.readFile(
      path.join(output, match[1].replace(/^\//, "")),
    );
    html = html.replaceAll(
      '"' + match[1] + '"',
      '"' +
        match[1] +
        "?v=" +
        crypto.createHash("sha256").update(asset).digest("hex").slice(0, 12) +
        '"',
    );
  }
  html = html.replace(
    "</head>",
    '<meta name="digione-avif" content="1"></head>',
  );
  await fs.writeFile(file, html);
}
const result = {
  output,
  originalBytes,
  minifiedBytes,
  gzipBytes,
  brotliBytes,
  webpBytes,
  avifBytes,
  avifFiles,
};
await fs.writeFile(
  path.join(root, ".runtime/release/build-stats.json"),
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));
