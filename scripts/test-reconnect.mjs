#!/usr/bin/env node
/**
 * Reconnect & resync verification (step 4):
 *  1. Client A joins, creates shapes, remembers the seq it saw.
 *  2. Kill A. Client B makes a change.
 *  3. A reconnects with its old seq → server replays ONLY B's missed op
 *     (not the whole log). A catches up, no refresh.
 *
 * Run:  node scripts/test-reconnect.mjs  (server must be on :8080)
 */
import { WebSocket } from 'ws';
import crypto from 'crypto';
import pg from 'pg';
import fs from 'fs';

const WS_URL = 'ws://localhost:8080';
const SECRET = '12345';
const TEST_ROOM_ID = 99999;

const env = fs.readFileSync('apps/ws-backend/.env', 'utf8');
const DATABASE_URL = env.match(/DATABASE_URL="([^"]+)"/)?.[1];

function token(userId) {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ userId, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  return `${h}.${p}.${crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(userId, onMsg, since = 0) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}?token=${token(userId)}`);
    const t = setTimeout(() => reject(new Error('connect timeout')), 5000);
    ws.on('open', () => {
      clearTimeout(t);
      ws.send(JSON.stringify({ type: 'join-room', roomId: TEST_ROOM_ID, since }));
      resolve(ws);
    });
    ws.on('error', (e) => { clearTimeout(t); reject(e); });
    ws.on('message', (d) => { try { onMsg(JSON.parse(d.toString())); } catch {} });
  });
}
const rect = (x) => ({ type: 'rect', x, y: 0, width: 10, height: 10 });
const send = (ws, msg) => ws.send(JSON.stringify(msg));

// The Chat.roomId FK needs a Room row — create it if missing (server-side
// persist would otherwise fail with "create persist failed" in its console).
async function ensureTestRoom() {
  const c = new pg.Client({ connectionString: DATABASE_URL });
  await c.connect();
  // B connects as userId=2 — Chat.adminId FK needs both users to exist
  await c.query(
    `INSERT INTO "User" (id, email, password, name) VALUES
       (1, 'bench@test.local', 'x', 'bench'),
       (2, 'bench2@test.local', 'x', 'bench2')
     ON CONFLICT (id) DO NOTHING`
  );
  await c.query(
    `INSERT INTO "Room" (id, slug, "adminId") VALUES ($1, 'reconnect-test', 1)
     ON CONFLICT (id) DO NOTHING`,
    [TEST_ROOM_ID]
  );
  // Clean slate for this run's assertions
  await c.query('DELETE FROM "Chat" WHERE "roomId" = $1', [TEST_ROOM_ID]);
  await c.end();
}

async function dbCount() {
  const c = new pg.Client({ connectionString: DATABASE_URL });
  await c.connect();
  const r = await c.query('SELECT count(*)::int AS n FROM "Chat" WHERE "roomId" = $1', [TEST_ROOM_ID]);
  await c.end();
  return r.rows[0].n;
}

// Persistence is async on the server — poll until the count is reached.
async function waitDbCount(expected) {
  for (let i = 0; i < 25; i++) {
    const n = await dbCount();
    if (n >= expected) return n;
    await sleep(200);
  }
  return dbCount();
}

async function main() {
  await ensureTestRoom();
  console.log('Test room ready (DB rows cleared).');

  let lastSeqA = 0;

  const a = await connect(1, (m) => {
    if (typeof m.seq === 'number' && m.seq > 0) lastSeqA = m.seq;
  });
  await sleep(300);

  // A creates two shapes
  const id1 = `recon-${crypto.randomBytes(4).toString('hex')}`;
  const id2 = `recon-${crypto.randomBytes(4).toString('hex')}`;
  send(a, { type: 'create', roomId: TEST_ROOM_ID, message: [{ id: id1, shape: rect(10) }, { id: id2, shape: rect(20) }] });
  const afterA = await waitDbCount(2);
  console.log(`[A] created 2 shapes, seq=${lastSeqA}, DB rows=${afterA}`);
  if (afterA < 2) { console.error('❌ A\'s shapes never persisted (check server console for FK/persist errors)'); process.exit(1); }

  // Kill A
  console.log('--- killing A ---');
  a.close();
  await sleep(500);

  // B makes a change while A is dead
  const b = await connect(2, () => {});
  await sleep(300);
  const id3 = `recon-${crypto.randomBytes(4).toString('hex')}`;
  send(b, { type: 'create', roomId: TEST_ROOM_ID, message: [{ id: id3, shape: rect(30) }] });
  const afterB = await waitDbCount(3);
  b.close();
  console.log(`[B] created 1 shape while A was dead, DB rows=${afterB}`);
  if (afterB < 3) { console.error('❌ B\'s shape never persisted'); process.exit(1); }

  // A reconnects with the seq it remembered → must receive ONLY B's op
  console.log(`--- A reconnects with since=${lastSeqA} ---`);
  const replayed = [];
  let syncDone = false;
  const recon = await connect(1, (m) => {
    if (m.type === 'create' || m.type === 'update' || m.type === 'delete') {
      replayed.push({ seq: m.seq, type: m.type, ids: m.message?.map((s) => s.id) });
    }
    if (m.type === 'sync-done') syncDone = true;
    if (m.type === 'snapshot') replayed.push({ type: 'SNAPSHOT(unexpected)', shapes: m.shapes?.length });
  }, lastSeqA);
  await sleep(2000);
  recon.close();

  // Assertions
  const count = await dbCount();
  const onlyMissedOp =
    replayed.length === 1 &&
    replayed[0].type === 'create' &&
    replayed[0].ids?.includes(id3);

  console.log(`DB rows: ${count} (expected 3)`);
  console.log(`Replayed ops to A: ${JSON.stringify(replayed)}`);
  console.log(`sync-done received: ${syncDone}`);

  const pass = count === 3 && onlyMissedOp && syncDone;
  console.log(pass
    ? '\n🎉 Reconnect/resync passed: A caught up with ONLY the missed op, no refresh'
    : '\n💥 Reconnect FAILED');
  process.exit(pass ? 0 : 1);
}

main().catch((e) => { console.error('failed:', e.message); process.exit(1); });
