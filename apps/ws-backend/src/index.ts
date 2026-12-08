import { WebSocketServer, WebSocket } from "ws";
import { createServer } from "http";
import jwt from "jsonwebtoken";
import { SECRET } from "@repo/common/config";
import { prismaClient } from "@repo/db";

const PORT = (process.env.PORT as unknown as number) || 8080;
const METRICS_PORT = (process.env.METRICS_PORT as unknown as number) || 8081;

// Metrics collection
const metrics = {
  connectedClients: 0,
  messagesPerSecond: 0,
  broadcastLatencies: [] as number[],
  totalMessages: 0,
  lastSecondMessages: 0,
};

// Start metrics HTTP server
const metricsServer = createServer((req, res) => {
  if (req.url === '/metrics' && req.method === 'GET') {
    const now = Date.now();
    const avgLatency = metrics.broadcastLatencies.length > 0
      ? metrics.broadcastLatencies.reduce((a, b) => a + b, 0) / metrics.broadcastLatencies.length
      : 0;

    const output = [
      `ws_connected_clients ${metrics.connectedClients}`,
      `ws_messages_per_second ${metrics.messagesPerSecond}`,
      `ws_avg_broadcast_latency_ms ${avgLatency.toFixed(2)}`,
      `ws_total_messages ${metrics.totalMessages}`,
      `ws_unsaved_rooms ${unsavedRooms.size}`,
    ].join('\n');

    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(output);
    return;
  }
  res.writeHead(404);
  res.end('Not Found');
});

metricsServer.listen(METRICS_PORT, () => {
  console.log(`Metrics server listening on http://localhost:${METRICS_PORT}/metrics`);
});

// Reset messages per second counter every second
setInterval(() => {
  metrics.messagesPerSecond = metrics.lastSecondMessages;
  metrics.lastSecondMessages = 0;
}, 1000);

// JWT is verified at the HTTP upgrade itself — a connection with a missing or
// bad token never becomes a WebSocket at all (task 6: "never joins a room").
const wss = new WebSocketServer({
  port: PORT,
  verifyClient: (info, callback) => {
    const params = new URLSearchParams((info.req.url ?? "").split("?")[1] ?? "");
    const token = params.get("token");
    if (!token) {
      callback(false, 401, "Missing token");
      return;
    }
    try {
      const decoded = jwt.verify(token, SECRET) as any;
      if (typeof decoded === "string" || !decoded.userId) {
        callback(false, 401, "Invalid token");
        return;
      }
      callback(true);
    } catch {
      callback(false, 401, "Invalid token");
    }
  },
});

// ── Per-room roles ─────────────────────────────────────────────
// owner  = Room.adminId in the DB (always wins, even over token role)
// editor = default for any authenticated token
// viewer = token carries role:"viewer" — cannot create/update/delete
type Role = "owner" | "editor" | "viewer";
const VALID_ROLES: Role[] = ["owner", "editor", "viewer"];

type User = {
  userId: string;
  rooms: number[]; // rooms this user has joined
  roles: Map<number, Role>; // per-room role, resolved at join-room
  ws: WebSocket;
};

const Users: User[] = [];

// ── Per-room sequence + bounded replay log (Figma-style sync) ──────────────
// Every broadcast gets a per-room seq and is kept in a bounded log. Joining or
// reconnecting clients replay from their last seq, or fall back to a DB
// snapshot plus the unpersisted tail.
// Per-shape versioning for conflict resolution (last-write-wins).
type RoomState = {
  seq: number; // last assigned sequence number (contiguous, assigned in broadcast())
  persistedSeq: number; // last seq known to be durably written
  firstSeq: number; // oldest seq still in the log
  log: Map<number, string>; // seq -> raw JSON payload
  versions: Map<string, number>; // shapeId -> version
  adminId: number | null; // Room.adminId from the DB — the real owner
};

const LOG_MAX = 1000;
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 200;
const rooms = new Map<number, RoomState>();
// Rooms with failed persistence — flagged for manual inspection / recovery
const unsavedRooms = new Set<number>();

function room(roomId: number): RoomState {
  let r = rooms.get(roomId);
  if (!r) {
    r = { seq: 0, persistedSeq: 0, firstSeq: 1, log: new Map(), versions: new Map(), adminId: null };
    rooms.set(roomId, r);
  }
  return r;
}

// Retry helper with exponential backoff
async function withRetry(fn: () => Promise<unknown>, retries = MAX_RETRIES, baseMs = RETRY_BASE_MS) {
  try {
    return await fn();
  } catch (e) {
    if (retries <= 0) throw e;
    await new Promise(r => setTimeout(r, baseMs));
    return withRetry(fn, retries - 1, baseMs * 2);
  }
}

// Mark room as having unsaved data for monitoring / recovery
function flagUnsaved(roomId: number) {
  unsavedRooms.add(roomId);
}
function clearUnsaved(roomId: number) {
  unsavedRooms.delete(roomId);
}
function isUnsaved(roomId: number) {
  return unsavedRooms.has(roomId);
}

