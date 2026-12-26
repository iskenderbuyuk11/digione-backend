import {Router} from "express";
import {readFile} from "node:fs/promises";
import {pool,transaction,fail,audit} from "./db.js";
import {random,hmac,validTotp,decrypt,verifyPassword} from "./security.js";
import {userAgentInfo,clientIp,hashIp,sendTelegram,registerAdminFailure,adminLoginState} from "./admin-security.js";
import {config} from "./config.js";

const cookie = req => req.adminSite ? "__Host-dg_device" : "dg_device";
const fingerprint=(id,token)=>hmac("device:"+id+":"+token);
const key=req=>hashIp(clientIp(req));
export async function knownDevice(req,id,db=pool) {
  const value=req.cookies?.[cookie(req)];
  if (!/^[a-f0-9]{64}$/.test(value||"")) return null;
  return (await db.query(`SELECT id FROM admin_devices WHERE admin_id=$1 AND fingerprint=$2
    AND revoked_at IS NULL AND trusted_until>now()`,[id,fingerprint(id,value)])).rows[0];
}
export async function confirmDevice(req,db,admin){
  if(await knownDevice(req,admin.id,db))return true;
  const value=req.body.devicePassword;
  req.deviceConfirmed=typeof value==="string" && value.length<=128 && await verifyPassword(value,admin.password_hash);
  return req.deviceConfirmed;
}
export async function attachDevice(req,res,db,admin,first=false) {
  const device=await knownDevice(req,admin.id,db);
  if(!first && !device && !req.deviceConfirmed)return false;
  const ua=userAgentInfo(req.get("user-agent"));
  const label=[ua.device,ua.operatingSystem,ua.browser].join(" · ");
  const ip=clientIp(req);
  if(device) {
    const update=await db.query("UPDATE admin_devices SET last_seen=now(),ip=$2,ip_key=$3,label=$4 WHERE id=$1 AND revoked_at IS NULL AND trusted_until>now()",[device.id,ip,key(req),label]);
    if(!update.rowCount)return false;
    req.panelDevice=device.id;
  } else {
    const token=random(),trust=!first && req.body.trustDevice===true;
    req.panelDevice=(await db.query(`INSERT INTO admin_devices(admin_id,fingerprint,label,ip,ip_key,trusted_until)
      VALUES($1,$2,$3,$4,$5,CASE WHEN $6 THEN now()+interval '30 days' END) RETURNING id`,
      [admin.id,fingerprint(admin.id,token),label,ip,key(req),trust])).rows[0].id;
    if(trust) res.cookie(cookie(req),token,{secure:config.production||!!req.adminSite,httpOnly:true,sameSite:"strict",path:"/",maxAge:2592000000});
    await audit(db,admin,"device_added","security",req.panelDevice,{trust});
    after(req,res,"Yeni cihaz · "+label,admin);
  }
  return true;
}
export async function notify(actor,title,ip,optional=false) {
  try {
    const r=await pool.query(`INSERT INTO panel_notices(admin_id,title) SELECT $1,$2 FROM panel_preferences
      WHERE NOT $3 OR notify_changes RETURNING id`,[actor.id,title,optional]);
    if(!r.rowCount)return;
    const ok=await sendTelegram({text:["Digione · Təhlükəsizlik",title,actor.name,ip].join("\n")});
    if(ok)await pool.query("UPDATE panel_notices SET delivered=true WHERE id=$1",[r.rows[0].id]);
  } catch {console.error("Security notification unavailable");}
}
export function after(req,res,title,actor=req.admin,optional=false) {
  res.once("finish",()=>{if(res.statusCode>=200&&res.statusCode<300)void notify(actor,title,clientIp(req),optional)});
}
function action(req) {
  const p=req.path.toLowerCase().replace(/\/+$/,"");
  if(/^\/export\//.test(p))return "Məlumat ixracı";
  if(["GET","HEAD","OPTIONS"].includes(req.method))return;
  if(/^\/customers\/[^/]+\/wallet$/.test(p))return "Balans dəyişikliyi";
  if(/^\/customers\/[^/]+\/bonus$/.test(p))return "Bonus dəyişikliyi";
  if(/^\/customers\/[^/]+$/.test(p)&&req.method==="DELETE")return "Müştəri hesabının silinməsi";
  if(/^\/administrators(?:\/|$)/.test(p))return req.method==="POST"?"Yeni administrator":"Administrator hesabında dəyişiklik";
  if(/^\/roles\//.test(p))return "Səlahiyyət dəyişikliyi";
  if(/^\/payments\/(refund|confirm)$/.test(p))return p.endsWith("refund")?"Geri ödəniş":"Əl ilə ödəniş təsdiqi";
  if(p.endsWith("/bulk")&&req.body?.action==="delete")return "Kütləvi silmə";
  if(p==="/security-center/preferences")return "Təhlükəsizlik ayarları";
  if(/^\/security-center\/(sessions|devices)/.test(p))return "Girişin ləğvi";
  if(/^\/(developer-access|support-operators)(\/|$)/.test(p))return "Giriş ayarları";
}
export async function stepUp(req,res,next) {
  const title=action(req);
  if(!title)return next();
  if(!req.admin.mfa_enabled && !config.production)return next();
  if(!req.admin.mfa_enabled)fail(403,"İki mərhələli təsdiq tələb olunur.");
  const code=req.get("X-Digione-OTP");
  if(!code)return res.status(428).json({code:"OTP_REQUIRED",action:title,error:"Authenticator kodu tələb olunur."});
  const guard=await adminLoginState(req);
  if(new Date(guard.locked_until)>new Date())fail(429,"Çoxsaylı cəhd. Bir az sonra yenidən yoxlayın.");
  const ok=await transaction(async c=>{
    const a=(await c.query("SELECT mfa_secret,mfa_last_step FROM administrators WHERE id=$1 AND active FOR UPDATE",[req.admin.id])).rows[0];
    if(!a?.mfa_secret||!/^\d{6}$/.test(code))return false;
    const step=validTotp(decrypt(a.mfa_secret),code,a.mfa_last_step);
    if(!step)return false;
    await c.query("UPDATE administrators SET mfa_last_step=$1 WHERE id=$2",[step,req.admin.id]);
    await audit(c,req.admin,"step_up","security",title);
    return true;
  });
  if(!ok){
    await registerAdminFailure(req,"mfa_failed");
    return res.status(403).json({code:"OTP_INVALID",error:"Kod səhvdir və ya istifadə edilib. Növbəti kodu daxil edin."});
  }
  after(req,res,title,req.admin,true);
  next();
}

export const center=Router();
center.use((req,res,next)=>{res.set("Cache-Control","private, no-store");next()});
center.post("/activity",async(req,res)=>{
  const row=(await pool.query(`UPDATE sessions SET last_activity=now() WHERE panel_id=$1 AND admin_id=$2
    AND expires_at>now() AND last_activity>now()-(SELECT idle_minutes FROM panel_preferences)*interval '1 minute'
    RETURNING least(expires_at,last_activity+(SELECT idle_minutes FROM panel_preferences)*interval '1 minute') AS lock_at`,
    [req.admin.panel_id,req.admin.id])).rows[0];
  if(!row)fail(401,"Sessiya bitib.");
  res.json({...row,now:Date.now()});
});
center.get("/mine",async(req,res)=>{
  const args=[req.admin.id,req.admin.panel_id];
  const sessions=(await pool.query(`SELECT s.panel_id AS id,s.panel_id=$2 AS current,s.created_at,s.last_activity,
     s.expires_at,d.label,host(d.ip) AS ip,g.city,g.country,d.id AS device_id FROM sessions s
     LEFT JOIN admin_devices d ON d.id=s.device_id LEFT JOIN admin_security_geo_cache g ON g.ip_key=d.ip_key
     WHERE s.admin_id=$1 AND s.expires_at>now() AND s.last_activity>now()-(SELECT idle_minutes FROM panel_preferences)*interval '1 minute'
     ORDER BY s.last_activity DESC`,args)).rows;
  const devices=(await pool.query(`SELECT d.id,d.label,host(d.ip) AS ip,g.city,g.country,d.first_seen,d.last_seen,d.trusted_until,
    d.trusted_until>now() AS trusted FROM admin_devices d LEFT JOIN admin_security_geo_cache g ON g.ip_key=d.ip_key
    WHERE d.admin_id=$1 AND d.revoked_at IS NULL AND (d.trusted_until>now() OR EXISTS(SELECT 1 FROM sessions s WHERE s.device_id=d.id AND s.expires_at>now()))
    ORDER BY d.last_seen DESC`,[req.admin.id])).rows;
  res.json({sessions,devices});
});
center.delete("/:kind/:id",async(req,res)=>{
  const {kind,id}=req.params, actor=req.admin;
  if(!["sessions","devices"].includes(kind)||!(kind==="sessions"&&id==="others"||/^[a-f0-9-]{36}$/i.test(id)))fail(404,"Tapılmadı.");
  await transaction(async c=>{
    await c.query("SELECT id FROM administrators WHERE id=$1 FOR UPDATE",[actor.id]);
    if(kind==="devices"){
      const r=await c.query("UPDATE admin_devices SET revoked_at=now(),trusted_until=NULL WHERE id=$1 AND admin_id=$2 AND revoked_at IS NULL",[id,actor.id]);
      if(!r.rowCount)fail(404,"Cihaz tapılmadı.");
      await c.query("DELETE FROM sessions WHERE device_id=$1 AND admin_id=$2",[id,actor.id]);
    }else if(id==="others"){
      await c.query("DELETE FROM sessions WHERE admin_id=$1 AND panel_id<>$2",[actor.id,actor.panel_id]);
      await c.query("DELETE FROM auth_challenges WHERE admin_id=$1",[actor.id]);
    }else await c.query("DELETE FROM sessions WHERE admin_id=$1 AND panel_id=$2",[actor.id,id]);
    await audit(c,actor,"revoked",kind,id);
  });
  res.json({ok:true});
});
center.use((req,res,next)=>req.admin.role_id==="super_admin"?next():res.sendStatus(403));
center.get("/",async(req,res)=>{
  const rows=async sql=>(await pool.query(sql)).rows;
  let monitor=null;
  try{monitor=JSON.parse(await readFile("/run/digione-health/public.json","utf8"))}catch{}
  const [prefs,events,auditRows,notices,blocks]=await Promise.all([
    rows("SELECT idle_minutes,notify_changes FROM panel_preferences"),
    rows("SELECT event_type,host(ip) AS ip,city,country,created_at FROM admin_security_events WHERE status IN ('warning','blocked','failed') ORDER BY id DESC LIMIT 40"),
    rows("SELECT actor_name,action,resource,created_at FROM audit_logs WHERE actor_id IS NOT NULL ORDER BY id DESC LIMIT 50"),
    rows("SELECT title,delivered,created_at FROM panel_notices ORDER BY id DESC LIMIT 30"),
    rows(`SELECT (SELECT host(ip) FROM admin_security_events WHERE ip_key=b.ip_key ORDER BY id DESC LIMIT 1) AS ip,failures,locked_until FROM admin_security_ip_state b WHERE locked_until>now() ORDER BY locked_until DESC LIMIT 50`)
  ]);
  res.json({prefs:prefs[0],events,auditRows,notices,blocks,monitor,telegram:!!(process.env.TELEGRAM_BOT_TOKEN&&process.env.TELEGRAM_CHAT_ID)});
});
center.post("/preferences",async(req,res)=>{
  const {idle,notifyChanges}=req.body;
  if(![5,10,15].includes(idle)||typeof notifyChanges!=="boolean")fail(422,"Ayarları yoxlayın.");
  await transaction(async c=>{
    await c.query("DELETE FROM sessions WHERE admin_id IS NOT NULL AND last_activity<=now()-(SELECT idle_minutes FROM panel_preferences)*interval '1 minute'");
    await c.query("UPDATE panel_preferences SET idle_minutes=$1,notify_changes=$2",[idle,notifyChanges]);
    await audit(c,req.admin,"updated","security",null,{idle,notifyChanges});
  });
  res.json({ok:true});
});
