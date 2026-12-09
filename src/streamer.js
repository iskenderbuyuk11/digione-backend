import {recordLegal,pendingLegal} from './legal-core.js';
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import QRCode from "qrcode";
import { pool, transaction, fail } from "./db.js";
import { config } from "./config.js";
import {
  random,
  hash,
  passwordHash,
  verifyPassword,
  csrfToken,
} from "./security.js";
import { mailReady } from "./mail.js";
import { events } from "./events.js";
import {
  widgetTypes,
  widgetConfigFor,
  contentSchema,
  parse,
  cookieOptions,
  streamerSession,
  streamerOnly,
  newSession,
  activity,
  streamerUrl,
  streamerMail,
  issueToken,
  streamerCatalog,
  publicWidget,
  clearCatalogCache,
} from "./streamer-core.js";

export const streamer = Router();
const authLimit = rateLimit({
  windowMs: 900000,
  limit: 15,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Çox sayda cəhd. 15 dəqiqə sonra yenidən yoxlayın." },
});
const readLimit = rateLimit({
  windowMs: 60000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Sorğu limiti keçildi. Bir az sonra yenidən yoxlayın." },
});
const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,30}$/);
const email = z
  .email()
  .max(254)
  .transform((v) => v.toLowerCase());
const password = z.string().min(14).max(128);
const profile = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{9,25}$/),
  platform: z.enum(["kick", "tiktok", "youtube"]),
  username,
});
const uuid = z.uuid();
const dummy = passwordHash(random());
const changed = () => events.emit("streamer");
events.on("content", () => {
  clearCatalogCache();
  changed();
});
streamer.use(streamerSession);

