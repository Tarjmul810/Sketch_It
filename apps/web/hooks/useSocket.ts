import { useEffect, useState } from "react";
import { WS_URL } from "@repo/common/config";
import { getToken } from "../lib/auth";

// Figma-style connection: auto-reconnect with capped backoff. The outbox and
// seq bookkeeping live in CanvasApp (they're per-room), this only owns the
// socket lifecycle.
export function useSocket() {
  const [loading, setLoading] = useState(true);
  const [socket, setSocket] = useState<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setLoading(false);
      return;
    }

    let ws: WebSocket | null = null;
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(token)}`);

      ws.onopen = () => {
        console.log("[useSocket] WS open");
        attempt = 0;
        setLoading(false);
        setConnected(true);
        setSocket(ws);
      };

      ws.onclose = (e) => {
        console.log("[useSocket] WS close:", e.code, e.reason);
        setConnected(false);
        setSocket(null);
        if (closed) return;
        // Reconnect with capped exponential backoff: 500ms, 1s, 2s, 4s… max 5s
        const delay = Math.min(500 * 2 ** attempt, 5000);
        attempt++;
        timer = setTimeout(connect, delay);
      };

      ws.onerror = (e) => {
        console.error("[useSocket] WS error:", e);
        ws?.close();
      };
    };

    connect();

    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, []);

  return { socket, loading, connected };
}
