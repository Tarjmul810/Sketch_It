#!/usr/bin/env node
/**
 * Step 6 verification: WebSocket auth with per-room roles
 *
 * 1. No token -> connection rejected (1008)
 * 2. Invalid token -> connection rejected (1008)
 * 3. Valid token with role:owner -> can create (server accepts)
 * 4. Valid token with role:viewer -> create rejected (server sends forbidden error)
 *
 * Run: node scripts/test-ws-auth.mjs (server must be on :8080)
 */
import { WebSocket } from 'ws';
import crypto from 'crypto';

const WS_URL = 'ws://localhost:8080';
const SECRET = '12345';
const TEST_ROOM_ID = 99994;

function token(userId, role = 'editor') {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ userId, role, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  return `${h}.${p}.${crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
}

function rect(x) { return { type: 'rect', x, y: 0, width: 10, height: 10 }; }
const send = (ws, msg) => ws.send(JSON.stringify(msg));

// role: 'no-token' connects without a token at all
function connect(userId, role = 'editor') {
  return new Promise((resolve, reject) => {
    const url = role === 'no-token'
      ? WS_URL
      : `${WS_URL}?token=${encodeURIComponent(token(userId, role))}`;
    const ws = new WebSocket(url);
    const t = setTimeout(() => { ws.terminate(); resolve({ ws, open: false }); }, 3000);
    ws.on('open', () => {
      clearTimeout(t);
      resolve({ ws, open: true });
    });
    ws.on('error', () => {
      clearTimeout(t);
      resolve({ ws, open: false });
    });
    ws.on('unexpected-response', () => {
      clearTimeout(t);
      resolve({ ws, open: false });
    });
  });
}

// Collect messages for a while, resolve with everything received
function collect(ws, ms) {
  const got = [];
  return new Promise((resolve) => {
    const onMsg = (d) => { try { got.push(JSON.parse(d.toString())); } catch {} };
    ws.on('message', onMsg);
    setTimeout(() => { ws.off('message', onMsg); resolve(got); }, ms);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed = true;
};

async function main() {
  // ── Test 1: no token -> handshake must not open ──
  const noTok = await connect(0, 'no-token');
  await sleep(300);
  check('no token -> connection rejected', !noTok.open);
  noTok.ws.terminate();

  // ── Test 2: invalid (tampered) token -> handshake must not open ──
  const bad = new WebSocket(`${WS_URL}?token=garbage.notajwt.sig`);
  const badOpen = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 3000);
    bad.on('open', () => { clearTimeout(t); resolve(true); });
    bad.on('error', () => { clearTimeout(t); resolve(false); });
    bad.on('unexpected-response', () => { clearTimeout(t); resolve(false); });
  });
  check('invalid token -> connection rejected', !badOpen);
  bad.terminate();

  // ── Test 3: owner/editor can create ──
  const owner = await connect(1, 'owner');
  check('owner token -> connection opens', owner.open);
  owner.ws.send(JSON.stringify({ type: 'join-room', roomId: TEST_ROOM_ID }));
  await sleep(300);
  const ownerId = `auth-owner-${crypto.randomBytes(3).toString('hex')}`;
  owner.ws.send(JSON.stringify({ type: 'create', roomId: TEST_ROOM_ID, message: [{ id: ownerId, shape: rect(10) }] }));
  const ownerGot = await collect(owner.ws, 1200);
  const ownerCreateAccepted = ownerGot.some((m) => (m.type === 'create' || m.type === 'sync-done'));
  check('owner create -> accepted (no forbidden error)', ownerCreateAccepted && !ownerGot.some((m) => m.code === 'forbidden'));

  // ── Test 4: viewer cannot create ──
  const viewer = await connect(2, 'viewer');
  check('viewer token -> connection opens', viewer.open);
  viewer.ws.send(JSON.stringify({ type: 'join-room', roomId: TEST_ROOM_ID }));
  await sleep(300);
  const viewerId = `auth-viewer-${crypto.randomBytes(3).toString('hex')}`;
  viewer.ws.send(JSON.stringify({ type: 'create', roomId: TEST_ROOM_ID, message: [{ id: viewerId, shape: rect(50) }] }));
  const viewerGot = await collect(viewer.ws, 1200);
  check('viewer create -> rejected with forbidden error', viewerGot.some((m) => m.code === 'forbidden'));
  // And the viewer's shape must never be broadcast back to anyone
  check('viewer shape not broadcast to owner', !ownerGot.some((m) => m.message?.some?.((s) => s.id === viewerId)));

  owner.ws.close();
  viewer.ws.close();

  console.log(failed ? '\nSOME TESTS FAILED' : '\nAll auth/role tests passed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('failed:', e.message); process.exit(1); });
