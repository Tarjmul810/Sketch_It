---

## 📋 Step 2: WebSocket Message Validation

The WebSocket server now validates all inbound messages against shared Zod schemas
defined in `packages/common/src/index.ts`. This prevents malformed or oversized messages
from crashing the server.

**What's validated:**
- **`join-room`** — `{ roomId: number }`
- **`leave-room`** — `{ roomId: number }`
- **`get-room-id`** — `{ slug: string }`
- **`create`/`update`/`delete`** — arrays of shapes (rect/circle/line), each validated
  against their geometric type schema

**Oversized payload protection:**
- A hard limit of 250KB per message (`MAX_PAYLOAD_BYTES`) is enforced.
- Connections sending messages larger than this limit are closed with code 1009.

**How it works:**
1. Every inbound WS message is first checked for size (`isPayloadTooLarge`).
2. The message JSON is parsed and validated against the appropriate Zod schema.
3. Invalid messages are silently dropped (the connection stays open).
4. Valid messages are processed normally.

**Shared schemas** are defined in `packages/common/src/index.ts` and imported by both
the web client and the WS server, ensuring type consistency across the codebase.

**See also:** `BENCHMARK.md` for the benchmark that confirms 10000/10000 message delivery.