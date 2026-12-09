import { Server } from "socket.io";
import pg from "pg";
import { config, trustedOrigins } from "./config.js";
import { pool } from "./db.js";
import {
  parseCookies,
  verifyTicket,
  socketIdentity,
  conversation,
} from "./support-core.js";

export async function attachSupportRealtime(server) {
  const io = new Server(server, {
    path: "/support-socket",
    serveClient: true,
    maxHttpBufferSize: 16384,
    cors: {
      origin: (origin, callback) =>
        callback(null, !origin || trustedOrigins().has(origin)),
      credentials: true,
    },
    allowRequest: (req, callback) =>
      callback(
        null,
        !req.headers.origin || trustedOrigins().has(req.headers.origin),
      ),
  });
  io.use(async (socket, next) => {
    try {
      const t = verifyTicket(socket.handshake.auth?.ticket);
      if (!t) return next(new Error("Sessiya etibarlı deyil."));
      const cookies = parseCookies(socket.request.headers.cookie);
      const actor = await socketIdentity(cookies, t.kind);
      if (!actor || actor.kind !== t.kind || actor.id !== t.id)
        return next(new Error("Sessiya bitib."));
      socket.data = { actor, cookies, lastTyping: 0 };
      next();
    } catch {
      next(new Error("Qoşulmaq mümkün deyil."));
    }
  });
  async function recheck(socket) {
    const a = await socketIdentity(socket.data.cookies, socket.data.actor.kind);
    if (!a || a.id !== socket.data.actor.id) {
      socket.disconnect(true);
      throw new Error("Sessiya bitib.");
    }
    socket.data.actor = a;
    return a;
  }
  io.on("connection", (socket) => {
    if (socket.data.actor.kind === "operator") socket.join("support:queue");
    socket.on("subscribe", async (id, ack = () => {}) => {
      try {
        const a = await recheck(socket);
        await conversation(a, id);
        for (const r of socket.rooms)
          if (r.startsWith("chat:")) socket.leave(r);
        socket.join("chat:" + id);
        ack({ ok: true });
      } catch {
        ack({ error: "Söhbətə giriş yoxdur." });
      }
    });
    socket.on("typing", async (id, ack = () => {}) => {
      if (Date.now() - socket.data.lastTyping < 1800) return;
      socket.data.lastTyping = Date.now();
      try {
        const a = await recheck(socket),
          row = await conversation(a, id);
        if (
          a.kind === "operator" &&
          (row.status !== "active" || row.assigned_to !== a.id)
        )
          return;
        socket.to("chat:" + id).emit("typing", {
          id,
          kind: a.kind,
          name: a.kind === "operator" ? a.name : "",
        });
        ack({ ok: true });
      } catch {
        ack({ error: "Giriş yoxdur." });
      }
    });
  });
  const check = setInterval(() => {
    for (const s of io.sockets.sockets.values()) recheck(s).catch(() => {});
  }, 30000);
  check.unref();
  // PostgreSQL NOTIFY fans invalidations out to every Node process. Messages stay in DB.
  let listener,
    stopped = false,
    retry;
  const receive = async (msg) => {
    try {
      const event = JSON.parse(msg.payload);
      if (!event.id) return;
      const room = "chat:" + event.id;
      for (const socket of await io.in(room).fetchSockets()) {
        try {
          const actor = await recheck(socket);
          await conversation(actor, event.id);
          socket.emit("changed", event);
        } catch {
          socket.leave(room);
        }
      }
      io.to("support:queue").emit("queue-changed", event);
    } catch {}
  };
  async function listen() {
    if (stopped) return;
    const client = new pg.Client({ connectionString: config.database });
    listener = client;
    client.on("notification", receive);
    client.on("error", () => {
      client.end().catch(() => {});
      if (!stopped) {
        clearTimeout(retry);
        retry = setTimeout(listen, 2000);
        retry.unref();
      }
    });
    try {
      await client.connect();
      await client.query("LISTEN digione_support");
    } catch {
      client.end().catch(() => {});
      if (!stopped) {
        retry = setTimeout(listen, 2000);
        retry.unref();
      }
    }
  }
  await listen();
  return {
    io,
    close: async () => {
      stopped = true;
      clearInterval(check);
      clearTimeout(retry);
      await listener?.end().catch(() => {});
      await new Promise((resolve) => io.close(resolve));
    },
  };
}
