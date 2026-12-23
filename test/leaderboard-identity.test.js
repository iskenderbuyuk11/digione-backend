import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import supertest from "supertest";
import "../env.js";
const target = new URL(process.env.TEST_DATABASE_URL);
assert.ok(["localhost","127.0.0.1"].includes(target.hostname) && target.pathname.endsWith("_test"));
process.env.DATABASE_URL = target.href;
process.env.NODE_ENV = "test";
const { pool, transaction } = await import("../src/db.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { hash } = await import("../src/security.js");
const { config } = await import("../src/config.js");
const { validateGift } = await import("../src/commerce-extensions.js");
const app = createApp();
let customers, buyer, admin, csrf;
async function account(name) {
  return (await pool.query("INSERT INTO customers(name,email,password_hash) VALUES($1,$2,'unused') RETURNING id,public_id", [name,randomUUID()+"@test.invalid"])).rows[0];
}
async function session(kind,id) {
  const token = randomBytes(32).toString("hex");
  await pool.query("INSERT INTO sessions(token_hash,"+(kind==="admin"?"admin_id":"customer_id")+",expires_at) VALUES($1,$2,now()+interval '1 day')", [hash(token),id]);
  return supertest.agent(app).set("Cookie","dg_"+kind+"="+token);
}
async function order(id,amount,{status="completed",payment="paid",method="wallet",older=false}={}) {
  const row = (await pool.query("INSERT INTO orders(customer_id,status,payment_status,payment_method,subtotal_cents,total_cents,idempotency_key,completed_at) VALUES($1,$2,$3,$4,$5,$5,$6,CASE WHEN $7 THEN now()-interval '2 months' ELSE now() END) RETURNING id", [id,status,payment,method,amount,randomUUID(),older])).rows[0].id;
  if(payment==="paid") await pool.query("INSERT INTO payments(order_id,provider,reference,amount_cents,status) VALUES($1,$2,$3,$4,'paid')",[row,method,randomUUID(),amount]);
  return row;
}
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  // Exercise the migration against populated legacy tables before testing the full schema.
  await pool.query(await fs.readFile(new URL("../migrations/001_core.sql",import.meta.url),"utf8"));
  const legacy = (await pool.query("INSERT INTO customers(name,email,password_hash) VALUES('Legacy A','a@test.invalid','unused'),('Legacy B','b@test.invalid','unused') RETURNING id")).rows;
  await pool.query(await fs.readFile(new URL("../migrations/042_public_customer_leaderboard.sql",import.meta.url),"utf8"));
  await pool.query(await fs.readFile(new URL("../migrations/043_customer_profile.sql",import.meta.url),"utf8"));
  const migrated = (await pool.query("SELECT id,public_id FROM customers ORDER BY public_id")).rows;
  assert.deepEqual(new Set(migrated.map(c=>c.id)),new Set(legacy.map(c=>c.id)));
  assert.deepEqual(migrated.map(c=>c.public_id),["100001","100002"]);
  assert.equal((await account("New")).public_id,"100003");
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate(); await seed();
  customers = await Promise.all(["Ayla Test","Bora Test","Cavid Test","Deniz Test","Emil Test","Fidan Test"].map(account));
  buyer = await session("customer",customers[0].id);
  csrf = (await buyer.get("/api/auth/csrf")).body.csrf;
  const administrator = (await pool.query("INSERT INTO administrators(name,email,password_hash,role_id) VALUES('QA','qa@test.invalid','unused','super_admin') RETURNING id")).rows[0];
  admin = await session("admin",administrator.id);
});
after(() => pool.end());
test("numeric IDs remain unique, private visibility requires the authenticated owner, admin can search", async () => {
  assert.equal(new Set(customers.map(c=>c.public_id)).size,6);
  assert.ok(customers.every(c=>/^\d{6,}$/.test(c.public_id)));
  const me = await buyer.get("/api/auth/customer/session");
  assert.equal(me.body.customer.public_id,customers[0].public_id);
  assert.equal((await supertest(app).patch("/api/customer/leaderboard-visibility").send({visible:false})).status >= 400,true);
  const r = await admin.get("/api/admin/customers?q="+customers[0].public_id);
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(r.body.items[0].id,customers[0].id);
});
test("leaderboard excludes unpaid, refunded, simulated, opted-out and sample purchases; private DTO", async () => {
  await order(customers[0].id,1500);
  await order(customers[1].id,1000);
  await order(customers[2].id,500);
  await order(customers[2].id,5000,{older:true});
  await order(customers[3].id,90000,{method:"sandbox"});
  await order(customers[3].id,90000,{method:"demo"});
  await order(customers[4].id,90000,{payment:"refunded",status:"refunded"});
  await order(customers[4].id,90000,{payment:"unpaid",status:"pending"});
  const fakePayment = await order(customers[4].id,90000);
  await pool.query("INSERT INTO payments(order_id,provider,reference,amount_cents,status) VALUES($1,'demo',$2,90000,'paid')",[fakePayment,randomUUID()]);
  const sampleOrder = await order(customers[3].id,90000);
  await pool.query("INSERT INTO entities(collection,id,data) VALUES('products','qa-rank-sample','{\"isSample\":true}'::jsonb)");
  await pool.query("INSERT INTO order_items(order_id,product_id,name,category_id,quantity,unit_cents) VALUES($1,'qa-rank-sample','Sample','qa',1,90000)",[sampleOrder]);
  await order(customers[5].id,90000);
  await pool.query("UPDATE customers SET leaderboard_visible=false WHERE id=$1",[customers[5].id]);
  const r = await supertest(app).get("/api/leaderboard?period=month");
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.deepEqual(r.body.rows.map(c=>c.name),["Ayla","Bora","Cavid"]);
  assert.deepEqual(r.body.rows.map(c=>Object.keys(c).sort()),Array(3).fill(["avatar","name","rank","totalCents"]));
  assert.deepEqual(r.body.rows.map(c=>c.totalCents),[1500,1000,500]);
  const all = (await supertest(app).get("/api/leaderboard?period=all")).body.rows;
  assert.deepEqual(all.map(c=>c.name),["Cavid","Ayla","Bora"]);
  assert.deepEqual(all.map(c=>c.totalCents),[5500,1500,1000]);
  assert.equal((await supertest(app).get("/api/leaderboard?period=bad")).status,422);
  const optout = await buyer.patch("/api/customer/leaderboard-visibility").set("Origin",config.origin).set("X-CSRF-Token",csrf).send({visible:false});
  assert.equal(optout.status,200,JSON.stringify(optout.body));
  assert.ok(!(await supertest(app).get("/api/leaderboard")).body.rows.some(c=>c.name==="Ayla"));
});
test("reward readiness matches claimability and disappears after successful claim",async()=>{
  assert.equal((await supertest(app).get("/api/rewards/ready")).status,401);
  assert.equal((await buyer.get("/api/rewards/ready")).body.ready,false);
  const terms=(await buyer.get("/api/rewards/terms")).body;
  await buyer.post("/api/rewards/terms").set("X-CSRF-Token",csrf).set("Origin",config.origin).send({accepted:true,version:terms.version});
  // Isolate the login rule so other real purchase achievements in this fixture cannot mask the result.
  await pool.query("UPDATE reward_definitions SET active=(id='sign-in') WHERE group_key IN ('daily','achievements')");
  await pool.query("INSERT INTO reward_activity(customer_id,kind,day,subject) VALUES($1,'login',(now() AT TIME ZONE 'Asia/Baku')::date,'login') ON CONFLICT DO NOTHING",[customers[0].id]);
  assert.equal((await buyer.get("/api/rewards/ready")).body.ready,true);
  const day=(await pool.query("SELECT (now() AT TIME ZONE 'Asia/Baku')::date::text AS day")).rows[0].day;
  const r=await buyer.post("/api/rewards/claim").set("X-CSRF-Token",csrf).set("Origin",config.origin).send({id:"sign-in",day});
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal((await buyer.get("/api/rewards/ready")).body.ready,false);
});
test("a numeric gift recipient resolves to the existing UUID without changing the sender",async()=>{
  await pool.query("UPDATE extension_settings SET data=data||'{\"enabled\":true}'::jsonb WHERE section='gifts'");
  const gift=await transaction(c=>validateGift(customers[0],{mode:"account",recipientId:customers[1].public_id},[{delivery:"automatic"}],c));
  assert.equal(gift.recipientId,customers[1].id);
  await assert.rejects(()=>transaction(c=>validateGift(customers[0],{mode:"account",recipientId:customers[0].public_id},[{delivery:"automatic"}],c)));
});

