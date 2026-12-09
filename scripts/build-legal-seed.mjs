import { drafts, requirements } from "../legal/catalog.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
const quote = (s) => "'" + String(s).replaceAll("'", "''") + "'";
let sql =
  "-- Generated from legal/catalog.mjs. All documents remain unpublished drafts.\n";
for (const d of drafts) {
  sql += `INSERT INTO legal_documents(slug,title,summary,category,is_contract) VALUES(${[d.slug, d.title, d.summary, d.category].map(quote).join(",")},${d.is_contract});\n`;
  sql += `INSERT INTO legal_document_versions(document_id,version,title,summary,body_html,content_hash,sources) SELECT id,'1.0',${quote(d.title)},${quote(d.summary)},${quote(d.body_html)},${quote(createHash("sha256").update(d.body_html).digest("hex"))},${quote(JSON.stringify(d.sources))}::jsonb FROM legal_documents WHERE slug=${quote(d.slug)};\n`;
}
for (const [context, rs] of Object.entries(requirements))
  for (const [slug, kind, group] of rs)
    sql += `INSERT INTO legal_acceptance_requirements(context,document_slug,kind,group_key,per_operation) VALUES(${[context, slug, kind, group].map(quote).join(",")},${["checkout", "topup"].includes(context)});\n`;
await fs.writeFile(
  new URL("../migrations/017_legal_drafts.sql", import.meta.url),
  sql,
);
console.log(`${drafts.length} unpublished drafts generated.`);
