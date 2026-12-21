import nodemailer from "nodemailer";
import { config } from "./config.js";
import { pool } from "./db.js";
export const mailReady = () =>
  config.sandbox || (!!process.env.SMTP_HOST && !!process.env.SMTP_FROM);
export async function sendMail(
  to,
  subject,
  body,
  { html, privateBody = false } = {},
) {
  if (config.sandbox) {
    // Never route to the original recipient. With no dedicated relay, the outbox is the test mailbox.
    const env=process.env, dest=env.SANDBOX_EMAIL_TEST_TO || "sandbox@example.invalid";
    const id=(await pool.query("INSERT INTO email_outbox(recipient,subject,body,status,last_error) VALUES($1,$2,$3,'queued','sandbox') RETURNING id",
      [dest,"[SANDBOX] "+subject,body])).rows[0].id;
    const external=!!(env.SANDBOX_EMAIL_TEST_TO && env.SANDBOX_SMTP_HOST && env.SANDBOX_SMTP_FROM);
    try {
      if(external) {
        const port=Number(env.SANDBOX_SMTP_PORT||587);
        const transport=nodemailer.createTransport({host:env.SANDBOX_SMTP_HOST,port,secure:port===465,requireTLS:port!==465,
          auth:env.SANDBOX_SMTP_USER?{user:env.SANDBOX_SMTP_USER,pass:env.SANDBOX_SMTP_PASS}:undefined,connectionTimeout:10000});
        await transport.sendMail({from:env.SANDBOX_SMTP_FROM,to:dest,subject:"[SANDBOX] "+subject,text:body,...(html?{html:"<p>[SANDBOX]</p>"+html}:{})});
      }
      await pool.query("UPDATE email_outbox SET status='sent',sent_at=now(),attempts=1,last_error=$2 WHERE id=$1",[id,external?null:"sandbox_simulated"]);
      return {sent:true,id};
    } catch {
      await pool.query("UPDATE email_outbox SET status='failed',attempts=1,last_error='sandbox_relay_failed' WHERE id=$1",[id]);
      return {sent:false,id,reason:"Sandbox relay failed"};
    }
  }
  const status = mailReady() ? "queued" : "blocked";
  const row = (
    await pool.query(
      "INSERT INTO email_outbox(recipient,subject,body,status) VALUES($1,$2,$3,$4) RETURNING id",
      [
        to,
        subject,
        typeof privateBody === "string"
          ? privateBody
          : privateBody ? "Təhlükəsiz şifrə bərpa məktubu; link saxlanılmır." : body,
        status,
      ],
    )
  ).rows[0];
  if (!mailReady())
    return { sent: false, reason: "SMTP qoşulmayıb", id: row.id };
  const port = Number(process.env.SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE
      ? process.env.SMTP_SECURE === "true"
      : port === 465,
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined,
    requireTLS: port !== 465,
    connectionTimeout: 10000,
  });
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
