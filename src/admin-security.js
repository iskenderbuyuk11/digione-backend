import crypto from "node:crypto";
import net from "node:net";
import { Router } from "express";
import { config } from "./config.js";
import { pool } from "./db.js";

const envToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const envChat = (process.env.TELEGRAM_CHAT_ID || "").trim();
const geoKey = (process.env.IP_GEO_API_KEY || "").trim();
const hashIp = (ip) => crypto.createHmac("sha256", config.sessionSecret).update(ip).digest("hex");

export function trustedProxyAddresses() {
  const value = (process.env.TRUST_PROXY || "").trim();
  if (!value) return [];
  const entries = value.split(",").map((item) => item.trim()).filter(Boolean);
  if (entries.some((item) => item.toLowerCase() !== "loopback" && net.isIP(item) === 0))
    throw new Error("TRUST_PROXY-də dəqiq IP ünvanı və ya loopback yazın; true, hop sayı, CIDR və * qəbul edilmir.");
  return [...new Set(entries.flatMap((item) =>
    item.toLowerCase() === "loopback"
      ? ["127.0.0.1", "::1"]
      : [item.startsWith("::ffff:") ? item.slice(7) : item],
  ))];
}

export function trustedProxy(address, _index, list = trustedProxyAddresses()) {
  const normalized = String(address || "").replace(/^::ffff:/, "");
  return list.includes(normalized);
}

export function clientIp(req) {
  const peer = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  const proxies = trustedProxyAddresses();
  const ip = proxies.includes(peer) ? req.ip : peer;
  return net.isIP(String(ip || "")) ? String(ip).replace(/^::ffff:/, "") : "0.0.0.0";
}

function userAgentInfo(value = "") {
  const ua = String(value).slice(0, 512);
  const browserMatch = ua.match(/(Edg|OPR|Chrome|CriOS|Firefox|FxiOS|Version|Safari)\/([\d.]+)/i);
  const browser = browserMatch
    ? `${({ Edg: "Edge", OPR: "Opera", Chrome: "Chrome", CriOS: "Chrome iOS", Firefox: "Firefox", FxiOS: "Firefox iOS", Version: "Safari", Safari: "Safari" })[browserMatch[1]] || browserMatch[1]} ${browserMatch[2]}`
    : /bot|crawler|spider/i.test(ua) ? "Bot" : "Naməlum";
  const operatingSystem = /Windows NT 10/.test(ua) ? "Windows 10/11"
    : /Windows NT 6\.3/.test(ua) ? "Windows 8.1"
      : /Windows/.test(ua) ? "Windows"
        : /Android/.test(ua) ? "Android"
          : /iPhone|iPad|iPod/.test(ua) ? "iOS/iPadOS"
            : /Mac OS X/.test(ua) ? "macOS"
              : /Linux/.test(ua) ? "Linux" : "Naməlum";
  const device = /iPad|Tablet|PlayBook|Silk/i.test(ua) ? "Planşet"
    : /Mobile|iPhone|Android.*Mobile/i.test(ua) ? "Mobil"
      : /bot|crawler|spider/i.test(ua) ? "Bot" : "Masaüstü";
  return { userAgent: ua, browser, operatingSystem, device };
}