function broadcast(roomId: number, payload: object): number {
  const r = room(roomId);
  const seq = ++r.seq;
  const json = JSON.stringify({ ...payload, seq });
  r.log.set(seq, json);
  if (r.log.size > LOG_MAX) {
    r.log.delete(r.firstSeq);
    r.firstSeq++;
  }
  for (const u of Users) {
    if (u.rooms.includes(roomId) && u.ws.readyState === WebSocket.OPEN) {
      u.ws.send(json);
    }
  }
  return seq;
}

// shortcut: if >LOG_MAX ops are broadcast while a client is joining and the
// log gets trimmed past persistedSeq, replay is incomplete for that client.
// when to upgrade: fall back to snapshot when firstSeq > persistedSeq + 1.
function markPersisted(roomId: number, seq: number) {
  const r = rooms.get(roomId);
  if (r && seq > r.persistedSeq) r.persistedSeq = seq;
}

// Viewers cannot send write messages
function canWrite(user: User, roomId: number): boolean {
  return user.roles.get(roomId) !== "viewer";
}

function rejectWrite(ws: WebSocket, roomId: number) {
  ws.send(JSON.stringify({ type: "error", code: "forbidden", roomId, message: "viewers cannot modify shapes" }));
}

function safeParse(raw: any): any | null {
  try {
    if (typeof raw === "string") return JSON.parse(raw);
    if (Buffer.isBuffer(raw)) return JSON.parse(raw.toString());
    if (raw instanceof ArrayBuffer) return JSON.parse(Buffer.from(raw).toString());
    return null;
  } catch {
    return null;
  }
}

