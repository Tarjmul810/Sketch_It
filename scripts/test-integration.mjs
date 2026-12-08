#!/usr/bin/env node
/**
 * Integration test (step 7): Two clients, draw + broadcast, reconnect/resync.
 *
 * Self-contained: starts its own WS server on a scratch port with an in-memory
 * stub for Prisma, so it runs anywhere (CI included) with zero DB.
 *
 * Run: node scripts/test-integration.mjs
 */
import { spawn } from 'child_process';
import { WebSocket } from 'ws';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 8123; // scratch port, doesn't clash with a dev server on 8080
const WS_URL = `ws://localhost:${PORT}`;
const SECRET = '12345';
const TEST_ROOM_ID = 1;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function token(userId) {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ userId, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  return `${h}.${p}.${crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
}

function rect(x) { return { type: 'rect', x, y: 0, width: 10, height: 10 }; }
const send = (ws, msg) => ws.send(JSON.stringify(msg));

// ── Minimal in-memory Prisma stub so the server can boot without a DB ──
// Supports exactly what index.ts calls: room.findUnique, chat.findMany,
// chat.createMany, chat.upsert, chat.deleteMany, $transaction.
const STUB_PATH = path.join(__dirname, 'prisma-stub.mjs');
function writePrismaStub() {
  fs.writeFileSync(STUB_PATH, `
// In-memory Prisma stub for integration tests — no DB required.
const chat = {
  rows: new Map(),
  async findMany({ where }) {
    const out = [];
    for (const [id, row] of chat.rows) {
      if (row.roomId === where.roomId) out.push(row);
    }
    return out.slice(0, 2000);
  },
  async createMany({ data }) {
    for (const d of data) chat.rows.set(d.shapeId, d);
    return { count: data.length };
  },
  async upsert(args) {
    const existing = chat.rows.get(args.where.shapeId);
    if (existing) {
      existing.message = args.update.message;
      existing.version = (existing.version ?? 1) + 1;
    } else {
      chat.rows.set(args.where.shapeId, { ...args.create, id: chat.rows.size + 1 });
    }
    return existing ?? null;
  },
  async deleteMany({ where }) {
    let n = 0;
    for (const id of where.shapeId.in) {
      if (chat.rows.delete(id)) n++;
    }
    return { count: n };
  },
};

const room = {
  rows: new Map([[1, { id: 1, slug: 'test', adminId: 1 }]]),
  async findUnique(args) {
    if (args.where.slug !== undefined) {
      for (const r of room.rows.values()) if (r.slug === args.where.slug) return r;
      return null;
    }
    return room.rows.get(args.where.id) ?? null;
  },
};

export const prismaClient = {
  chat,
  room,
  async $transaction(ops) { return Promise.all(ops); },
};
`);
}

// ── Server wrapper: injects the stub in place of @repo/db ──
const SERVER_PATH = path.join(__dirname, 'server-under-test.mjs');
function writeServerWrapper() {
  const src = fs.readFileSync(path.join(ROOT, 'apps/ws-backend/src/index.ts'), 'utf8');
  // Rewrite @repo/db import to the stub, hardcode the port
  const patched = src
    .replace(/import \{ prismaClient \} from "@repo\/db";/, `import { prismaClient } from "${STUB_PATH.replace(/\\/g, '/')}";`)
    .replace(/const PORT = \(process\.env\.PORT as unknown as number\) \|\| 8080;/, `const PORT = ${PORT};`);
  fs.writeFileSync(SERVER_PATH, patched);
}

async function startServer() {
  writePrismaStub();
  writeServerWrapper();
  // tsx compiles the TS on the fly; the wrapper is .mjs with imports — use tsx anyway
  const proc = spawn('npx', ['tsx', SERVER_PATH], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: true,
  });
  let ready = false;
  proc.stdout.on('data', (d) => {
    if (String(d).includes(`listening on ws://localhost:${PORT}`)) ready = true;
  });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  // Wait until ready (max 15s)
  for (let i = 0; i < 30 && !ready; i++) await sleep(500);
  if (!ready) { proc.kill(); throw new Error('server did not start'); }
  return proc;
}

function connect(userId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token(userId))}`);
    const msgs = [];
    const t = setTimeout(() => reject(new Error('connect timeout')), 5000);
    ws.on('open', () => {
      clearTimeout(t);
      resolve({
        ws,
        send: (m) => send(ws, m),
        next: (ms = 1500) => new Promise((res) => {
          const got = [];
          const onMsg = (d) => { try { got.push(JSON.parse(d.toString())); } catch {} };
          ws.on('message', onMsg);
          setTimeout(() => { ws.off('message', onMsg); res(got); }, ms);
        }),
        close: () => ws.close(),
      });
    });
    ws.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

let failed = false;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed = true;
};

async function main() {
  console.log('Starting server on scratch port', PORT, '...');
  const server = await startServer();
  console.log('Server up.');

  try {
    // ── Part 1: A draws, B receives ──
    const a = await connect(1);
    const b = await connect(2);
    await sleep(300);

    const shapeId = `int-${crypto.randomBytes(3).toString('hex')}`;
    a.send({ type: 'create', roomId: TEST_ROOM_ID, message: [{ id: shapeId, shape: rect(10) }] });
    const bGot = await b.next(2000);
    check('A draws -> B receives the create broadcast', bGot.some((m) => m.type === 'create' && m.message?.some?.((s) => s.id === shapeId)));
    check('broadcast carries a seq number', bGot.some((m) => typeof m.seq === 'number' && m.seq > 0));

    // ── Part 2: reconnect scenario (step 4) ──
    // B notes the seq it saw, drops, A draws twice more, B rejoins with its seq.
    const bSeq = Math.max(...bGot.filter((m) => typeof m.seq === 'number').map((m) => m.seq), 0);
    b.close();
    await sleep(300);

    const id2 = `int-${crypto.randomBytes(3).toString('hex')}`;
    const id3 = `int-${crypto.randomBytes(3).toString('hex')}`;
    a.send({ type: 'create', roomId: TEST_ROOM_ID, message: [{ id: id2, shape: rect(20) }] });
    await sleep(200);
    a.send({ type: 'create', roomId: TEST_ROOM_ID, message: [{ id: id3, shape: rect(30) }] });
    await sleep(600);

    const b2 = await connect(2);
    b2.send({ type: 'join-room', roomId: TEST_ROOM_ID, since: bSeq });
    const b2Got = await b2.next(2000);
    const replayedIds = b2Got.flatMap((m) => (m.message ?? []).map((s) => s.id));
    check('B rejoins with old seq -> receives missed ops', replayedIds.includes(id2) && replayedIds.includes(id3));
    check('replayed ops do not include the shape B already saw', !replayedIds.includes(shapeId));
    check('resync ends with sync-done', b2Got.some((m) => m.type === 'sync-done'));

    a.close();
    b2.close();
  } finally {
    server.kill();
  }

  console.log(failed ? '\nSOME TESTS FAILED' : '\nAll integration tests passed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('failed:', e.message); process.exit(1); });