async function sendTelegram(text) {
  if (!envToken || !envChat) return false;
  try {
    const response = await fetch(`https://api.telegram.org/bot${envToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: envChat, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch { return false; }
}

function bakuTime(value = new Date()) {
  return new Intl.DateTimeFormat("az-AZ", {
    timeZone: "Asia/Baku", dateStyle: "short", timeStyle: "medium",
  }).format(value);
}

const eventNames = {
  page_view: "Admin səhifəsi açıldı", login_failed: "Yanlış admin şifrəsi",
  login_success: "Admin girişi uğurlu oldu", login_blocked: "Admin girişi bloklandı",
  mfa_failed: "2FA təsdiqi uğursuz oldu", mfa_success: "2FA təsdiqi uğurlu oldu",
  suspicious_activity: "Şübhəli admin aktivliyi", telegram_test: "Telegram test bildirişi",
};

async function geoLookup(ip, key) {
  if (process.env.DIGIONE_ENV === "sandbox") return;
  try {
    const response = await fetch("https://api.ipapi.is/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ q: ip, ...(geoKey ? { key: geoKey } : {}) }),
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) {
      await pool.query("INSERT INTO admin_security_geo_cache(ip_key,expires_at) VALUES($1,now()+interval '6 hours') ON CONFLICT(ip_key) DO UPDATE SET expires_at=EXCLUDED.expires_at", [key]);
      return;
    }
    const data = await response.json();
    const country = String(data.location?.country || data.country || "").slice(0, 100) || null;
    const city = String(data.location?.city || "").slice(0, 100) || null;
    await pool.query("INSERT INTO admin_security_geo_cache(ip_key,country,city,expires_at) VALUES($1,$2,$3,now()+interval '7 days') ON CONFLICT(ip_key) DO UPDATE SET country=EXCLUDED.country,city=EXCLUDED.city,expires_at=EXCLUDED.expires_at", [key,country,city]);
    await pool.query("UPDATE admin_security_events SET country=$2,city=$3 WHERE ip_key=$1 AND country IS NULL", [key,country,city]);
  } catch {
    try { await pool.query("INSERT INTO admin_security_geo_cache(ip_key,expires_at) VALUES($1,now()+interval '6 hours') ON CONFLICT(ip_key) DO UPDATE SET expires_at=EXCLUDED.expires_at", [key]); } catch {}
    /* Geo lookup is best-effort; never block admin authentication. */
  }
}

async function deliverEvent(row, notification) {
  try {
    const lines = [
      `🔐 DIGIONE · ${eventNames[row.event_type] || "Təhlükəsizlik hadisəsi"}`,
      `Nəticə: ${row.status === "success" ? "Uğurlu" : row.status === "failed" ? "Uğursuz" : row.status === "blocked" ? "Bloklandı" : row.status === "sent" ? "Göndərildi" : "Qeyd edildi"}`,
      `IP: ${row.ip}`,
      `Məkan: ${row.city || "Naməlum şəhər"}${row.country ? `, ${row.country}` : ""}`,
      `Cihaz: ${row.device} · ${row.operating_system}`,
      `Brauzer: ${row.browser}`,
      `Ardıcıl uğursuz cəhd: ${row.failures}`,
      `Vaxt (Bakı): ${bakuTime(row.created_at)}`,
    ];
    if (notification) await sendTelegram(lines.join("\n"));
  } catch { /* Notifications must not affect the main login flow. */ }
}

export async function recordAdminSecurityEvent(req, eventType, status, options = {}) {
  try {
    const ip = clientIp(req);
    const key = hashIp(ip);
    const ua = userAgentInfo(req.get?.("user-agent") || "");
    const state = await pool.query(
      "INSERT INTO admin_security_ip_state(ip_key) VALUES($1) ON CONFLICT(ip_key) DO UPDATE SET ip_key=EXCLUDED.ip_key RETURNING (xmax=0) AS new_ip,failures,locked_until,last_failure_notice_at,last_threshold_notice_at,last_block_notice_at,last_suspicious_notice_at",
      [key],
    );
    const ipState = state.rows[0];
    const cached = await pool.query("SELECT country,city FROM admin_security_geo_cache WHERE ip_key=$1 AND expires_at>now()", [key]);
    const location = cached.rows[0] || {};
    const failures = options.failures ?? Number(ipState.failures || 0);
    const inserted = await pool.query(
      "INSERT INTO admin_security_events(event_type,status,ip,ip_key,country,city,device,operating_system,browser,user_agent,failures,admin_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *",
      [eventType,status,ip,key,location.country || null,location.city || null,ua.device,ua.operatingSystem,ua.browser,ua.userAgent,failures,options.adminId || null],
    );
    const row = inserted.rows[0];
    const notifyNewIp = eventType === "page_view" && ipState.new_ip;
    const notifyFailure = eventType === "login_failed" && (!ipState.last_failure_notice_at || Date.now() - new Date(ipState.last_failure_notice_at).getTime() > 120000);
    const notifyThreshold = eventType === "login_failed" && failures >= 5 && (!ipState.last_threshold_notice_at || Date.now() - new Date(ipState.last_threshold_notice_at).getTime() > 900000);
    const notifyBlock = eventType === "login_blocked" && (!ipState.last_block_notice_at || Date.now() - new Date(ipState.last_block_notice_at).getTime() > 900000);
    const notifySuspicious = eventType === "suspicious_activity" && (!ipState.last_suspicious_notice_at || Date.now() - new Date(ipState.last_suspicious_notice_at).getTime() > 900000);
    if (eventType === "login_failed" || eventType === "login_blocked" || eventType === "suspicious_activity") {
      await pool.query("UPDATE admin_security_ip_state SET last_failure_notice_at=CASE WHEN $2 THEN now() ELSE last_failure_notice_at END,last_threshold_notice_at=CASE WHEN $3 THEN now() ELSE last_threshold_notice_at END,last_block_notice_at=CASE WHEN $4 THEN now() ELSE last_block_notice_at END,last_suspicious_notice_at=CASE WHEN $5 THEN now() ELSE last_suspicious_notice_at END WHERE ip_key=$1", [key,notifyFailure,notifyThreshold,notifyBlock,notifySuspicious]);
    }
    const shouldNotify = notifyNewIp || notifyFailure || notifyThreshold || notifyBlock || notifySuspicious || ["login_success","mfa_success"].includes(eventType);
    void (async () => {
      if (!cached.rowCount && !ip.startsWith("127.") && ip !== "::1") await geoLookup(ip,key);
      if (!shouldNotify) return;
      let notificationRow = row;
      try {
        const fresh = await pool.query("SELECT * FROM admin_security_events WHERE id=$1", [row.id]);
        if (fresh.rows[0]) notificationRow = fresh.rows[0];
      } catch {}
      await deliverEvent(notificationRow, true);
    })();
    return { ip, ipKey: key, failures, lockedUntil: ipState.locked_until, row };
  } catch {
    return { ip: "Naməlum", failures: options.failures || 0, lockedUntil: null };
  }
}

export async function adminLoginState(req) {
  try {
    const key = hashIp(clientIp(req));
    const result = await pool.query("SELECT failures,locked_until FROM admin_security_ip_state WHERE ip_key=$1", [key]);
    return result.rows[0] || { failures: 0, locked_until: null };
  } catch { return { failures: 0, locked_until: null }; }
}

export async function registerAdminFailure(req, eventType = "login_failed") {
  const ip = clientIp(req), key = hashIp(ip);
  const update = await pool.query(
    "INSERT INTO admin_security_ip_state(ip_key,failures,window_started_at,last_failure_at) VALUES($1,1,now(),now()) ON CONFLICT(ip_key) DO UPDATE SET failures=CASE WHEN admin_security_ip_state.window_started_at<now()-interval '15 minutes' THEN 1 ELSE admin_security_ip_state.failures+1 END,window_started_at=CASE WHEN admin_security_ip_state.window_started_at<now()-interval '15 minutes' THEN now() ELSE admin_security_ip_state.window_started_at END,last_failure_at=now(),locked_until=CASE WHEN (CASE WHEN admin_security_ip_state.window_started_at<now()-interval '15 minutes' THEN 1 ELSE admin_security_ip_state.failures+1 END)>=5 THEN now()+interval '15 minutes' ELSE admin_security_ip_state.locked_until END RETURNING failures,locked_until",
    [key],
  );
  const failures = Number(update.rows[0].failures);
  const event = await recordAdminSecurityEvent(req,eventType,"failed",{ failures });
  if (failures >= 8) {
    await recordAdminSecurityEvent(req,"suspicious_activity","warning",{ failures, notify: true });
  }
  return { failures, lockedUntil: update.rows[0].locked_until, ip: event.ip };
}

export async function clearAdminFailures(req) {
  try { await pool.query("UPDATE admin_security_ip_state SET failures=0,locked_until=NULL,window_started_at=now() WHERE ip_key=$1", [hashIp(clientIp(req))]); } catch {}
}

export function adminSecurityRouter() {
  const router = Router();
  router.use((req,res,next) => req.admin?.role_id === "super_admin" ? next() : res.status(403).json({error:"Bu bölmə yalnız superadmin üçündür."}));
  router.get("/", async (req,res) => {
    const page = Math.max(1,Math.min(100000,Number.parseInt(req.query.page,10)||1));
    const limit = Math.max(1,Math.min(100,Number.parseInt(req.query.limit,10)||30));
    const q = String(req.query.q||"").trim().slice(0,100);
    const status = ["failed","success","blocked","viewed","warning","sent"].includes(req.query.status) ? req.query.status : "";
    const values = [status,`%${q}%`,limit,(page-1)*limit];
    const where = "($1='' OR e.status=$1) AND ($2='%%' OR host(e.ip) ILIKE $2 OR coalesce(e.city,'') ILIKE $2 OR coalesce(e.country,'') ILIKE $2 OR e.browser ILIKE $2 OR e.operating_system ILIKE $2 OR e.device ILIKE $2 OR e.user_agent ILIKE $2)";
    const [items,total,summary] = await Promise.all([
      pool.query(`SELECT e.id,e.event_type,e.status,host(e.ip) AS ip,e.country,e.city,e.device,e.operating_system,e.browser,e.user_agent,e.failures,e.created_at,a.name AS admin_name FROM admin_security_events e LEFT JOIN administrators a ON a.id=e.admin_id WHERE ${where} ORDER BY e.created_at DESC LIMIT $3 OFFSET $4`,values),
      pool.query(`SELECT count(*) AS count FROM admin_security_events e WHERE ${where}`,values.slice(0,2)),
      pool.query("SELECT count(*) FILTER(WHERE status='failed') AS failed,count(*) FILTER(WHERE status='success') AS successful,count(*) FILTER(WHERE status='blocked') AS blocked,count(DISTINCT ip_key) AS ips FROM admin_security_events WHERE created_at>now()-interval '24 hours'"),
    ]);
    res.json({items:items.rows,total:Number(total.rows[0].count),page,limit,summary:summary.rows[0],telegramConfigured:!!(envToken&&envChat)});
  });
  router.post("/test-telegram",async (req,res) => {
    if (!envToken || !envChat) return res.status(409).json({error:"TELEGRAM_BOT_TOKEN və TELEGRAM_CHAT_ID server .env faylında təyin edilməyib."});
    const ip = clientIp(req);
    const sent = await sendTelegram(["✅ DIGIONE · Telegram bağlantısı hazırdır","Bu test bildirişi admin panelindən göndərildi.",`IP: ${ip}`,`Vaxt (Bakı): ${bakuTime()}`].join("\n"));
    await recordAdminSecurityEvent(req,"telegram_test",sent?"sent":"warning",{adminId:req.admin.id});
    if (!sent) return res.status(502).json({error:"Telegram-a göndərmək alınmadı. Botu başladın, Chat ID-ni və serverin internet çıxışını yoxlayın."});
    res.json({ok:true});
  });
  return router;
}
