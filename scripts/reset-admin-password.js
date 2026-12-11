import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool, transaction, audit } from "../src/db.js";
import { checkConfig, config } from "../src/config.js";
import { passwordHash, passwordValid } from "../src/security.js";

async function account(db, email, lock = false) {
  const result = await db.query(
    `SELECT id,name,email,active FROM administrators WHERE ${email ? "lower(email)=lower($1)" : "role_id='super_admin'"}${lock ? " FOR UPDATE" : ""}`,
    email ? [email] : [],
  );
  if (result.rows.length !== 1)
    throw new Error(
      "Hesabı dəqiq seçmək üçün əmrin sonuna admin e-poçtunu yazın.",
    );
  if (!result.rows[0].active)
    throw new Error("Hesab deaktivdir. Şifrə bərpası hesabı aktivləşdirmir.");
  return result.rows[0];
}

export async function resetAdminPassword(email, password, db = pool) {
  if (!passwordValid(password))
    throw new Error("Yeni şifrə 14–128 simvol olmalıdır.");
  const encrypted = await passwordHash(password);
  return transaction(async (client) => {
    const admin = await account(client, email, true);
    await client.query(
      "UPDATE administrators SET password_hash=$2,updated_at=now() WHERE id=$1",
      [admin.id, encrypted],
    );
    await client.query("DELETE FROM sessions WHERE admin_id=$1", [admin.id]);
    await client.query("DELETE FROM auth_challenges WHERE admin_id=$1", [
      admin.id,
    ]);
    await audit(
      client,
      admin,
      "password_reset_cli",
      "authentication",
      admin.id,
    );
    return admin.email;
  }, db);
}

async function hiddenQuestion(label) {
  process.stdout.write(label);
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const prompt = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
    historySize: 0,
  });
  const controller = new AbortController();
  prompt.once("SIGINT", () => controller.abort());
  try {
    return await prompt.question("", { signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted)
      throw new Error("Bərpa ləğv edildi. Heç bir dəyişiklik edilmədi.");
    throw error;
  } finally {
    prompt.close();
    process.stdout.write("\n");
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    if (!process.stdin.isTTY)
      throw new Error(
        "Bu əmri interaktiv SSH terminalında işlədin. Şifrəni əmr arqumentində və ya pipe ilə göndərməyin.",
      );
    checkConfig();
    if (process.argv.length > 3)
      throw new Error(
        "İstifadə: node scripts/reset-admin-password.js [admin-email]",
      );
    const admin = await account(pool, process.argv[2]);
    console.log("Admin hesabı: " + admin.email);
    const password = await hiddenQuestion(
      "Yeni şifrə (14–128 simvol, ekranda görünmür): ",
    );
    if (!passwordValid(password))
      throw new Error("Yeni şifrə 14–128 simvol olmalıdır.");
    const confirmation = await hiddenQuestion("Yeni şifrəni təkrar yazın: ");
    if (password !== confirmation)
      throw new Error("Şifrələr uyğun deyil. Heç bir dəyişiklik edilmədi.");
    await resetAdminPassword(admin.email, password);
    console.log(
      "Şifrə yeniləndi. Köhnə sessiyalar bağlandı. İki mərhələli təsdiq ayarları saxlanıldı.",
    );
    console.log(`Giriş: ${new URL("/admin/login", config.origin).href}`);
  } catch (error) {
    console.error(
      error.code
        ? "Bərpa tamamlanmadı. Baza bağlantısını və server jurnalını yoxlayın."
        : error.message,
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
