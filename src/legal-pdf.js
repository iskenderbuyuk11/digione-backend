import PDFDocument from "pdfkit";
import path from "node:path";
import { frontendRoot } from "./config.js";
import sanitizeHtml from "sanitize-html";
const plain = (html) =>
  sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ");
export function legalPdf(res, version, { records = null } = {}) {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 58, bottom: 58, left: 54, right: 54 },
    bufferPages: true,
    info: { Title: version.title, Author: "Digione" },
  });
  // Static OFL Noto Sans faces include Azerbaijani uppercase schwa (Ə), missing in Manrope.
  doc.registerFont(
    "Legal",
    path.join(frontendRoot, "assets/fonts/noto-sans-legal-regular.ttf"),
  );
  doc.registerFont(
    "LegalBold",
    path.join(frontendRoot, "assets/fonts/noto-sans-legal-semibold.ttf"),
  );
  doc.font("Legal");
  res.type("application/pdf");
  res.set(
    "Content-Disposition",
    `attachment; filename="digione-${version.slug || "legal"}-${version.version || "export"}.pdf"`,
  );
  doc.pipe(res);
  doc
    .fillColor("#a17c00")
    .fontSize(11)
    .text("DIGIONE / HÜQUQİ MƏLUMATLAR", { characterSpacing: 1.2 });
  doc.moveDown();
  doc.font("LegalBold").fillColor("#171717").fontSize(24).text(version.title);
  doc.moveDown(0.5);
  doc
    .font("Legal")
    .fontSize(10)
    .fillColor("#555555")
    .text(
      `Versiya: ${version.version || "İxrac"} | ${records ? "Qəbul tarixçəsinin ixracı" : version.status === "published" ? "Yayımlanmış nüsxə" : "QARALAMA - qüvvədə deyil"}`,
    );
  if (version.effective_at)
    doc.text(
      "Qüvvəyə minmə: " +
        new Date(version.effective_at).toLocaleString("az-AZ", {
          timeZone: "Asia/Baku",
        }),
    );
  if (version.content_hash)
    doc.fontSize(8).text("SHA-256: " + version.content_hash, { width: 480 });
  doc.moveDown(1.5);
  const blocks = records
    ? records.map((r) => [
        "p",
        `${r.accepted_at.toISOString()} | ${r.actor_type}:${r.actor_id} | ${r.title} v${r.version} | ${r.context} | ${r.kind} | ${r.operation_id || "—"} | ${r.content_hash}`,
      ])
    : [
        ...String(version.body_html).matchAll(
          /<(h[1-6]|p|li|blockquote|tr)[^>]*>([\s\S]*?)<\/\1>/gi,
        ),
      ].map((m) => [
        m[1],
        plain(m[2].replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, " | ")),
      ]);
  for (const [tag, value] of blocks) {
    if (!value.trim()) continue;
    const heading = tag.startsWith("h");
    if (heading && doc.y > doc.page.height - 155) doc.addPage();
    doc
      .font(heading ? "LegalBold" : "Legal")
      .fontSize(heading ? 14 : 10.5)
      .fillColor(heading ? "#151515" : "#333333")
      .text(value, { lineGap: 5, paragraphGap: 10 });
    doc.moveDown(heading ? 0.5 : 0.35);
  }
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .fontSize(8)
      .fillColor("#777777")
      .text(`Digione | ${i + 1} / ${range.count}`, 54, doc.page.height - 35, {
        lineBreak: false,
      });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
}