streamer.get("/launch", authLimit, async (req, res) => {
  res.set("Referrer-Policy", "no-referrer");
  if (!req.customer)
    return res.redirect(
      new URL("/login?next=/streamer-connect", config.origin).href,
    );
  const existing = (
    await pool.query("SELECT id FROM streamers WHERE customer_id=$1", [
      req.customer.id,
    ])
  ).rowCount;
  const token = random();
  await pool.query(
    "DELETE FROM streamer_handoffs WHERE customer_id=$1 OR expires_at<now()",
    [req.customer.id],
  );
  await pool.query(
    "INSERT INTO streamer_handoffs(token_hash,customer_id) VALUES($1,$2)",
    [hash(token), req.customer.id],
  );
  res.redirect(
    streamerUrl(existing ? "/login" : "/register") + "#handoff=" + token,
  );
});
async function linkedCustomer(req, client = pool) {
  if (req.customer) return req.customer;
  if (!/^[a-f0-9]{64}$/.test(req.body?.handoff || "")) return null;
  return (
    await client.query(
      "SELECT c.id,c.name,c.email,c.phone FROM streamer_handoffs h JOIN customers c ON c.id=h.customer_id WHERE h.token_hash=$1 AND h.expires_at>now() AND c.active",
      [hash(req.body.handoff)],
    )
  ).rows[0];
}
streamer.post("/context", authLimit, async (req, res) => {
  const c = await linkedCustomer(req);
  res.json({
    customer: c ? { name: c.name, email: c.email, phone: c.phone } : null,
  });
});
streamer.get("/session", async (req, res) =>
  res.json({
    streamer: req.streamer ? {...req.streamer,legalOnly:(await pendingLegal({type:"streamer",id:req.streamer.id})).length>0} : null,
    csrf: csrfToken(req, res),
    storeOrigin: config.origin,
  }),
);
streamer.get("/username", readLimit, async (req, res) => {
  const value = parse(username, String(req.query.value || ""));
  res.json({
    available: !(
      await pool.query("SELECT 1 FROM streamers WHERE username=$1", [value])
    ).rowCount,
  });
});
streamer.post("/register", authLimit, async (req, res) => {
  const data = parse(
    profile.extend({
      email,
      password,
      confirmPassword: password,
      terms: z.literal(true),
    }),
    req.body,
  );
  if (data.password !== data.confirmPassword)
    fail(422, "Şifrələr uyğun gəlmir.");
  if (!mailReady())
    fail(503, "E-poçt xidməti hazır deyil. Daha sonra yenidən yoxlayın.");
  const encrypted = await passwordHash(data.password);
  const account = await transaction(async (client) => {
    const customer = await linkedCustomer(req, client);
    if (!customer)
      fail(
        401,
        "Əvvəlcə buykon.com hesabınıza daxil olub “Yayımçı paneli” keçidini açın.",
      );
    await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
      customer.id,
    ]);
    if (
      (
        await client.query("SELECT 1 FROM streamers WHERE customer_id=$1", [
          customer.id,
        ])
      ).rowCount
    )
      fail(409, "Bu müştərinin yayımçı hesabı mövcuddur. Giriş edin.");
    if (
      (
        await client.query("SELECT 1 FROM streamers WHERE username=$1", [
          data.username,
        ])
      ).rowCount
    )
      fail(409, "Bu istifadəçi adı artıq mövcuddur.");
    const row = (
      await client.query(
        "INSERT INTO streamers(customer_id,first_name,last_name,email,phone,platform,username,password_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,email",
        [
          customer.id,
          data.firstName,
          data.lastName,
          data.email,
          data.phone,
          data.platform,
          data.username,
          encrypted,
        ],
      )
    ).rows[0];
    await client.query("DELETE FROM streamer_handoffs WHERE customer_id=$1", [
      customer.id,
    ]);
    await activity(client, row.id, "Yayımçı hesabı yaradıldı.");
    await recordLegal(client,"streamer-registration",{type:"streamer",id:row.id},req.body.legal);
    return row;
  });
  const token = await issueToken(account.id, "verify");
  const [result] = await Promise.all([
    streamerMail(
      account.email,
      "E-poçtunuzu təsdiqləyin",
      "Qeydiyyatınız uğurla tamamlandı. Hesabınızı aktivləşdirmək üçün e-poçtunuzu təsdiqləyin. Link 24 saat etibarlıdır.",
      token.link,
      true,
    ),
    streamerMail(
      account.email,
      "Qeydiyyatınız tamamlandı",
      "Yayımçı hesabınız təhlükəsiz şəkildə müştəri hesabınıza bağlandı. Təsdiq məktubundakı keçidlə e-poçtunuzu təsdiqlədikdən sonra panelə daxil ola bilərsiniz.",
    ),
  ]);
  res.status(201).json({
    ok: true,
    message: result.sent
      ? "Hesab yaradıldı. Təsdiq məktubunu yoxlayın."
      : "Hesab yaradıldı, məktub göndərilmədi. Giriş səhifəsindən təsdiq məktubunu yenidən istəyin.",
  });
});
streamer.post("/login", authLimit, async (req, res) => {
  const data = parse(
    z.object({
      email,
      username,
      password: z.string().max(128),
      remember: z.boolean().default(false),
    }),
    req.body,
  );
  const row = (
    await pool.query(
      "SELECT s.*,c.active AS customer_active FROM streamers s JOIN customers c ON c.id=s.customer_id WHERE s.email=$1 AND s.username=$2",
      [data.email, data.username],
    )
  ).rows[0];
  const valid = await verifyPassword(
    data.password,
    row?.password_hash || (await dummy),
  );
  if (!row?.active || !row?.customer_active || !valid)
    fail(401, "Giriş məlumatları yanlışdır və ya hesab deaktivdir.");
  if (!row.email_verified_at)
    fail(
      403,
      "E-poçtunuzu təsdiqləyin. Aşağıdakı keçiddən məktubu yenidən istəyə bilərsiniz.",
    );
  await transaction(async (client) => {
    await newSession(client, res, row.id, data.remember);
    await activity(client, row.id, "Hesaba giriş edildi.");
  });
  res.json({ ok: true });
});
const generic = {
  ok: true,
  message:
    "Uyğun aktiv hesab varsa, e-poçt göndəriləcək. Spam qovluğunu da yoxlayın.",
};
for (const [route, purpose] of [
  ["resend-verification", "verify"],
  ["forgot-password", "reset"],
]) {
  streamer.post("/" + route, authLimit, async (req, res) => {
    const data = parse(z.object({ email }), req.body);
    if (!mailReady()) fail(503, "E-poçt xidməti hazır deyil.");
    const row = await transaction(async (client) => {
      const r = (
        await client.query(
          "SELECT * FROM streamers WHERE email=$1 AND active FOR UPDATE",
          [data.email],
        )
      ).rows[0];
      if (!r || (purpose === "verify" && r.email_verified_at)) return null;
      const count = (
        await client.query(
          "SELECT count(*) FROM streamer_tokens WHERE streamer_id=$1 AND purpose=$2 AND created_at>now()-interval '15 minutes'",
          [r.id, purpose],
        )
      ).rows[0].count;
      if (Number(count) >= 3) return null;
      // Reservation is kept even when delivery fails to enforce a per-account cooldown.
      const token = random();
      await client.query(
        "INSERT INTO streamer_tokens(token_hash,streamer_id,purpose,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 minute')",
        [hash(token), r.id, purpose, purpose === "verify" ? 1440 : 15],
      );
      return { ...r, token };
    });
    if (row) {
      const link = new URL(
        streamerUrl(purpose === "verify" ? "/verify-email" : "/reset-password"),
      );
      link.hash = "token=" + row.token;
      await streamerMail(
        row.email,
        purpose === "verify"
          ? "E-poçtunuzu təsdiqləyin"
          : "Şifrənizi yeniləyin",
        purpose === "verify"
          ? "Təsdiq linki 24 saat etibarlıdır."
          : "Bərpa linki 15 dəqiqə ərzində bir dəfə istifadə edilə bilər.",
        link.href,
        true,
      );
    }
    res.json(generic);
  });
}
streamer.post("/verify-email", authLimit, async (req, res) => {
  const token = parse(z.string().regex(/^[a-f0-9]{64}$/), req.body.token);
  const row = await transaction(async (client) => {
    const r = (
      await client.query(
        "DELETE FROM streamer_tokens WHERE token_hash=$1 AND purpose='verify' AND expires_at>now() RETURNING streamer_id",
        [hash(token)],
      )
    ).rows[0];
    if (!r) fail(400, "Təsdiq linki etibarsızdır və ya müddəti bitib.");
    const s = (
      await client.query(
        "UPDATE streamers SET email_verified_at=now() WHERE id=$1 AND active AND email_verified_at IS NULL RETURNING id,email",
        [r.streamer_id],
      )
    ).rows[0];
    if (s) {
      await client.query(
        "DELETE FROM streamer_tokens WHERE streamer_id=$1 AND purpose='verify'",
        [s.id],
      );
      await activity(client, s.id, "E-poçt ünvanı təsdiqləndi.");
    }
    return s;
  });
  if (row)
    await streamerMail(
      row.email,
      "Xoş gəlmisiniz!",
      "Digione Streamer ailəsinə qoşuldunuz. İlk widgetinizi yaradın və OBS Studio ilə yayımınıza əlavə edin.",
    );
  res.json({
    ok: true,
    message: "E-poçt təsdiqləndi. İndi giriş edə bilərsiniz.",
  });
});
streamer.post("/reset-password", authLimit, async (req, res) => {
  const data = parse(
    z.object({
      token: z.string().regex(/^[a-f0-9]{64}$/),
      password,
      confirmPassword: password,
    }),
    req.body,
  );
  if (data.password !== data.confirmPassword)
    fail(422, "Şifrələr uyğun gəlmir.");
  const encrypted = await passwordHash(data.password);
  const row = await transaction(async (client) => {
    const r = (
      await client.query(
        "SELECT s.id,s.email FROM streamers s JOIN streamer_tokens t ON t.streamer_id=s.id WHERE t.token_hash=$1 AND t.purpose='reset' AND t.expires_at>now() AND s.active FOR UPDATE OF s",
        [hash(data.token)],
      )
    ).rows[0];
    if (!r) fail(400, "Link etibarsızdır və ya müddəti bitib.");
    const used = await client.query(
      "DELETE FROM streamer_tokens WHERE token_hash=$1 AND purpose='reset' AND expires_at>now()",
      [hash(data.token)],
    );
    if (!used.rowCount) fail(400, "Link artıq istifadə edilib.");
    await client.query(
      "UPDATE streamers SET password_hash=$2,updated_at=now() WHERE id=$1",
      [r.id, encrypted],
    );
    await client.query("DELETE FROM streamer_sessions WHERE streamer_id=$1", [
      r.id,
    ]);
    await client.query(
      "DELETE FROM streamer_tokens WHERE streamer_id=$1 AND purpose='reset'",
      [r.id],
    );
    await activity(client, r.id, "Şifrə yeniləndi. Bütün sessiyalar bağlandı.");
    return r;
  });
  await streamerMail(
    row.email,
    "Şifrəniz dəyişdirildi",
    "Yayımçı hesabınızın şifrəsi yeniləndi. Bu əməliyyatı siz etməmisinizsə, dərhal dəstəyə müraciət edin.",
  );
  res.json({ ok: true });
});

