#!/usr/bin/env node
/**
 * Pre-create 500 shape rows so both bench versions do the SAME UPDATE workload.
 * Run once before the first benchmark:  node scripts/bench-prepare.mjs
 */
import pg from 'pg';
import crypto from 'crypto';
import fs from 'fs';

// Parse DATABASE_URL out of apps/ws-backend/.env (repo root .env may not exist)
const env = fs.readFileSync('apps/ws-backend/.env', 'utf8');
const DATABASE_URL = env.match(/DATABASE_URL="([^"]+)"/)?.[1];
if (!DATABASE_URL) { console.error('DATABASE_URL not found in apps/ws-backend/.env'); process.exit(1); }

const ROOM_ID = 1;
const ADMIN_ID = 1;
const COUNT = 500;

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();

// Ensure the room exists (foreign key target)
const room = await client.query('SELECT id FROM "Room" WHERE id = $1', [ROOM_ID]);
if (room.rowCount === 0) {
  await client.query('INSERT INTO "Room" (id, slug, "adminId") VALUES ($1, $2, $3)', [ROOM_ID, 'bench-room', ADMIN_ID]);
  console.log(`Created room ${ROOM_ID} ('bench-room')`);
}

// Ensure the admin user exists
const user = await client.query('SELECT id FROM "User" WHERE id = $1', [ADMIN_ID]);
if (user.rowCount === 0) {
  await client.query('INSERT INTO "User" (id, email, password, name) VALUES ($1, $2, $3, $4)', [ADMIN_ID, 'bench@test.local', 'x', 'bench']);
  console.log(`Created user ${ADMIN_ID}`);
}

console.log(`Seeding ${COUNT} shapes into room ${ROOM_ID}…`);
for (let i = 0; i < COUNT; i++) {
  const id = `bench-${i}-${crypto.randomBytes(4).toString('hex')}`;
  const shape = JSON.stringify({ type: 'rect', x: i, y: i, width: 100, height: 100, stroke: '#000', strokeWidth: 2 });
  await client.query(
    'INSERT INTO "Chat" ("shapeId", "roomId", "adminId", message) VALUES ($1, $2, $3, $4) ON CONFLICT ("shapeId") DO NOTHING',
    [id, ROOM_ID, ADMIN_ID, shape]
  );
}

const total = await client.query('SELECT count(*)::int AS n FROM "Chat" WHERE "roomId" = $1', [ROOM_ID]);
console.log(`Done. Room ${ROOM_ID} now has ${total.rows[0].n} shapes.`);
await client.end();
