import "../env.js";
import pg from "pg";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import {execFileSync} from "node:child_process";
import {root} from "../src/config.js";
const source=new URL(process.env.TEST_DATABASE_URL);
if(process.env.NODE_ENV==="production"||!["127.0.0.1","localhost"].includes(source.hostname)||!source.pathname.endsWith("_test"))throw new Error("Yalnız lokal *_test bazası ilə bərpa sınağına icazə verilir.");
const name="drill_"+crypto.randomBytes(6).toString("hex"),dir=path.join(root,".runtime/restore-drill",name),cluster=path.join(dir,"cluster");await fs.mkdir(dir,{recursive:true,mode:0o700});
const pgBin=process.env.PG_BIN||(process.platform==="win32"?"C:/Program Files/PostgreSQL/18/bin":""),binary=name=>path.join(pgBin,name+(process.platform==="win32"?".exe":""));
const exec=(name,args,env=process.env)=>execFileSync(binary(name),args,{env,stdio:name==="pg_ctl"?"ignore":"pipe",windowsHide:true,timeout:60000});
const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.on("error",reject);s.listen(0,"127.0.0.1",()=>{const port=s.address().port;s.close(()=>resolve(port));});});
const password=crypto.randomBytes(32).toString("hex"),pwfile=path.join(dir,"init-password");await fs.writeFile(pwfile,password,{mode:0o600});
let started=false,original,restored;
try{
  exec("initdb",["-D",cluster,"-U","drilladmin","-A","scram-sha-256","--pwfile="+pwfile,"--no-locale","-E","UTF8"]);
  await fs.unlink(pwfile);
  exec("pg_ctl",["-D",cluster,"-l",path.join(dir,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port} -c shared_buffers=16MB -c max_connections=10`,"-w","start"]);started=true;
  const target=`postgresql://drilladmin:${password}@127.0.0.1:${port}/postgres`;
  const env={...process.env,DATABASE_URL:source.href,RESTORE_DATABASE_URL:target,BACKUP_DIR:dir,NODE_ENV:"test"};
  execFileSync(process.execPath,[path.join(root,"scripts/backup.js")],{env,stdio:"pipe",windowsHide:true});
  const dump=(await fs.readdir(dir)).find(f=>f.endsWith(".dump"));
  execFileSync(process.execPath,[path.join(root,"scripts/restore.js"),path.join(dir,dump)],{env,stdio:"pipe",windowsHide:true});
  original=new pg.Client({connectionString:source.href});restored=new pg.Client({connectionString:target});await original.connect();await restored.connect();
  const snapshot=async client=>{const counts={};for(const t of ["schema_migrations","entities","customers","orders","order_items","payments","sessions"])counts[t]=Number((await client.query('SELECT count(*) AS n FROM public."'+t+'"')).rows[0].n);const orders=(await client.query("SELECT id,customer_id,total_cents,status,payment_status FROM public.orders ORDER BY id")).rows;return{counts,hash:crypto.createHash("sha256").update(JSON.stringify(orders)).digest("hex")};};
  const before=await snapshot(original),after=await snapshot(restored);if(JSON.stringify(before)!==JSON.stringify(after))throw new Error("Bərpadan sonra yoxlama uyğun gəlmədi.");
  const result={verifiedAt:new Date().toISOString(),source:"isolated localhost *_test",target:"separate temporary PostgreSQL cluster with SCRAM password",tables:before.counts,financialSnapshotMatched:true,productionTouched:false,dump:path.join(dir,dump)};
  await fs.writeFile(path.join(dir,"result.json"),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}catch(error){throw new Error("İzolə edilmiş bərpa sınağı tamamlanmadı: "+(error.code||"restore_error"));}
finally{
  await restored?.end();await original?.end();
  if(started)exec("pg_ctl",["-D",cluster,"-m","fast","-w","stop"]);
  const actual=await fs.realpath(cluster).catch(()=>null),allowed=path.resolve(root,".runtime/restore-drill")+path.sep;
  if(actual&&actual.startsWith(allowed)&&actual===path.resolve(cluster))await fs.rm(actual,{recursive:true,force:true});
  await fs.unlink(pwfile).catch(()=>{});
}