wss.on("connection", async (ws, req) => {
  console.log("[WS Server] New connection from:", req.headers.origin);
  const url = req.url ?? "";
  const token = new URLSearchParams(url.split("?")[1] ?? "").get("token");
  if (!token) {
    console.log("[WS Server] No token, closing");
    ws.close(1008, "Missing token");
    return;
  }

  let userId: string;
  let tokenRole: Role = "editor";
  try {
    const decoded = jwt.verify(token, SECRET) as any;
    if (typeof decoded === "string" || !decoded.userId) {
      console.log("[WS Server] Invalid token payload");
      ws.close(1008, "Invalid token");
      return;
    }
    userId = String(decoded.userId);
    tokenRole = VALID_ROLES.includes(decoded.role) ? decoded.role : "editor";
    console.log("[WS Server] Authenticated user:", userId, "token role:", tokenRole);
  } catch (e) {
    console.log("[WS Server] Token verify failed:", e);
    ws.close(1008, "Invalid token");
    return;
  }

  Users.push({ userId, rooms: [], roles: new Map(), ws });
  console.log("[WS Server] User added, total users:", Users.length);

  ws.on("message", async (raw) => {
    const parsed = safeParse(raw);
    if (!parsed || typeof parsed.type !== "string") return;

    const user = Users.find((u) => u.ws === ws);
    if (!user) return;

    switch (parsed.type) {
      case "get-room-id": {
        if (typeof parsed.slug !== "string") return;
        const roomRow = await prismaClient.room.findUnique({ where: { slug: parsed.slug } });
        if (!roomRow) {
          ws.send(JSON.stringify({ type: "room-not-found", slug: parsed.slug }));
          return;
        }
        ws.send(JSON.stringify({ type: "room-id", slug: parsed.slug, roomId: roomRow.id }));
        return;
      }

      // Join = sync + role resolution. Client sends its last known seq (`since`):
      // if the replay log covers the gap we resend only what's missing; otherwise
      // (fresh join, first visit, or server restart) we send a DB snapshot plus
      // the unpersisted tail, then sync-done so the client can flush its outbox.
      case "join-room": {
        const roomId = Number(parsed.roomId);
        if (!Number.isFinite(roomId)) return;
        if (!user.rooms.includes(roomId)) user.rooms.push(roomId);

        const r = room(roomId);
        // Resolve role: DB adminId is the true owner and beats the token role;
        // a token claiming "owner" without being the admin is downgraded.
        if (r.adminId === null) {
          try {
            const row = await prismaClient.room.findUnique({ where: { id: roomId }, select: { adminId: true } });
            r.adminId = row?.adminId ?? null;
          } catch {
            // DB unavailable — fall back to the token role
          }
        }
        user.roles.set(
          roomId,
          String(r.adminId) === user.userId ? "owner" : tokenRole === "owner" ? "editor" : tokenRole
        );

        const since = Number(parsed.since);
        const logCoversSince =
          r.log.size === 0 ? since >= r.seq : r.firstSeq <= since + 1 && since <= r.seq;

        if (Number.isFinite(since) && since > 0 && logCoversSince) {
          for (const [s, json] of r.log) {
            if (s > since) user.ws.send(json);
          }
          user.ws.send(JSON.stringify({ type: "sync-done", roomId, seq: r.seq }));
          return;
        }

        prismaClient.chat
          .findMany({ where: { roomId }, take: 2000 })
          .then((chats) => {
            if (user.ws.readyState !== WebSocket.OPEN || !user.rooms.includes(roomId)) return;
            user.ws.send(
              JSON.stringify({
                type: "snapshot",
                roomId,
                seq: r.persistedSeq,
                shapes: chats.map((c) => JSON.parse(c.message)),
              })
            );
            for (const [s, json] of r.log) {
              if (s > r.persistedSeq) user.ws.send(json);
            }
            user.ws.send(JSON.stringify({ type: "sync-done", roomId, seq: r.seq }));
          })
          .catch((err) => console.error(`snapshot load failed for room ${roomId}:`, err));
        return;
      }

      case "leave-room": {
        const roomId = Number(parsed.roomId);
        if (!Number.isFinite(roomId)) return;
        user.rooms = user.rooms.filter((r) => r !== roomId);
        return;
      }

      // Broadcast first (UI friendliness — no DB in the critical path), then
      // persist asynchronously with retries. Each persist is one atomic
      // statement: all rows or none. Viewers are rejected before broadcasting.
      case "create": {
        const roomId = Number(parsed.roomId);
        if (!Number.isFinite(roomId)) return;
        if (!canWrite(user, roomId)) { rejectWrite(ws, roomId); return; }
        const message = parsed.message;
        if (!Array.isArray(message)) return;
        const valid = message.filter(
          (m: any) => m && typeof m.id === "string" && m.shape && typeof m.shape.type === "string"
        );
        if (!valid.length) return;
        const r = room(roomId);
        for (const m of valid) {
          r.versions.set(m.id, 1);
        }
        const seq = broadcast(roomId, { type: "create", roomId, message: valid });
        try {
          await withRetry(() =>
            prismaClient.chat.createMany({
              data: valid.map((m: any) => ({
                shapeId: m.id,
                roomId,
                adminId: Number(userId),
                message: JSON.stringify(m.shape),
                version: 1,
              })),
              skipDuplicates: true,
            })
          );
          markPersisted(roomId, seq);
          clearUnsaved(roomId);
        } catch (err) {
          console.error(`create persist failed for room ${roomId} after retries:`, err);
          flagUnsaved(roomId);
        }
        return;
      }

      case "update": {
        const roomId = Number(parsed.roomId);
        if (!Number.isFinite(roomId)) return;
        if (!canWrite(user, roomId)) { rejectWrite(ws, roomId); return; }
        const message = parsed.message;
        if (!Array.isArray(message)) return;
        const valid = message.filter((m: any) => m && typeof m.id === "string" && m.shape);
        if (!valid.length) return;
        const r = room(roomId);
        const filtered = valid.filter((m: any) => {
          const currentVersion = r.versions.get(m.id) ?? 0;
          if (currentVersion === -1) return false; // deleted
          return true; // last write wins
        });
        if (!filtered.length) return;
        for (const m of filtered) {
          const newVersion = (r.versions.get(m.id) ?? 0) + 1;
          r.versions.set(m.id, newVersion);
        }
        const seq = broadcast(roomId, { type: "update", roomId, message: filtered });
        try {
          await withRetry(() =>
            prismaClient.$transaction(
              filtered.map((m: any) =>
                prismaClient.chat.upsert({
                  where: { shapeId: m.id },
                  update: {
                    message: JSON.stringify(m.shape),
                    version: { increment: 1 },
                  },
                  create: {
                    shapeId: m.id,
                    roomId,
                    adminId: Number(userId),
                    message: JSON.stringify(m.shape),
                    version: 1,
                  },
                })
              )
            )
          );
          markPersisted(roomId, seq);
          clearUnsaved(roomId);
        } catch (err) {
          console.error(`update persist failed for room ${roomId} (rolled back):`, err);
          flagUnsaved(roomId);
        }
        return;
      }

      case "delete": {
        const roomId = Number(parsed.roomId);
        if (!Number.isFinite(roomId)) return;
        if (!canWrite(user, roomId)) { rejectWrite(ws, roomId); return; }
        const message = parsed.message;
        if (!Array.isArray(message)) return;
        const ids = message.filter((m: any) => m && typeof m.id === "string").map((m: any) => m.id);
        if (!ids.length) return;
        const r = room(roomId);
        for (const id of ids) {
          r.versions.set(id, -1);
        }
        const seq = broadcast(roomId, { type: "delete", roomId, message: ids.map((id) => ({ id })) });
        try {
          await withRetry(() =>
            prismaClient.chat.deleteMany({ where: { shapeId: { in: ids } } })
          );
          markPersisted(roomId, seq);
          clearUnsaved(roomId);
        } catch (err) {
          console.error(`delete persist failed for room ${roomId} (nothing deleted):`, err);
          flagUnsaved(roomId);
        }
        return;
      }
    }
  });

  ws.on("close", () => {
    const idx = Users.findIndex((u) => u.ws === ws);
    if (idx !== -1) Users.splice(idx, 1);
  });
});

console.log(`WebSocket server listening on ws://localhost:${PORT}`);
