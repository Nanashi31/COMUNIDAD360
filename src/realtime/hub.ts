import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { AuthStore } from "../auth/store.js";
import {
  SESSION_COOKIE_NAME,
  hashSessionToken,
  parseCookies,
} from "../auth/session.js";
import type { InteractionEventBroker } from "./events.js";

export interface RealtimeHub {
  close(): Promise<void>;
}

function rejectUpgrade(socket: Duplex, status: 401 | 403 | 404 | 503, reason: string): void {
  if (!socket.destroyed) {
    socket.write(
      `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
    socket.destroy();
  }
}

function validOrigin(requestHost: string | undefined, origin: string | undefined): boolean {
  if (!origin) return true;
  if (!requestHost) return false;
  try {
    return new URL(origin).host === requestHost;
  } catch {
    return false;
  }
}

function messageType(data: RawData, isBinary: boolean): "ping" | "invalid_json" | "forbidden" {
  if (isBinary) return "forbidden";
  try {
    const value = JSON.parse(data.toString()) as unknown;
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      (value as Record<string, unknown>).type === "ping"
    ) {
      return "ping";
    }
    return "forbidden";
  } catch {
    return "invalid_json";
  }
}

export function attachInteractionWebSocket(
  server: Server,
  authStore: AuthStore,
  broker: InteractionEventBroker,
  logger: Pick<Console, "error"> = console,
): RealtimeHub {
  const webSockets = new WebSocketServer({ noServer: true, maxPayload: 4_096 });
  const awaitingPong = new Set<WebSocket>();
  const unsubscribe = broker.subscribe((event) => {
    const payload = JSON.stringify(event);
    for (const client of webSockets.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  });

  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws/interacciones") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (!validOrigin(request.headers.host, request.headers.origin)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    const token = parseCookies(request.headers.cookie).get(SESSION_COOKIE_NAME);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    void authStore
      .findSession(hashSessionToken(token))
      .then((user) => {
        if (!user) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        webSockets.handleUpgrade(request, socket, head, (client) => {
          webSockets.emit("connection", client, request);
        });
      })
      .catch((error: unknown) => {
        logger.error("No se pudo autenticar la conexion WebSocket", error);
        rejectUpgrade(socket, 503, "Service Unavailable");
      });
  };

  server.on("upgrade", upgrade);
  webSockets.on("connection", (client) => {
    client.send(JSON.stringify({ type: "conexion.lista", occurredAt: new Date().toISOString() }));
    client.on("pong", () => awaitingPong.delete(client));
    client.on("close", () => awaitingPong.delete(client));
    client.on("message", (data, isBinary) => {
      const type = messageType(data, isBinary);
      if (type === "ping") {
        client.send(JSON.stringify({ type: "pong", occurredAt: new Date().toISOString() }));
      } else if (type === "invalid_json") {
        client.close(1007, "JSON invalido");
      } else {
        client.close(1008, "Solo se permite ping");
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of webSockets.clients) {
      if (awaitingPong.has(client)) {
        client.terminate();
      } else if (client.readyState === WebSocket.OPEN) {
        awaitingPong.add(client);
        client.ping();
      }
    }
  }, 30_000);
  heartbeat.unref();

  return {
    close: async (): Promise<void> => {
      clearInterval(heartbeat);
      unsubscribe();
      server.off("upgrade", upgrade);
      for (const client of webSockets.clients) client.terminate();
      await new Promise<void>((resolve) => webSockets.close(() => resolve()));
    },
  };
}
