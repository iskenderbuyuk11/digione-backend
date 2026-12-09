import { pool, transaction } from "./db.js";
import { sendMail, mailReady } from "./mail.js";
import { config } from "./config.js";
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function legalMail(job) {
  const names = {
    "material-update": "Müqavilə yenilənməsi",
    effective: "Yeni sənəd qüvvəyə minib",
    "order-acceptance": "Sifariş müqavilələriniz təsdiqləndi",
    "rights-request": "Məlumat hüquqları üzrə müraciətiniz alındı",
    "rights-response": "Məlumat müraciətinizə cavab",
  };
  let title = names[job.kind] || "Hüquqi bildiriş";
  if (job.kind === "material-update" && job.slug === "privacy")
    title = "Məxfilik siyasəti yenilənir";
  if (job.kind === "material-update" && job.streamer_id)
    title = "Yayımçı müqaviləsi yenilənir";
  const p = job.payload || {};
  const detail = job.version_id
    ? `${job.title} · versiya ${job.version}\nQüvvəyə minmə: ${new Date(job.effective_at).toLocaleString("az-AZ", { timeZone: "Asia/Baku" })}\n${job.change_summary}`
    : p.response || p.requestId
      ? `Müraciət: ${p.requestId}\n${p.response || "Müraciət qeydə alındı. Şəxsiyyət yoxlaması və tətbiq olunan hüquqi müddətlər nəzərə alınmaqla araşdırılacaq."}`
      : `Əməliyyat: ${p.operationId}\n${(p.versions || []).map((v) => `${v.title} · v${v.version} · SHA-256 ${v.hash}`).join("\n")}`;
  const link = new URL(
    job.slug
      ? "/legal/" + job.slug + "?version=" + job.version_id
      : "/profile?tab=legal",
    config.origin,
  ).href;
  const text = `${title}\n\n${detail}\n\n${link}\nBu xidmət və hüquqi bildirişdir; reklam məktubu deyil.`;
  const html = `<!doctype html><html lang="az"><body style="margin:0;background:#f5f5f1;color:#1a1c16;font-family:Arial,sans-serif"><table role="presentation" width="100%"><tr><td style="padding:40px 16px" align="center"><table role="presentation" style="max-width:580px;width:100%;background:#fff;border:1px solid #e4e6dc;border-radius:20px"><tr><td style="padding:36px"><p style="font-size:13px;font-weight:bold;letter-spacing:3px;color:#837000">DIGIONE / HÜQUQİ BİLDİRİŞ</p><h1 style="font-size:27px;line-height:1.3">${esc(title)}</h1><p style="font-size:15px;line-height:1.9;white-space:pre-line">${esc(detail)}</p><a href="${esc(link)}" style="display:inline-block;background:#ffd600;color:#181b09;padding:15px 22px;border-radius:10px;font-weight:bold;text-decoration:none">Sənədlər və məlumatlar</a><p style="font-size:12px;line-height:1.7;color:#76796e;margin-top:32px">Bu xidmət və hüquqi bildirişdir; reklam məktubu deyil. Müqavilənin qəbulu ayrıca təsdiqləmə tələb etdikdə profilinizdə göstərilir. Məktubun çatdırılması qəbul hesab edilmir.</p></td></tr></table></td></tr></table></body></html>`;
  return { subject: "Digione — " + title, text, html };
}
export async function runLegalNotifications() {
  if (!mailReady()) return;
  for (let n = 0; n < 10; n++) {
    const job = await transaction(async (c) => {
      const row = (
        await c.query(
          `SELECT j.*,coalesce(c.email,s.email) AS recipient,v.title,v.version,v.change_summary,v.effective_at,d.slug FROM legal_notification_jobs j LEFT JOIN customers c ON c.id=j.customer_id LEFT JOIN streamers s ON s.id=j.streamer_id LEFT JOIN legal_document_versions v ON v.id=j.version_id LEFT JOIN legal_documents d ON d.id=v.document_id WHERE j.not_before<=now() AND j.attempts<3 AND (j.status='queued' OR j.status='failed' OR (j.status='processing' AND j.sent_at<now()-interval '10 minutes')) ORDER BY j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
        )
      ).rows[0];
      if (row)
        await c.query(
          "UPDATE legal_notification_jobs SET status='processing',attempts=attempts+1,sent_at=now() WHERE id=$1",
          [row.id],
        );
      return row;
    });
    if (!job) return;
    if (!job.recipient) {
      await pool.query(
        "UPDATE legal_notification_jobs SET status='blocked' WHERE id=$1",
        [job.id],
      );
      continue;
    }
    const message = legalMail(job),
      result = await sendMail(job.recipient, message.subject, message.text, {
        html: message.html,
      });
    await pool.query(
      "UPDATE legal_notification_jobs SET status=$2,sent_at=CASE WHEN $2='sent' THEN now() ELSE NULL END,not_before=now()+interval '15 minutes' WHERE id=$1",
      [job.id, result.sent ? "sent" : "failed"],
    );
  }
}
