import { config } from "./config.js";
import { fail, pool } from "./db.js";
import { mailReady, sendMail } from "./mail.js";
import { getConfig, hash, random } from "./security.js";

export async function requestNewsletterConfirmation(email, { savePending = false } = {}) {
  const settings = await getConfig("settings");
  if (!settings.emailEnabled || !mailReady()) {
    if (savePending) {
      await pool.query(
        "INSERT INTO subscriptions(email) VALUES($1) ON CONFLICT(email) DO NOTHING",
        [email],
      );
      return;
    }
    fail(
      503,
      "Abunəlik xidməti aktiv deyil: SMTP qoşulmayıb. E-poçt qeydə alınmadı.",
    );
  }
  const token = random();
  await pool.query(
    "INSERT INTO subscriptions(email,token_hash,expires_at) VALUES($1,$2,now()+interval '24 hours') ON CONFLICT(email) DO UPDATE SET token_hash=$2,expires_at=now()+interval '24 hours'",
    [email, hash(token)],
  );
  const result = await sendMail(
    email,
    "Digione.az abunəliyini təsdiqlə",
    `Abunəliyi təsdiqləmək üçün bu keçidi açın: ${config.apiOrigin}/api/subscribe/confirm?token=${token}`,
    { privateBody: "Abunəliyin təsdiqi" },
  );
  if (!result.sent)
    fail(503, "Təsdiq məktubu göndərilmədi. Bir az sonra yenidən cəhd edin.");
}

// Account creation is already committed. Only a confirmed link activates this subscription.
export function confirmRegistrationNewsletter(email, proof) {
  if (proof?.newsletterConfirmation !== true || proof.marketing === true) return;
  requestNewsletterConfirmation(email.trim().toLowerCase(), { savePending: true }).catch((error) => {
    console.warn("Registration newsletter confirmation failed", error.status || "mail_error");
  });
}
