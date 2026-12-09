import "../env.js";
import nodemailer from "nodemailer";
const port = Number(process.env.SMTP_PORT || 465);
if (
  !process.env.SMTP_HOST ||
  !process.env.SMTP_USER ||
  !process.env.SMTP_PASS ||
  !process.env.SMTP_FROM
) {
  console.error(
    "SMTP konfiqurasiyası tam deyil: HOST, USER, PASS və FROM tələb olunur.",
  );
  process.exitCode = 1;
} else {
  try {
    await nodemailer
      .createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: process.env.SMTP_SECURE
          ? process.env.SMTP_SECURE === "true"
          : port === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        connectionTimeout: 10000,
        socketTimeout: 15000,
      })
      .verify();
    console.log("SMTP bağlantısı və giriş təsdiqləndi. E-poçt göndərilmədi.");
  } catch (error) {
    console.error(
      "SMTP yoxlaması uğursuzdur: " + (error.code || "connection_failed"),
    );
    process.exitCode = 1;
  }
}
