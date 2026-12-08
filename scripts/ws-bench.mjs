#!/usr/bin/env node
/**
 * WebSocket broadcast-latency benchmark.
 *
 *   node scripts/ws-bench.mjs            # run against the running server (current code)
 *   OUT=results/current.json node scripts/ws-bench.mjs   # also save JSON results
 *
 * 20 clients join room 1; client 1 sends 500 updates; we record the arrival time
 * of every broadcast at every client (first arrival per message per client).
 */
import { WebSocket } from 'ws';
import crypto from 'crypto';
import fs from 'fs';

const WS_URL = 'ws://localhost:8080';
const SECRET = '12345';
const NUM_CLIENTS = 20;
const NUM_MESSAGES = 500;
const ROOM_ID = 1;
const MAX_WAIT_MS = 4 * 60_000;

function generateToken(userId) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ userId, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectClient(userId, onMessage) {
  const ws = new WebSocket(`${WS_URL}?token=${generateToken(userId)}`);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('connect timeout')), 10_000);
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'join-room', roomId: ROOM_ID }));
      setTimeout(() => {
        clearTimeout(t);
        ws.readyState === WebSocket.OPEN ? resolve() : reject(new Error('closed after join'));
      }, 300);
    });
    ws.on('close', (code) => { clearTimeout(t); if (code === 1008) reject(new Error('token rejected')); });
    ws.on('error', (e) => { clearTimeout(t); reject(e); });
  });
  ws.on('message', (d) => { try { onMessage(JSON.parse(d.toString())); } catch {} });
  return ws;
}

async function main() {
  console.log(`=== WebSocket broadcast latency benchmark ===`);
  console.log(`clients=${NUM_CLIENTS} messages=${NUM_MESSAGES} room=${ROOM_ID}\n`);

  const latencies = [];           // one arrival per (message, client) pair
  const seen = new Set();         // `${shapeId}:${clientIdx}` already recorded
  const pending = new Map();      // shapeId -> sentTime
  const perClientGot = new Array(NUM_CLIENTS).fill(0);
  let closedEarly = 0;

  const onMessageFor = (idx) => (msg) => {
    if ((msg.type === 'update' || msg.type === 'create') && Array.isArray(msg.message)) {
      const now = Date.now();
      for (const m of msg.message) {
        const key = `${m.id}:${idx}`;
        if (pending.has(m.id) && !seen.has(key)) {
          seen.add(key);
          latencies.push(now - pending.get(m.id));
          perClientGot[idx]++;
        }
      }
    }
  };

  console.log('Connecting clients…');
  const clients = [];
  for (let i = 0; i < NUM_CLIENTS; i++) {
    const ws = await connectClient(i + 1, onMessageFor(i));
    ws.on('close', () => closedEarly++);
    clients.push(ws);
  }
  console.log(`✅ ${clients.length}/${NUM_CLIENTS} connected and joined room ${ROOM_ID}`);
  await sleep(500);

  const sender = clients[0];
  console.log(`\n📤 Sending ${NUM_MESSAGES} updates…`);
  const t0 = Date.now();
  for (let i = 0; i < NUM_MESSAGES; i++) {
    const id = `bench-${i}`; // fixed IDs: rows are pre-seeded by scripts/bench-prepare.mjs
    pending.set(id, Date.now());
    sender.send(JSON.stringify({
      type: 'update', roomId: ROOM_ID,
      message: [{ id, shape: { type: 'rect', x: i, y: i, width: 100, height: 100, stroke: '#000', strokeWidth: 2 } }],
    }));
  }
  const sendMs = Date.now() - t0;
  console.log(`Sent in ${sendMs}ms. Waiting for broadcasts…\n`);

  const expected = NUM_MESSAGES * NUM_CLIENTS;
  const deadline = Date.now() + MAX_WAIT_MS;
  // A message is "done" once its DB write finished and we've seen first arrivals; we simply
  // wait until no new arrivals for 3s, or cap.
  let lastCount = -1, lastChange = Date.now();
  while (Date.now() < deadline) {
    await sleep(1000);
    if (latencies.length !== lastCount) { lastCount = latencies.length; lastChange = Date.now(); }
    else if (Date.now() - lastChange > 3000 && pending.size > 0) {
      // steady state: all messages that will arrive have arrived
      const missing = [...pending.keys()];
      console.log(`(no new arrivals for 3s; ${missing.length} message(s) never arrived: e.g. ${missing.slice(0, 3).join(', ')})`);
      break;
    }
    process.stdout.write(`\r  arrivals: ${latencies.length}/${expected}   `);
  }
  console.log('');

  for (const ws of clients) ws.close();

  if (latencies.length === 0) {
    console.error('\n❌ No broadcasts received. Check the server terminal for errors.');
    process.exit(1);
  }

  latencies.sort((a, b) => a - b);
  const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))];
  const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  const results = {
    p50: pct(0.5), p95: pct(0.95), p99: pct(0.99),
    min: latencies[0], max: latencies[latencies.length - 1],
    avg: Math.round(avg * 100) / 100,
    arrivals: latencies.length, expected,
    sendMs, closedEarly,
    perClient: perClientGot,
  };

  console.log(`
========================================
📊 BROADCAST LATENCY (arrival at clients)
========================================
   arrivals:      ${latencies.length}/${expected}
   closed early:  ${closedEarly}
   Min:  ${results.min}ms
   P50:  ${results.p50}ms  (median)
   P95:  ${results.p95}ms
   P99:  ${results.p99}ms
   Max:  ${results.max}ms
   Avg:  ${results.avg}ms

📈 JSON
${JSON.stringify(results, null, 2)}
`);

  const out = process.env.OUT;
  if (out) { fs.writeFileSync(out, JSON.stringify(results, null, 2)); console.log(`saved → ${out}`); }
}

main().catch((e) => { console.error('Benchmark failed:', e.message); process.exit(1); });
