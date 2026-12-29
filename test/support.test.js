import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import "../env.js";
import supertest from "supertest";
import sharp from "sharp";
import { io as clientIo } from "socket.io-client";
const url = new URL(process.env.TEST_DATABASE_URL);
assert.ok(
  url.pathname.endsWith("_test") &&
    ["localhost", "127.0.0.1"].includes(url.hostname),
);
process.env.DATABASE_URL = url.href;
process.env.NODE_ENV = "test";
process.env.SUPPORT_AI_API_KEY = "";
process.env.SUPPORT_AI_MODEL = "";
process.env.SUPPORT_FILE_DIR =
  ".runtime/support-test-files-" + crypto.randomUUID();
const { pool } = await import("../src/db.js");
assert.ok(new URL(pool.options.connectionString).href===new URL(process.env.TEST_DATABASE_URL).href,"Test pool must use the isolated test URL before any query");
const { config, root } = await import("../src/config.js");
const { migrate } = await import("../scripts/migrate.js");
const { seed } = await import("../scripts/seed.js");
const { createApp } = await import("../src/app.js");
const { hash, passwordHash, encrypt, totp } =
  await import("../src/security.js");
const { processAiJob, aiContext, aiReply, aiSettings } =
  await import("../src/support-ai.js");
const { attachSupportRealtime } = await import("../src/support-realtime.js");
const app = createApp(),
  meta = new WeakMap(),
  password = crypto.randomBytes(24).toString("hex");
let operators = [],
  buyers = [],
  server,
  realtime,
  base;
const remember = (a, r) => {
  for (const value of r.headers["set-cookie"] || []) {
    const p = value.split(";")[0],
      i = p.indexOf("=");
    meta.get(a).cookies[p.slice(0, i)] = p.slice(i + 1);
  }
};
const cookies = (a) =>
  Object.entries(meta.get(a).cookies)
    .map(([k, v]) => k + "=" + v)
    .join("; ");
