import { fail } from './db.js';
import { digest, legalAudit, legalLock, legalSettings } from './legal-core.js';
import { config } from './config.js';

const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export async function publishLegalVersion(c, id, actor, { reason = 'admin-publication' } = {}) {
  await legalLock(c);
  const v = (await c.query('SELECT v.*,d.slug FROM legal_document_versions v JOIN legal_documents d ON d.id=v.document_id WHERE v.id=$1 FOR UPDATE OF v', [id])).rows[0];
  if (!v) fail(404, 'Sənəd versiyası tapılmadı.');
  if (v.status === 'published') fail(409, 'Bu versiya artıq yayımlanıb.');
  const settings = await legalSettings(c);
  const hadPublishedVersion = (await c.query("SELECT 1 FROM legal_document_versions WHERE document_id=$1 AND status='published' LIMIT 1", [v.document_id])).rowCount > 0;
  const company = settings.data || {};
  let body = v.body_html.replace(/<p><strong>İlkin hüquqi layihə[\s\S]*?<\/p><p>[\s\S]*?<\/p>/, '');
  // Publish only information supplied by the operator; never invent company details or a lawyer's review.
  if (!body.includes('id="company"')) {
    const details = [
      [company.status === 'Fərdi sahibkar' ? 'Fərdi sahibkar' : 'Operator', company.legalName],
      ['Ata adı', company.patronymic], ['Hüquqi status', company.status],
      ['VÖEN', company.taxId], ['Ünvan', company.address], ['E-poçt', company.email],
      ['Telefon', company.phone], ['Faks', company.fax], ['Qeydiyyat məlumatı', company.registrationInfo],
      ['Lisenziya və icazə', company.licenseInfo], ['Məlumat hüquqları üzrə əlaqə', company.rightsEmail],
      ['İnternet ünvanı', company.legalName && config.origin],
    ]
      .filter(([,value]) => typeof value === 'string' && value.trim());
    if (details.length) body += `<h2 id="company">Satıcı və əlaqə məlumatları</h2><p>${details.map(([label,value]) => `${label}: ${escape(value)}`).join('<br>')}</p>`;
  }
  const noticeDays = hadPublishedVersion && Number.isInteger(company.noticeDays) ? Math.max(0,company.noticeDays) : 0;
  const earliest = Date.now() + noticeDays * 86400000;
  const effective = v.effective_at || new Date(earliest);
  if (noticeDays && new Date(effective).getTime() < earliest - 60000) fail(422,'Qüvvəyə minmə tarixi təyin edilmiş bildiriş müddətini ödəməlidir.');
  await c.query(`UPDATE legal_document_versions SET body_html=$2,content_hash=$3,status='published',published_at=now(),published_by=$4,effective_at=$5,company_snapshot=$6,change_summary=CASE WHEN trim(change_summary)='' THEN 'İlkin yayım' ELSE change_summary END,updated_at=now() WHERE id=$1`, [v.id,body,digest(body),actor?.id || null,effective,JSON.stringify(company)]);
  await legalAudit(c, actor, 'published', v.id, {slug:v.slug,version:v.version,hash:digest(body),effectiveAt:effective,reason,approvalWorkflow:'direct-publication'});
  const streamer = v.slug.startsWith('streamer') || ['widget-license','brand-guidelines','advertising-disclosures'].includes(v.slug);
  for (const kind of hadPublishedVersion ? ['material-update','effective'] : []) {
    await c.query(`INSERT INTO legal_notification_jobs(event_key,${streamer ? 'streamer_id' : 'customer_id'},version_id,kind,not_before) SELECT $1||id::text,id,$2,$3,$4 FROM ${streamer ? 'streamers' : 'customers'} ${streamer ? '' : 'WHERE active'} ON CONFLICT DO NOTHING`, [`${v.id}:${kind}:`,v.id,kind,kind === 'effective' ? effective : new Date()]);
  }
  return { id:v.id,slug:v.slug };
}