test("owner saves split names and frame, email changes require a password and invalidate verification", async () => {
  const { passwordHash } = await import("../src/security.js");
  const password = randomUUID();
  const id = customers[0].id;
  await pool.query("UPDATE customers SET password_hash=$2,email_verified_at=now() WHERE id=$1",[id,await passwordHash(password)]);
  const current = async () => (await buyer.get("/api/customer/summary").expect(200)).body.customer;
  const patch = data => buyer.patch("/api/customer/profile").set("Origin",config.origin).set("X-CSRF-Token",csrf).send(data);
  const before = await current();
  assert.deepEqual([before.first_name,before.last_name,before.avatar_frame],["Ayla","Test","none"]);
  const data = { firstName:"Ayla Nur", lastName:"Test", phone:"", email:before.email, avatarFrame:"strike" };
  await patch({...data,avatarFrame:"other"}).expect(422);
  await patch({...data,firstName:" "}).expect(422);
  await patch({...data,id:customers[1].id}).expect(200);
  const saved = await current();
  assert.equal(saved.name,"Ayla Nur Test");
  assert.equal(saved.first_name,"Ayla Nur");
  assert.equal(saved.avatar_frame,"strike");
  assert.ok(saved.email_verified_at);
  assert.equal((await pool.query("SELECT avatar_frame FROM customers WHERE id=$1",[customers[1].id])).rows[0].avatar_frame,"none");
  const email = randomUUID()+"@test.invalid";
  const requestReset = () => pool.query("INSERT INTO customer_password_resets(token_hash,customer_id) VALUES($1,$2)",[hash(randomUUID()),id]);
  const resets = async () => (await pool.query("SELECT 1 FROM customer_password_resets WHERE customer_id=$1",[id])).rowCount;
  await requestReset();
  await patch({...data,email,currentPassword:"invalid"}).expect(422);
  assert.equal((await current()).email,before.email);
  assert.equal(await resets(),1);
  await patch({...data,email,currentPassword:password}).expect(200);
  assert.equal((await current()).email_verified_at,null);
  assert.equal(await resets(),0);
  await patch({name:"Ayla New",email,phone:"+994501234567"}).expect(200);
  const legacy = await current();
  assert.deepEqual([legacy.first_name, legacy.last_name, legacy.avatar_frame],["Ayla","New","strike"]);
  await requestReset();
  const otherSession = await session("customer",id);
  const newPassword = randomUUID();
  await buyer.post("/api/customer/password").set("Origin",config.origin).set("X-CSRF-Token",csrf)
    .send({currentPassword:password,newPassword,confirmPassword:newPassword}).expect(200);
  assert.equal(await resets(),0);
  await otherSession.get("/api/customer/summary").expect(401);
  assert.equal((await current()).id,id);
});
