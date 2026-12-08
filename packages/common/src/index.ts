import { z } from "zod"

export const signupSchema = z.object({
    email: z.email(),
    password: z.string().min(4),
    name: z.string().max(30)
})

export const signinSchema = z.object({
    email: z.email(),
    password: z.string().min(4)
})

// ── WebSocket message schemas ──────────────────────────────────────
// These are shared between the web client and the ws server.
// All inbound messages are validated against these schemas;
// invalid messages are silently rejected (connection not crashed).

// ── Client → Server ───────────────────────────────────────────────

export const joinRoomSchema = z.object({
    roomId: z.number(),
})

export const leaveRoomSchema = z.object({
    roomId: z.number(),
})

export const getRoomIdSchema = z.object({
    slug: z.string(),
})

// create/update/delete carry an array of shape objects
export const shapeShape = z.object({
    id: z.string(),
    shape: z.object({
        type: z.enum(["rect", "circle", "line"]),
        // common shape fields — extend per-shape schemas below
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        radius: z.number().optional(),
        stroke: z.string().optional(),
        strokeWidth: z.number().optional(),
    }),
})

// Validate per-shape content depending on type
export const rectShapeSchema = z.object({
    type: z.literal("rect"),
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
    stroke: z.string().optional(),
    strokeWidth: z.number().optional(),
})

export const circleShapeSchema = z.object({
    type: z.literal("circle"),
    x: z.number(),
    y: z.number(),
    radius: z.number(),
    stroke: z.string().optional(),
    strokeWidth: z.number().optional(),
})

export const lineShapeSchema = z.object({
    type: z.literal("line"),
    startX: z.number(),
    startY: z.number(),
    endX: z.number(),
    endY: z.number(),
    stroke: z.string().optional(),
    strokeWidth: z.number().optional(),
})

export const shapePayloadSchema = z.object({
    message: z.array(
        z.union([rectShapeSchema, circleShapeSchema, lineShapeSchema])
    ),
})

// ── Server → Client ───────────────────────────────────────────────

export const roomIdSchema = z.object({
    roomId: z.number(),
})

export const snapshotSchema = z.object({
    roomId: z.number(),
    seq: z.number(),
    shapes: z.array(
        z.object({
            id: z.string(),
            shape: z.union([rectShapeSchema, circleShapeSchema, lineShapeSchema]),
        })
    ),
})

export const syncDoneSchema = z.object({
    roomId: z.number(),
    seq: z.number(),
})

export const roomNotFoundSchema = z.object({
    slug: z.string(),
})

// Maximum payload size in bytes (prevent OOM / DoS)
// A 500‑shape message with ~200 bytes each = ~100KB — generous but bounded
export const MAX_PAYLOAD_BYTES = 250_000

// Helper: validate a message payload and return (valid, parsedOrError)
type ValidatedMessage =
  | { valid: true; payload: z.infer<typeof joinRoomSchema> | z.infer<typeof leaveRoomSchema> | z.infer<getRoomIdSchema> | z.infer<shapePayloadSchema> }
  | { valid: false; reason: string }

export function validateMessage(
  raw: string,
  schema: z.ZodTypeAny
): [boolean, z.infer<any> | null, string | null] {
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    if (parsed.success) {
      return [true, parsed.data, null]
    }
    return [false, null, parsed.error.errors.map(e => e.message).join("; ")]
  } catch (e) {
    return [false, null, "failed to parse JSON"]
  }
}

// Payload size cap helper
export function isPayloadTooLarge(payload: string): boolean {
  return payload.length > MAX_PAYLOAD_BYTES
}