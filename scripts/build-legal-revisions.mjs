import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { categories, drafts } from '../legal/catalog.mjs';
import { revisions, sourceList } from '../legal/individual-trader.mjs';

const version = '2026.12.11';
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const html = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const summaries = Object.fromEntries(drafts.map(({ slug, summary }) => [slug, summary]));
Object.assign(summaries, {
  'referral-rules': 'Dəvət proqramının statusu, iştirak və mükafat şərtləri.',
  'review-rules': 'Müştəri rəylərinin göndərilməsi, moderasiyası və etiraz qaydası.',
  'trader-information': 'DIGIONE fərdi sahibkarının qeydiyyat və əlaqə məlumatları.',
});

const trader = {
  legalName: 'Isgandar Pashayev',
  status: 'Fərdi sahibkar',
  taxId: '7401720392',
  address: 'Adil Məmmədov küçəsi, Binəqədi, Bakı',
  email: 'info@digione.az',
  phone: '+994 99 8 37 36 37',
  publicDetailsConfirmed: true,
};
const statements = [
  '-- Generated from legal/individual-trader.mjs by scripts/build-legal-revisions.mjs.',
  '-- Preserve published versions and active acceptance requirements.',
  `UPDATE company_legal_settings SET data=data || ${quote(JSON.stringify(trader))}::jsonb, updated_at=now() WHERE id=true;`,
];

for (const [slug, title, category, contract, lawKeys, sections] of revisions) {
  const summary = summaries[slug];
  const body = [
    '<p><strong>İlkin hüquqi layihə. Baxış üçün qaralama</strong></p>',
    '<p>Rekvizitləri və mağazanın faktiki iş qaydasını yoxlayın. Qüvvəyə minmə tarixi yayım zamanı müəyyən edilir.</p>',
    ...sections.map(([heading, text], index) => `<h2 id="section-${index + 1}">${html(heading)}</h2><p>${html(text)}</p>`),
  ].join('');
  const hash = createHash('sha256').update(body).digest('hex');
  const citations = sourceList(lawKeys);
  if (!summary || citations.some(source => !source.url)) throw new Error(`Incomplete legal draft: ${slug}`);
  statements.push(
    `INSERT INTO legal_documents(slug,title,summary,category,is_contract) VALUES(${[slug, title, summary, categories[category]].map(quote).join(',')},${contract}) ON CONFLICT(slug) DO NOTHING;`,
    `INSERT INTO legal_document_versions(document_id,version,title,summary,body_html,content_hash,sources,change_summary)
SELECT id,${[version, title, summary, body, hash].map(quote).join(',')},${quote(JSON.stringify(citations))}::jsonb,'Fərdi sahibkar rekvizitləri və xidmət şərtləri üzrə yenilənmiş qaralama.'
FROM legal_documents WHERE slug=${quote(slug)} ON CONFLICT(document_id,version) DO NOTHING;`,
  );
}

await writeFile(new URL('../migrations/030_individual_trader_legal.sql', import.meta.url), statements.join('\n') + '\n');