// Token-only, read-only endpoints. No account or management fields are serialized.
streamer.get("/public/:token", readLimit, async (req, res) => {
  const data = await publicWidget(req.params.token);
  if (!data) return res.status(404).json({ active: false });
  res.json(data);
});
const streams = new Map();
streamer.get("/public/:token/events", readLimit, async (req, res) => {
  const token = req.params.token;
  if (!/^[a-f0-9]{64}$/.test(token)) return res.status(404).end();
  const count = streams.get(req.ip) || 0;
  if (count >= 20) return res.status(429).end();
  streams.set(req.ip, count + 1);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
    Connection: "keep-alive",
    "Referrer-Policy": "no-referrer",
  });
  res.flushHeaders();
  let previous = "",
    busy = false,
    closed = false;
  async function push() {
    if (busy || closed) return;
    busy = true;
    try {
      const data = await publicWidget(token);
      const json = JSON.stringify(data || { active: false });
      if (json !== previous) {
        previous = json;
        res.write("data: " + json + "\n\n");
      }
    } catch {
      previous = "";
      res.write('data: {"active":false}\n\n');
    } finally {
      busy = false;
    }
  }
  const tick = setInterval(push, 3000),
    heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20000);
  tick.unref();
  heartbeat.unref();
  events.on("streamer", push);
  req.on("close", () => {
    closed = true;
    clearInterval(tick);
    clearInterval(heartbeat);
    events.off("streamer", push);
    const n = (streams.get(req.ip) || 1) - 1;
    if (n) streams.set(req.ip, n);
    else streams.delete(req.ip);
  });
  await push();
});
streamer.get("/qr", readLimit, async (req, res) => {
  res.type("svg").send(
    await QRCode.toString("https://buykon.com", {
      type: "svg",
      margin: 4,
      errorCorrectionLevel: "M",
      color: { dark: "#111111", light: "#ffffff" },
    }),
  );
});
streamer.post("/logout", async (req, res) => {
  if (req.cookies.dg_streamer)
    await pool.query("DELETE FROM streamer_sessions WHERE token_hash=$1", [
      hash(req.cookies.dg_streamer),
    ]);
  res.clearCookie("dg_streamer", cookieOptions);
  res.json({ ok: true });
});
streamer.use(streamerOnly);
streamer.get("/catalog", async (req, res) =>
  res.json({ products: await streamerCatalog() }),
);
streamer.get("/types", async (req, res) => {
  const rows = (
    await pool.query("SELECT * FROM streamer_widget_types ORDER BY id")
  ).rows;
  res.json({
    types: widgetTypes.map((t) => ({
      ...t,
      ...rows.find((r) => r.id === t.id),
    })),
  });
});
streamer.get("/dashboard", async (req, res) => {
  const id = req.streamer.id;
  const widgets = (
    await pool.query(
      "SELECT w.*,t.enabled AS type_enabled FROM streamer_widgets w JOIN streamer_widget_types t ON t.id=w.type_id WHERE w.streamer_id=$1 ORDER BY w.created_at DESC",
      [id],
    )
  ).rows;
  const activities = (
    await pool.query(
      "SELECT id,message,read_at,created_at FROM streamer_activity WHERE streamer_id=$1 ORDER BY created_at DESC LIMIT 50",
      [id],
    )
  ).rows;
  res.json({
    widgets,
    activities,
    stats: {
      total: widgets.length,
      active: widgets.filter((w) => w.active && w.type_enabled).length,
      unread: activities.filter((a) => !a.read_at).length,
    },
  });
});
streamer.post("/notifications/read", async (req, res) => {
  await pool.query(
    "UPDATE streamer_activity SET read_at=now() WHERE streamer_id=$1 AND read_at IS NULL",
    [req.streamer.id],
  );
  res.json({ ok: true });
});
streamer.patch("/profile", async (req, res) => {
  const d = parse(profile, req.body);
  await pool.query(
    "UPDATE streamers SET first_name=$2,last_name=$3,phone=$4,platform=$5,username=$6,updated_at=now() WHERE id=$1",
    [req.streamer.id, d.firstName, d.lastName, d.phone, d.platform, d.username],
  );
  await activity(pool, req.streamer.id, "Profil məlumatları yeniləndi.");
  res.json({ ok: true });
});
streamer.post("/password", authLimit, async (req, res) => {
  const d = parse(
    z.object({
      currentPassword: z.string().max(128),
      password,
      confirmPassword: password,
    }),
    req.body,
  );
  if (d.password !== d.confirmPassword) fail(422, "Şifrələr uyğun gəlmir.");
  const encrypted = await passwordHash(d.password);
  await transaction(async (client) => {
    const row = (
      await client.query(
        "SELECT password_hash FROM streamers WHERE id=$1 FOR UPDATE",
        [req.streamer.id],
      )
    ).rows[0];
    if (!(await verifyPassword(d.currentPassword, row.password_hash)))
      fail(403, "Mövcud şifrə yanlışdır.");
    await client.query("UPDATE streamers SET password_hash=$2 WHERE id=$1", [
      req.streamer.id,
      encrypted,
    ]);
    await client.query("DELETE FROM streamer_sessions WHERE streamer_id=$1", [
      req.streamer.id,
    ]);
    await client.query(
      "DELETE FROM streamer_tokens WHERE streamer_id=$1 AND purpose='reset'",
      [req.streamer.id],
    );
    await newSession(client, res, req.streamer.id, false);
    await activity(client, req.streamer.id, "Şifrə dəyişdirildi.");
  });
  await streamerMail(
    req.streamer.email,
    "Şifrəniz dəyişdirildi",
    "Yayımçı hesabınızın şifrəsi dəyişdirildi. Digər sessiyalar bağlandı.",
  );
  res.json({ ok: true });
});
async function owner(req, client = pool) {
  const id = parse(uuid, req.params.id);
  const r = (
    await client.query(
      "SELECT * FROM streamer_widgets WHERE id=$1 AND streamer_id=$2 FOR UPDATE",
      [id, req.streamer.id],
    )
  ).rows[0];
  if (!r) fail(404, "Widget tapılmadı.");
  return r;
}
streamer.post("/widgets", async (req, res) => {
  const d = parse(
    z.object({
      type: z.enum(widgetTypes.map((t) => t.id)),
      name: z.string().trim().min(1).max(80),
      config: z.unknown(),
    }),
    req.body,
  );
  d.config = parse(widgetConfigFor(d.type), d.config);
  if (d.type === "qr" && (d.config.width < 300 || d.config.height < 300))
    fail(422, "QR kod üçün ən azı 300 × 300 px seçin.");
  const row = await transaction(async (client) => {
    await recordLegal(client,"widget",{type:"streamer",id:req.streamer.id},req.body.legal);
    await client.query("SELECT id FROM streamers WHERE id=$1 FOR UPDATE", [
      req.streamer.id,
    ]);
    if (
      Number(
        (
          await client.query(
            "SELECT count(*) FROM streamer_widgets WHERE streamer_id=$1",
            [req.streamer.id],
          )
        ).rows[0].count,
      ) >= 100
    )
      fail(422, "Maksimum 100 widget yaradıla bilər.");
    if (
      !(
        await client.query(
          "SELECT 1 FROM streamer_widget_types WHERE id=$1 AND enabled",
          [d.type],
        )
      ).rowCount
    )
      fail(422, "Bu widget növü hazırda deaktivdir.");
    const r = (
      await client.query(
        "INSERT INTO streamer_widgets(streamer_id,type_id,name,config,token) VALUES($1,$2,$3,$4,$5) RETURNING *",
        [req.streamer.id, d.type, d.name, d.config, random()],
      )
    ).rows[0];
    await activity(client, req.streamer.id, "Widget yaradıldı: " + d.name);
    return r;
  });
  res.status(201).json({ widget: row });
});
streamer.patch("/widgets/:id", async (req, res) => {
  const d = parse(
    z.object({ name: z.string().trim().min(1).max(80), config: z.unknown() }),
    req.body,
  );
  await transaction(async (client) => {
    const r = await owner(req, client);
    d.config = parse(widgetConfigFor(r.type_id), d.config);
    if (r.type_id === "qr" && (d.config.width < 300 || d.config.height < 300))
      fail(422, "QR kod üçün ən azı 300 × 300 px seçin.");
    await client.query(
      "UPDATE streamer_widgets SET name=$2,config=$3,updated_at=now() WHERE id=$1",
      [r.id, d.name, d.config],
    );
    await activity(client, req.streamer.id, "Widget yeniləndi: " + d.name);
  });
  changed();
  res.json({ ok: true });
});
streamer.post("/widgets/:id/:action", async (req, res) => {
  const action = parse(
    z.enum(["duplicate", "toggle", "rotate"]),
    req.params.action,
  );
  const row = await transaction(async (client) => {
    await client.query("SELECT id FROM streamers WHERE id=$1 FOR UPDATE", [
      req.streamer.id,
    ]);
    const r = await owner(req, client);
    let result;
    if (action === "duplicate") {
      if (
        Number(
          (
            await client.query(
              "SELECT count(*) FROM streamer_widgets WHERE streamer_id=$1",
              [req.streamer.id],
            )
          ).rows[0].count,
        ) >= 100
      )
        fail(422, "Widget limiti dolub.");
      result = await client.query(
        "INSERT INTO streamer_widgets(streamer_id,type_id,name,config,token) VALUES($1,$2,$3,$4,$5) RETURNING *",
        [
          req.streamer.id,
          r.type_id,
          (r.name + " — surət").slice(0, 80),
          r.config,
          random(),
        ],
      );
    } else if (action === "toggle")
      result = await client.query(
        "UPDATE streamer_widgets SET active=NOT active,updated_at=now() WHERE id=$1 RETURNING *",
        [r.id],
      );
    else
      result = await client.query(
        "UPDATE streamer_widgets SET token=$2,updated_at=now() WHERE id=$1 RETURNING *",
        [r.id, random()],
      );
    await activity(
      client,
      req.streamer.id,
      {
        duplicate: "Widgetin surəti yaradıldı: ",
        toggle: "Widget statusu dəyişdi: ",
        rotate: "Widget bağlantısı yeniləndi: ",
      }[action] + r.name,
    );
    return result.rows[0];
  });
  changed();
  res.json({ widget: row });
});
streamer.delete("/widgets/:id", async (req, res) => {
  await transaction(async (client) => {
    const r = await owner(req, client);
    await client.query("DELETE FROM streamer_widgets WHERE id=$1", [r.id]);
    await activity(client, req.streamer.id, "Widget silindi: " + r.name);
  });
  changed();
  res.json({ ok: true });
});