async function agent(kind, id) {
  const a = supertest.agent(app);
  meta.set(a, { cookies: {} });
  const c = await a.get("/api/auth/csrf");
  meta.get(a).csrf = c.body.csrf;
  remember(a, c);
  if (kind) {
    const token = crypto.randomBytes(32).toString("hex"),
      key = kind === "operator" ? "dg_support" : "dg_customer";
    if (kind === "operator")
      await pool.query(
        "INSERT INTO support_sessions(token_hash,admin_id,google_verified) VALUES($1,$2,true)",
        [hash(token), id],
      );
    else
      await pool.query(
        "INSERT INTO sessions(token_hash,customer_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
        [hash(token), id],
      );
    meta.get(a).cookies[key] = token;
  }
  return a;
}
function send(a, route, body = {}, method = "post") {
  return a[method]("/api/" + route)
    .set("Cookie", cookies(a))
    .set("Origin", config.origin)
    .set("X-CSRF-Token", meta.get(a).csrf)
    .send(body);
}
function get(a, route) {
  return a.get("/api/" + route).set("Cookie", cookies(a));
}
async function guest() {
  const a = await agent();
  const r = await get(a, "chat/session");
  remember(a, r);
  return a;
}
async function thread(a) {
  const r = await send(a, "chat/conversations");
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.conversation.id;
}
async function say(a, id, text, extra = {}) {
  const r = await send(a, `chat/conversations/${id}/messages`, {
    text,
    nonce: crypto.randomUUID(),
    ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.message;
}
async function queue(a, id) {
  const r = await send(a, `chat/conversations/${id}/handoff`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
async function online(a) {
  assert.equal(
    (await send(a, "support/presence", { status: "online" }, "patch")).status,
    200,
  );
}
async function accept(a, id) {
  return send(a, `support/conversations/${id}/action`, { action: "accept" });
}
async function operatorAgent(i = 0) {
  const a = await agent("operator", operators[i].id);
  await online(a);
  return a;
}
before(async () => {
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate();
  await seed();
  const encrypted = await passwordHash(password);
  for (let i = 0; i < 3; i++)
    operators.push(
      (
        await pool.query(
          "INSERT INTO administrators(name,email,password_hash,role_id) VALUES($1,$2,$3,$4) RETURNING *",
          [
            "Operator " + i,
            `op${i}@support.test`,
            encrypted,
            i === 2 ? "content_manager" : "support_agent",
          ],
        )
      ).rows[0],
    );
  for (let i = 0; i < 2; i++)
    buyers.push(
      (
        await pool.query(
          "INSERT INTO customers(name,email,password_hash,phone) VALUES($1,$2,$3,$4) RETURNING *",
          [
            "Müştəri " + i,
            `buyer${i}@support.test`,
            encrypted,
            "+99450123456" + i,
          ],
        )
      ).rows[0],
    );
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + server.address().port;
  realtime = await attachSupportRealtime(server);
});
after(async () => {
  await realtime?.close();
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  await pool.end();
  const files = path.resolve(root, process.env.SUPPORT_FILE_DIR);
  assert.ok(files.startsWith(path.join(root, ".runtime") + path.sep));
  await fs.rm(files, { recursive: true, force: true });
});

test("Support has a separate authenticated session, role checks, password login and trusted CORS", async () => {
  const a = await agent();
  assert.equal((await get(a, "support/overview")).status, 401);
  let r = await send(a, "support/login", {
    email: operators[2].email,
    password,
  });
  assert.equal(r.status, 401);
  r = await send(a, "support/login", { email: operators[0].email, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true });
  remember(a, r);
  assert.equal(
    (await get(a, "support/session")).body.operator.id,
    operators[0].id,
  );
  assert.equal((await get(a, "support/overview")).status, 200);
  assert.equal((await get(a, "auth/admin/session")).body.admin, null);
  const old = config.supportOrigin;
  config.supportOrigin = "https://supportadmin.digione.az";
  try {
    r = await a
      .options("/api/support/session")
      .set("Origin", config.supportOrigin);
    assert.equal(r.status, 204);
    assert.equal(
      r.headers["access-control-allow-origin"],
      config.supportOrigin,
    );
    assert.equal(
      (
        await a
          .options("/api/support/session")
          .set("Origin", "https://evil.test")
      ).status,
      403,
    );
  } finally {
    config.supportOrigin = old;
  }
  const noCsrf = await a
    .post("/api/support/presence")
    .set("Cookie", cookies(a))
    .send({ status: "online" });
  assert.equal(noCsrf.status, 403);
});
test("Guest and customer conversations persist and never expose another browser or account", async () => {
  await supertest(app).get("/support").expect(200, /data-account/);
  await supertest(app).get("/api/customer/support").expect(401);
  const a = await guest(),
    b = await guest(),
    c = await agent("customer", buyers[0].id),
    d = await agent("customer", buyers[1].id);
  const starts = await Promise.all([
    send(a, "chat/conversations"),
    send(a, "chat/conversations"),
  ]);
  assert.equal(starts[0].body.conversation.id, starts[1].body.conversation.id);
  const id = starts[0].body.conversation.id;
  await say(a, id, "Məhsullar barədə məlumat");
  assert.equal((await get(b, `chat/conversations/${id}`)).status, 404);
  assert.equal((await get(c, `chat/conversations/${id}`)).status, 404);
  const own = await thread(c);
  assert.equal((await get(d, `chat/conversations/${own}`)).status, 404);
  assert.equal((await get(a, `chat/conversations/${own}`)).status, 404);
  assert.equal(await thread(a), id);
  assert.equal(
    (await get(a, `chat/conversations/${id}`)).body.messages.filter(
      (x) => x.sender === "customer",
    ).length,
    1,
  );
  assert.equal((await get(a, `support/conversations/${id}`)).status, 401);
});
test("Each operator phrase queues the thread and tells customers honestly when all operators are offline", async () => {
  await pool.query("UPDATE support_operators SET status='offline'");
  for (const phrase of [
    "Operatora bağlan",
    "Canlı dəstək",
    "Adminlə danışmaq istəyirəm",
    "Real insanla danışmaq istəyirəm",
  ]) {
    const a = await guest(),
      id = await thread(a);
    await say(a, id, phrase);
    const d = (await get(a, `chat/conversations/${id}`)).body;
    assert.equal(d.conversation.status, "waiting");
    assert.ok(
      d.messages.some(
        (m) =>
          m.body ===
          "Sizi canlı dəstək operatorumuza yönləndirirəm. Zəhmət olmasa, bir qədər gözləyin.",
      ),
    );
    assert.ok(d.messages.some((m) => m.body.includes("növbədə saxlanılır")));
    await queue(a, id);
    assert.equal(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM chat_history WHERE conversation_id=$1 AND action='queued'",
            [id],
          )
        ).rows[0].count,
      ),
      1,
    );
  }
});
test("Concurrent acceptance assigns exactly one operator and blocks nonassigned replies", async () => {
  const a = await guest(),
    id = await thread(a),
    op1 = await operatorAgent(0),
    op2 = await operatorAgent(1);
  await queue(a, id);
  const results = await Promise.all([accept(op1, id), accept(op2, id)]);
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
  const current = (await get(a, `chat/conversations/${id}`)).body;
  assert.equal(current.conversation.status, "active");
  assert.ok(current.operator.name);
  const owner =
      current.conversation.assigned_to === operators[0].id ? op1 : op2,
    other = owner === op1 ? op2 : op1;
  assert.equal(
    (
      await send(other, `support/conversations/${id}/messages`, {
        text: "İcazəsiz mesaj",
        nonce: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await send(owner, `support/conversations/${id}/messages`, {
        text: "Salam, kömək edim.",
        nonce: crypto.randomUUID(),
      })
    ).status,
    201,
  );
  assert.ok(
    (await get(a, `chat/conversations/${id}`)).body.messages.some(
      (m) => m.operator_name,
    ),
  );
});
test("Messages are idempotent, read receipts are bounded, and internal notes stay private", async () => {
  const a = await guest(),
    id = await thread(a),
    op = await operatorAgent();
  await queue(a, id);
  assert.equal((await accept(op, id)).status, 200);
  const key = crypto.randomUUID();
  const m1 = await say(a, id, "<script>alert(1)</script>", { nonce: key }),
    m2 = await say(a, id, "Retry", { nonce: key });
  assert.equal(m1.id, m2.id);
  assert.equal(
    (
      await send(op, `support/conversations/${id}/notes`, {
        text: "Yalnız daxili qeyddir",
      })
    ).status,
    201,
  );
  const user = (await get(a, `chat/conversations/${id}`)).body;
  assert.equal(user.notes, undefined);
  assert.equal(user.changes, undefined);
  assert.ok(!JSON.stringify(user).includes("Yalnız daxili qeyddir"));
  const staff = (await get(op, `support/conversations/${id}`)).body;
  assert.equal(staff.notes[0].body, "Yalnız daxili qeyddir");
  await send(op, `support/conversations/${id}/read`, {
    seq: Number.MAX_SAFE_INTEGER,
  });
  const seen = (await get(a, `chat/conversations/${id}`)).body;
  assert.equal(
    Number(seen.conversation.operator_read_seq),
    Number(seen.messages.at(-1).seq),
  );
  const outsider = await guest();
  assert.equal(
    (await send(outsider, `chat/conversations/${id}/read`, { seq: 1 })).status,
    404,
  );
});
test("Transfer, close and return to AI preserve history and enforce assignment", async () => {
  const a = await guest(),
    id = await thread(a),
    op = await operatorAgent(),
    other = await operatorAgent(1);
  await queue(a, id);
  await accept(op, id);
  assert.equal(
    (
      await send(other, `support/conversations/${id}/action`, {
        action: "close",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await send(op, `support/conversations/${id}/action`, {
        action: "transfer",
        target: operators[1].id,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(op, `support/conversations/${id}/messages`, {
        text: "Old owner",
        nonce: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  assert.equal(
    (await send(other, `support/conversations/${id}/action`, { action: "ai" }))
      .status,
    200,
  );
  assert.equal(
    (await get(a, `chat/conversations/${id}`)).body.conversation.status,
    "ai",
  );
  await queue(a, id);
  await accept(other, id);
  assert.equal(
    (
      await send(other, `support/conversations/${id}/action`, {
        action: "close",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(a, `chat/conversations/${id}/messages`, {
        text: "Closed",
        nonce: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  assert.notEqual(await thread(a), id);
  assert.ok(
    (await get(a, "chat/conversations")).body.items.some(
      (c) => c.id === id && c.status === "closed",
    ),
  );
});
test("Missing AI credentials are explicit and jobs survive without fabricating replies", async () => {
  const a = await guest(),
    id = await thread(a);
  await say(a, id, "Salam");
  for (let i = 0; i < 20; i++) if (!(await processAiJob())) break;
  const state = (await get(a, `chat/conversations/${id}`)).body;
  assert.ok(
    state.messages.some(
      (m) => m.sender === "system" && m.body.includes("API açarı"),
    ),
  );
  assert.equal((await get(a, "chat/session")).body.ai.available, false);
  const op = await operatorAgent();
  assert.equal(
    (await send(op, `support/conversations/${id}/draft`)).status,
    503,
  );
});
test("Gemini uses Google's endpoint, preserves support context and rejects provider errors without leaking keys", async () => {
  const keys = [
    "SUPPORT_AI_PROVIDER",
    "SUPPORT_AI_API_KEY",
    "SUPPORT_AI_MODEL",
    "SUPPORT_AI_BASE_URL",
  ];
  const originalEnv = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );
  const originalFetch = globalThis.fetch;
  try {
    process.env.SUPPORT_AI_PROVIDER = "gemini";
    process.env.SUPPORT_AI_API_KEY = "only-a-test-gemini-key";
    process.env.SUPPORT_AI_MODEL = "gemini-3.1-flash-lite";
    process.env.SUPPORT_AI_BASE_URL = "https://api.openai.com/v1";
    assert.equal(aiSettings().ready, true);
    let calls = 0;
    globalThis.fetch = async (url, options) => {
      calls++;
      assert.equal(
        String(url),
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      );
      assert.equal(
        options.headers.Authorization,
        "Bearer only-a-test-gemini-key",
      );
      assert.equal(options.redirect, "error");
      const body = JSON.parse(options.body);
      assert.equal(body.model, "gemini-3.1-flash-lite");
      assert.equal(body.max_tokens, 1400);
      assert.equal(body.reasoning_effort, "minimal");
      assert.equal(body.store, undefined);
      assert.equal(body.max_completion_tokens, undefined);
      assert.ok(body.messages[0].content.includes('"authenticated":false'));
      assert.equal(body.messages[1].content, "Məhsul barədə məlumat ver.");
      return Response.json({
        choices: [
          { message: { content: " Mövcud məhsullara baxa bilərsən. " } },
        ],
      });
    };
    const input = {
      context: { authenticated: false, products: [] },
      history: [{ sender: "customer", body: "Məhsul barədə məlumat ver." }],
    };
    assert.deepEqual(await aiReply(input), {
      available: true,
      text: "Mövcud məhsullara baxa bilərsən.",
    });
    assert.equal(calls, 1);
    globalThis.fetch = async () =>
      Response.json(
        { error: { message: "only-a-test-gemini-key" } },
        { status: 429 },
      );
    await assert.rejects(
      aiReply(input),
      (error) =>
        error.code === "AI_PROVIDER_ERROR" &&
        !error.message.includes("only-a-test-gemini-key"),
    );
    globalThis.fetch = async () =>
      Response.json({ choices: [{ message: { content: "" } }] });
    await assert.rejects(aiReply(input), /Empty AI response/);
    process.env.SUPPORT_AI_API_KEY = "";
    globalThis.fetch = async () => {
      throw new Error("Unconfigured Gemini must not send requests");
    };
    assert.equal((await aiReply(input)).available, false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  }
});

test("AI gets current prices and only the owner account, suppresses late answers, and drafts never send", async () => {
  const a = await agent("customer", buyers[0].id),
    id = await thread(a),
    op = await operatorAgent();
  await pool.query(
    "INSERT INTO customer_wallet_ledger(customer_id,amount_cents,reason,source_key) VALUES($1,3456,$2,$3)",
    [buyers[0].id, "Test", crypto.randomUUID()],
  );
  await pool.query(
    "INSERT INTO customer_wallet_ledger(customer_id,amount_cents,reason,source_key) VALUES($1,99999,$2,$3)",
    [buyers[1].id, "SECRET-OTHER-ACCOUNT", crypto.randomUUID()],
  );
  await say(a, id, "Balansım və məhsullar barədə");
  const ctx = await aiContext(id);
  assert.equal(ctx.context.account.walletAZN, 34.56);
  assert.ok(ctx.context.paymentMethods.some(method => method.name === "Digione Balansı"));
  assert.equal(typeof ctx.context.operator.withinHours, "boolean");
  assert.ok(ctx.context.products.every((p) => p.priceAZN > 0));
  assert.ok(!JSON.stringify(ctx).includes("SECRET-OTHER-ACCOUNT"));
  assert.ok(!JSON.stringify(ctx).includes(buyers[1].email));
  const original = globalThis.fetch;
  process.env.SUPPORT_AI_API_KEY = "test-only-key";
  process.env.SUPPORT_AI_MODEL = "fixture-model";
  let payload;
  globalThis.fetch = async (u, o) => {
    payload = JSON.parse(o.body);
    assert.equal(o.headers.Authorization, "Bearer test-only-key");
    return Response.json({
      choices: [{ message: { content: "Balansın 34.56 AZN-dir." } }],
    });
  };
  try {
    const count = Number(
      (
        await pool.query(
          "SELECT count(*) FROM chat_messages WHERE conversation_id=$1",
          [id],
        )
      ).rows[0].count,
    );
    const draft = await send(op, `support/conversations/${id}/draft`);
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    assert.equal(draft.body.draft, "Balansın 34.56 AZN-dir.");
    assert.equal(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM chat_messages WHERE conversation_id=$1",
            [id],
          )
        ).rows[0].count,
      ),
      count,
    );
    assert.ok(payload.messages[0].content.includes('"account":null'));
    assert.equal(payload.store, false);
    // In-flight provider response must not overtake a handoff and operator reply.
    let release, startedResolve;
    const started = new Promise((r) => (startedResolve = r));
    globalThis.fetch = async () => {
      startedResolve();
      return new Promise(
        (resolve) =>
          (release = () =>
            resolve(
              Response.json({
                choices: [{ message: { content: "LATE-AI-ANSWER" } }],
              }),
            )),
      );
    };
    const job = processAiJob();
    await started;
    await queue(a, id);
    await accept(op, id);
    release();
    await job;
    assert.ok(
      !(await get(a, `chat/conversations/${id}`)).body.messages.some(
        (m) => m.body === "LATE-AI-ANSWER",
      ),
    );
  } finally {
    globalThis.fetch = original;
    process.env.SUPPORT_AI_API_KEY = "";
    process.env.SUPPORT_AI_MODEL = "";
  }
});
test("Private attachments are validated, scoped, normalized, and cannot be reused by another owner", async () => {
  const a = await guest(),
    b = await guest(),
    id = await thread(a),
    other = await thread(b),
    op = await operatorAgent();
  const png = await sharp({
    create: { width: 3, height: 3, channels: 3, background: "#08a6ac" },
  })
    .png()
    .toBuffer();
  const upload = await a
    .post(`/api/chat/conversations/${id}/files`)
    .set("Cookie", cookies(a))
    .set("X-CSRF-Token", meta.get(a).csrf)
    .attach("file", png, "photo.png");
  assert.equal(upload.status, 201, JSON.stringify(upload.body));
  assert.equal(upload.body.file.mime, "image/webp");
  const f = upload.body.file;
  assert.equal((await get(b, "chat/files/" + f.id)).status, 404);
  assert.equal((await get(op, "support/files/" + f.id)).status, 404);
  assert.equal(
    (
      await send(b, `chat/conversations/${other}/messages`, {
        text: "stolen",
        nonce: crypto.randomUUID(),
        fileIds: [f.id],
      })
    ).status,
    422,
  );
  await say(a, id, "Şəkil", { fileIds: [f.id] });
  assert.equal((await get(op, "support/files/" + f.id)).status, 200);
  assert.equal(
    (await get(a, "chat/files/" + f.id)).headers["content-type"],
    "image/webp",
  );
  assert.equal((await a.get("/uploads/" + f.id)).status, 404);
  assert.equal(
    (
      await send(a, `chat/conversations/${id}/messages`, {
        text: "reuse",
        nonce: crypto.randomUUID(),
        fileIds: [f.id],
      })
    ).status,
    422,
  );
  const svg = await a
    .post(`/api/chat/conversations/${id}/files`)
    .set("Cookie", cookies(a))
    .set("X-CSRF-Token", meta.get(a).csrf)
    .attach("file", Buffer.from('<svg onload="alert(1)"></svg>'), "bad.svg");
  assert.equal(svg.status, 422);
  const pdf = await a
    .post(`/api/chat/conversations/${id}/files`)
    .set("Cookie", cookies(a))
    .set("X-CSRF-Token", meta.get(a).csrf)
    .attach("file", Buffer.from("%PDF-1.4\n%%EOF"), "receipt.pdf");
  assert.equal(pdf.status, 201);
  const download = await get(a, "chat/files/" + pdf.body.file.id);
  assert.ok(download.headers["content-disposition"].startsWith("attachment;"));
  assert.ok(download.headers["content-security-policy"].includes("sandbox"));
});
test("Operator private data and finance fields obey existing permissions", async () => {
  const a = await agent("customer", buyers[1].id),
    id = await thread(a),
    op = await operatorAgent();
  const d = (await get(op, `support/conversations/${id}`)).body;
  assert.equal(d.customer.email, buyers[1].email);
  assert.equal(d.customer.walletCents, 99999);
  assert.ok(Array.isArray(d.customer.orders));
  await pool.query(
    "INSERT INTO roles(id,name,permissions) VALUES('chat_read_only','Read only',$1)",
    [JSON.stringify({ support: ["read"] })],
  );
  const limited = (
    await pool.query(
      "INSERT INTO administrators(name,email,password_hash,role_id) SELECT 'Restricted','restricted@support.test',password_hash,'chat_read_only' FROM administrators LIMIT 1 RETURNING id",
    )
  ).rows[0];
  const reader = await agent("operator", limited.id);
  const limitedData = (await get(reader, `support/conversations/${id}`)).body;
  assert.equal(limitedData.customer.email, undefined);
  assert.equal(limitedData.customer.orders, undefined);
  assert.equal(
    (await send(reader, `support/conversations/${id}/notes`, { text: "no" }))
      .status,
    403,
  );
  assert.equal(
    (
      await send(reader, `support/conversations/${id}/action`, {
        action: "accept",
      })
    ).status,
    403,
  );
});
const waitEvent = (socket, event, timeout = 5000, match = () => true) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, on);
      reject(new Error("Timed out: " + event));
    }, timeout);
    function on(data) {
      if (!match(data)) return;
      socket.off(event, on);
      clearTimeout(timer);
      resolve(data);
    }
    socket.on(event, on);
  });
test("Socket.IO authenticates, scopes rooms, delivers real changes and catches reconnect gaps", async () => {
  const a = await guest(),
    b = await guest(),
    id = await thread(a),
    other = await thread(b),
    op = await operatorAgent();
  let sockets = [];
  const connect = async (agent, role) => {
    const t = (await send(agent, role + "/socket-ticket")).body.ticket;
    const socket = clientIo(base, {
      path: "/support-socket",
      forceNew: true,
      transports: ["websocket"],
      extraHeaders: { Cookie: cookies(agent), Origin: config.origin },
      auth: { ticket: t },
      reconnection: false,
    });
    sockets.push(socket);
    await waitEvent(socket, "connect");
    return socket;
  };
  try {
    const socket = await connect(a, "chat"),
      operatorSocket = await connect(op, "support");
    assert.equal(
      (await socket.timeout(3000).emitWithAck("subscribe", other)).error,
      "Söhbətə giriş yoxdur.",
    );
    assert.equal(
      (await socket.timeout(3000).emitWithAck("subscribe", id)).ok,
      true,
    );
    const changed = waitEvent(socket, "changed");
    await say(a, id, "Real-time persisted message");
    assert.equal((await changed).id, id);
    const queueEvent = waitEvent(
      operatorSocket,
      "queue-changed",
      5000,
      (d) => d.type === "queued" && d.id === id,
    );
    await queue(a, id);
    assert.equal((await queueEvent).type, "queued");
    socket.disconnect();
    await accept(op, id);
    await send(op, `support/conversations/${id}/messages`, {
      text: "Offline gap message",
      nonce: crypto.randomUUID(),
    });
    const again = await connect(a, "chat");
    assert.equal(
      (await again.timeout(3000).emitWithAck("subscribe", id)).ok,
      true,
    );
    assert.ok(
      (await get(a, `chat/conversations/${id}`)).body.messages.some(
        (m) => m.body === "Offline gap message",
      ),
    );
    const rejected = clientIo(base, {
      path: "/support-socket",
      forceNew: true,
      transports: ["websocket"],
      extraHeaders: { Cookie: cookies(b), Origin: config.origin },
      auth: { ticket: (await send(a, "chat/socket-ticket")).body.ticket },
      reconnection: false,
    });
    sockets.push(rejected);
    assert.ok(await waitEvent(rejected, "connect_error"));
    const disconnected = waitEvent(operatorSocket, "disconnect");
    await pool.query("DELETE FROM support_sessions WHERE token_hash=$1", [
      hash(meta.get(op).cookies.dg_support),
    ]);
    operatorSocket.emit("typing", id);
    await disconnected;
  } finally {
    sockets.forEach((s) => s.disconnect());
  }
});
