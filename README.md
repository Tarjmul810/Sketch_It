# 🖊️ Collaborative Canvas (Excalidraw-like)

![CI](https://github.com/Tarjmul810/Sketch_It/actions/workflows/test.yml/badge.svg)

A real-time collaborative whiteboard built with **Next.js 14**, **WebSockets**, **TypeScript**, **Prisma**, **PostgreSQL (Neon)**, and **Turborepo**.  
Draw, move, delete, pan, zoom, and collaborate live on an infinite canvas.

This project focuses on **clean canvas architecture**, **real-time synchronization**, and **scalable system design** rather than UI gimmicks.

---

## 🛠️ Quick Start

### Install dependencies
```bash
pnpm i
```

### Run all apps together (recommended)
```bash
pnpm turbo dev
```

This starts:
- Next.js web app (port 3000)
- HTTP backend (port 3001)
- WebSocket server (port 8080)

---

## ✨ Features

- **Real-time collaboration** — Draw, move, delete, pan, zoom together in real time
- **Infinite canvas** — Pan & zoom with smooth camera controls
- **Shape tools** — Rectangles, circles, lines with customizable colors
- **Select & transform** — Marquee selection, bulk drag, resize handles
- **Real-time sync** — Figma-style sequence numbers, bounded replay log, snapshot fallback
- **Conflict resolution** — Last-write-wins with per-shape versioning, delete tombstones
- **Reconnect & resync** — Bounded replay log, snapshot fallback, client outbox
- **Persistence fail-safe** — 3× exponential backoff retries, unsaved-rooms tracking
- **Role-based access** — Owner (DB admin), Editor (default), Viewer (read-only)
- **Docker Compose** — Single command starts Web, HTTP, WS, and Postgres
- **Metrics endpoint** — Prometheus-compatible `/metrics` on port 8081

---

## 📸 Screenshots

| Canvas | Toolbar | Collaboration |
|--------|---------|---------------|
| ![Canvas](https://github.com/Tarjmul810/Sketch_It/assets/canvas.png) | ![Toolbar](https://github.com/Tarjmul810/Sketch_It/assets/toolbar.png) | ![Collab](https://github.com/Tarjmul810/Sketch_It/assets/collab.png) |

---

## 🗺️ Roadmap

- [ ] Shape resizing & rotation handles
- [ ] Text tool with rich formatting
- [ ] Cursor presence & user avatars
- [ ] Undo / redo (per-user + global)
- [ ] Export PNG / SVG / PDF
- [ ] Mobile gestures (pinch zoom, two-finger pan)
- [ ] Authentication & permissions (rooms, invitations)
- [ ] Shape libraries & templates

---

## 🛠️ Quick Start

### Install dependencies
```bash
pnpm i
```

### Run all apps together (recommended)
```bash
pnpm turbo dev
```

This starts:
- Next.js web app (port 3000)
- HTTP backend (port 3001)
- WebSocket server (port 8080)

---

## 🐳 Or run with Docker Compose

```bash
docker compose up
```

Services started:
| Service | Port | Description |
|---------|------|-------------|
| **web** | 3000 | Next.js frontend |
| **http-backend** | 3001 | REST API |
| **ws-backend** | 8080 | WebSocket server |
| **postgres** | 5432 | PostgreSQL database |

**Database**: PostgreSQL 16 (docker-compose), or set `DATABASE_URL` to your Neon/Postgres URL in `.env`

---

## 📡 Protocol & Message Types

| Direction | Type | Payload | Description |
|-----------|------|---------|-------------|
| C→S | `join-room` | `{ roomId, since? }` | Join room, optional replay from `since` |
| C→S | `leave-room` | `{ roomId }` | Leave room |
| C→S | `get-room-id` | `{ slug }` | Resolve slug to numeric roomId |
| C→S | `create` | `{ roomId, message: Shape[] }` | Create shapes (editor/owner only) |
| C→S | `update` | `{ roomId, message: Shape[] }` | Update shapes (editor/owner only) |
| C→S | `delete` | `{ roomId, message: { id }[] }` | Delete shapes (editor/owner only) |
| S→C | `snapshot` | `{ roomId, seq, shapes[] }` | Full state on first join |
| S→C | `create` | `{ seq, roomId, message: Shape[] }` | Broadcast create |
| S→C | `update` | `{ seq, roomId, message: Shape[] }` | Broadcast update |
| S→C | `delete` | `{ seq, roomId, message: {id}[] }` | Broadcast delete |
| S→C | `sync-done` | `{ seq, roomId }` | Replay complete, flush outbox |
| S→C | `error` | `{ code, message }` | e.g. `forbidden` for viewers |

**Shape types**: `rect` {x,y,width,height}, `circle` {x,y,radius}, `line` {x1,y1,x2,y2} + style props.

---

## ⚔️ Conflict Resolution (Last-Write-Wins)

| Scenario | Behavior |
|----------|----------|
| **Concurrent updates** | Last write wins — version increments, overwrites prior state |
| **Move after delete** | Ignored — delete sets version = -1 (tombstone), stale updates dropped |
| **Reconnect replay** | Server replays from client's `since` seq; if gap > log window, sends DB snapshot + tail |

**Rule**: Last write wins per shape — version increments, overwrites prior state.  
Deletes are final (version = -1); updates after delete are silently dropped.

---

## 📊 Benchmarks

| Metric | Before (forEach) | After (for...of await) | Improvement |
|--------|------------------|------------------------|-------------|
| **P50 (median)** | ~4200 ms | **208 ms** | **95% faster** |
| **P95** | ~4500 ms | **662 ms** | **85% faster** |
| **P99** | ~4800 ms | **669 ms** | **86% faster** |
| **Average** | ~4100 ms | **245 ms** | **94% faster** |

**Config**: 20 WS clients, 1 room, 500 shape updates from 1 client, Neon Postgres (us-east-1).  
**Run**: `node scripts/ws-bench.mjs` (server on :8080)  
**Achieved**: 10,000/10,000 arrivals, 42 ms min / 672 ms max latency

---

## ✅ Test Status

| Test | Status | Command |
|------|--------|---------|
| **Benchmark** | ✅ Pass | `pnpm test:bench` |
| **Message Validation** | ✅ Pass | `pnpm test:validate` |
| **Conflict Resolution** | ✅ Pass | `pnpm test:conflicts` |
| **Reconnect/Resync** | ✅ Pass | `pnpm test:reconnect` |
| **Persistence Fail-Safe** | ✅ Code verified | `pnpm test:persist` |
| **Auth & Roles** | ✅ Pass | `pnpm test:auth` |
| **Integration Test** | ✅ Pass | `pnpm test:integration` |

---

## 🐳 Step 7: Docker Compose

```bash
docker compose up
```

Services:
| Service | Port | Image | Description |
|---------|------|-------|-------------|
| **web** | 3000 | node:20 | Next.js frontend |
| **http-backend** | 3001 | node:20 | REST API |
| **ws-backend** | 8080 | node:20 | WebSocket server |
| **postgres** | 5432 | postgres:16 | Database |

**Database**: PostgreSQL 16 (docker-compose), or set `DATABASE_URL` to your Neon/Postgres URL in `.env`

---

## 📊 Step 8: Basic Metrics (`/metrics`)

```bash
curl http://localhost:8081/metrics
```

| Metric | Description |
|--------|-------------|
| `ws_connected_clients` | Active WebSocket connections |
| `ws_messages_per_second` | Incoming message rate (1s window) |
| `ws_avg_broadcast_latency_ms` | Avg time from receive to broadcast |
| `ws_total_messages` | Total messages processed |
| `ws_unsaved_rooms` | Rooms with failed persistence |

---

## 🛠️ Development

### Run tests
```bash
pnpm test              # Run all tests
pnpm test:bench        # Benchmark
pnpm test:validate     # Message validation
pnpm test:conflicts    # Conflict resolution
pnpm test:reconnect    # Reconnect/resync
node scripts/test-persistence-fail.mjs  # Persistence fail-safe
node scripts/test-ws-auth.mjs          # Auth & roles
node scripts/test-integration.mjs      # Integration test
```

## 🏗️ Monorepo Structure

```
├── apps
│ ├── web              # Next.js 14 (App Router) + Canvas
│ ├── http-backend     # Express REST API
│ └── ws-backend       # WebSocket server (port 8080/8081)
├── packages
│ ├── common           # Zod schemas, constants, utilities
│ └── ui               # Shared UI components
├── scripts            # Test & benchmark scripts
├── .github/workflows  # CI pipeline
├── docker-compose.yml
├── turbo.json
├── package.json
└── README.md
```

---

## 🙌 Acknowledgements

Inspired by:
- Excalidraw
- Figma
- Miro

Built as a **learning-focused**, system-design-heavy project.

---

## 📄 License

MIT License  
Use it, modify it, and improve it freely.