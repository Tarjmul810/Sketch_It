import { AppContext } from "../types/appContext";
import { Shapes } from "../types/shapes";

// Outbox: edits made while the socket is down are queued here and flushed
// after re-sync. This is the client half of Figma-style recovery — the user
// can keep drawing through a disconnection.
type OutboxMsg = { type: "create" | "update" | "delete"; roomId: number; message: { id: string; shape: Shapes }[] };
const outbox: OutboxMsg[] = [];

export function drainOutbox(): OutboxMsg[] {
  return outbox.splice(0, outbox.length);
}

export function sendShape(
  ctx: AppContext,
  type: "create" | "update" | "delete",
  shapes: { id: string; shape: Shapes }[],
) {
  if (!ctx.roomId) return;
  const payload = { type, roomId: ctx.roomId, message: shapes };
  if (!ctx.socket || ctx.socket.readyState !== WebSocket.OPEN) {
    outbox.push(payload);
    return;
  }
  ctx.socket.send(JSON.stringify(payload));
}

export function outboxSize(): number {
  return outbox.length;
}
