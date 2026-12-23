import nodemailer from "nodemailer";
import { pool } from "./db.js";
export const mailReady = () =>
  !!process.env.SMTP_HOST && !!process.env.SMTP_FROM;
export function smtpTransport() {
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === "true"
    : port === 465;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    requireTLS: !secure,
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}
export async function sendMail(
  to,
  subject,
  body,
  { html, privateBody = false } = {},
) {
  const status = mailReady() ? "queued" : "blocked";
  const row = (
    await pool.query(
      "INSERT INTO email_outbox(recipient,subject,body,status) VALUES($1,$2,$3,$4) RETURNING id",
      [
        to,
        subject,
        typeof privateBody === "string"
          ? privateBody
          : privateBody
            ? "Təhlükəsiz şifrə bərpa məktubu; link saxlanılmır."
            : body,
        status,
      ],
    )
  ).rows[0];
  if (!mailReady())
    return { sent: false, reason: "SMTP qoşulmayıb", id: row.id };
  const transport = smtpTransport();
  try {
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to,
      subject,
      text: body,
      ...(html ? { html } : {}),
    });
    await pool.query(
      "UPDATE email_outbox SET status='sent',sent_at=now(),attempts=attempts+1 WHERE id=$1",
      [row.id],
    );
    return { sent: true, id: row.id };
  } catch {
    await pool.query(
      "UPDATE email_outbox SET status='failed',attempts=attempts+1,last_error='SMTP göndərişi uğursuzdur' WHERE id=$1",
      [row.id],
    );
    return { sent: false, reason: "SMTP göndərişi uğursuzdur", id: row.id };
  }
}
