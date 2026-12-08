#!/usr/bin/env node
/**
 * Conflict-rule verification (step 3):
 *  Test A — two clients move the same shape → both converge on the last write.
 *  Test B — a client moves a shape that was just deleted → the move is ignored
 *           (no client re-renders it, the DB row stays deleted).
 *
 * Run:  node scripts/test-conflicts.mjs   (server must be running on :8080)
 */
import { WebSocket } from 'ws';
import crypto from 'crypto';
import pg from 'pg';
import fs from 'fs';

const WS_URL = 'ws://localhost:8080';
const SECRET = '12345';
const ROOM_ID = 1;
const SHAPE_ID = `conflict-${crypto.randomBytes(4).toString('hex')}`;

const env = fs.readFileSync('apps/ws-backend/.env', 'utf8');
const DATABASE_URL = env.match(/DATABASE_URL="([^"]+)"/)?.[1];

function token(userId) {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ userId, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  return `${h}.${p}.${crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(userId, onMsg) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}?token=${token(userId)}`);
    const t = setTimeout(() => reject(new Error('connect timeout')), 5000);
    ws.on('open', () => {
      clearTimeout(t);
      ws.send(JSON.stringify({ type: 'join-room', roomId: ROOM_ID }));
      resolve(ws);
    });
    ws.on('error', (e) => { clearTimeout(t); reject(e); });
    ws.on('message', (d) => { try { onMsg(JSON.parse(d.toString())); } catch {} });
  });
}
const rect = (x) => ({ type: 'rect', x, y: 0, width: 10, height: 10 });
const send = (ws, msg) => ws.send(JSON.stringify(msg));

async function dbRow() {
  const c = new pg.Client({ connectionString: DATABASE_URL });
  await c.connect();
  const r = await c.query('SELECT "shapeId", version FROM "Chat" WHERE "shapeId" = $1', [SHAPE_ID]);
  await c.end();
  return r.rows[0] ?? null;
}

async function main() {
  const shapeOf = { A: null, B: null }; // last update/create shape seen per client
  let sawDelete = false, staleUpdateBroadcast = false;
  let sawCreate = false;

  const onMsgA = (m) => {
    if (m.type === 'create' && m.message?.some((s) => s.id === SHAPE_ID)) sawCreate = true;
    if (m.type === 'update' && m.message?.some((s) => s.id === SHAPE_ID)) shapeOf.A = m.message.find((s) => s.id === SHAPE_ID).shape;
    if (m.type === 'delete' && m.message?.some((s) => s.id === SHAPE_ID)) sawDelete = true;
  };
  const onMsgB = (m) => {
    if (m.type === 'update' && m.message?.some((s) => s.id === SHAPE_ID)) {
      if (sawDelete) staleUpdateBroadcast = true; // must never happen
      shapeOf.B = m.message.find((s) => s.id === SHAPE_ID).shape;
    }
    if (m.type === 'delete' && m.message?.some((s) => s.id === SHAPE_ID)) sawDelete = true;
  };

  const a = await connect(1, onMsgA);
  const b = await connect(2, onMsgB);
  await sleep(500);

  // ── setup: A creates the shape ──
  send(a, { type: 'create', roomId: ROOM_ID, message: [{ id: SHAPE_ID, shape: rect(0) }] });
  await sleep(1000);
  if (!sawCreate) { console.error('❌ create was not broadcast'); process.exit(1); }

  // ── Test A: both clients move the same shape ──
  send(a, { type: 'update', roomId: ROOM_ID, message: [{ id: SHAPE_ID, shape: rect(100) }] });
  await sleep(800);
  send(b, { type: 'update', roomId: ROOM_ID, message: [{ id: SHAPE_ID, shape: rect(200) }] });
  await sleep(1500);

  const rowA = await dbRow();
  const aX = shapeOf.A?.x, bX = shapeOf.B?.x;
  console.log(`Test A — client A saw x=${aX}, client B saw x=${bX}, DB row: ${rowA ? `version=${rowA.version}` : 'missing'}`);
  const testAPass = aX === 200 && bX === 200 && rowA && JSON.parse(JSON.stringify(rowA)) !== null;
  console.log(testAPass ? '✅ Test A passed: last write (x=200) won everywhere' : '❌ Test A FAILED');

  // ── Test B: move after delete is ignored ──
  send(a, { type: 'delete', roomId: ROOM_ID, message: [{ id: SHAPE_ID }] });
  await sleep(1000);
  send(b, { type: 'update', roomId: ROOM_ID, message: [{ id: SHAPE_ID, shape: rect(999) }] }); // stale move
  await sleep(1500);

  const rowB = await dbRow();
  console.log(`Test B — after delete + stale move: DB row: ${rowB ? 'STILL EXISTS (bad)' : 'gone (correct)'}, stale update broadcast: ${staleUpdateBroadcast ? 'YES (bad)' : 'no (correct)'}`);
  const testBPass = !rowB && !staleUpdateBroadcast;
  console.log(testBPass ? '✅ Test B passed: delete is final, stale move ignored' : '❌ Test B FAILED');

  a.close(); b.close();
  console.log(testAPass && testBPass ? '\n🎉 All conflict-rule tests passed' : '\n💥 Some tests failed');
  process.exit(testAPass && testBPass ? 0 : 1);
}

main().catch((e) => { console.error('failed:', e.message); process.exit(1); });
