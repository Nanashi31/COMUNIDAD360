import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createCommunityServer } from "../src/auth/app.js";
import { hashPassword } from "../src/auth/password.js";
import type {
  AuthAccount,
  AuthStore,
  AuthenticatedUser,
  DashboardSummary,
} from "../src/auth/store.js";
import type {
  InteractionFilters,
  InteractionPage,
  InteractionStore,
} from "../src/interactions/store.js";
import { InteractionEventBroker } from "../src/realtime/events.js";
import { attachInteractionWebSocket, type RealtimeHub } from "../src/realtime/hub.js";
import type { CleanInteraction } from "../src/types.js";
import { calculateInteractionAnalytics } from "../src/analytics/calculations.js";

class MemoryAuthStore implements AuthStore {
  readonly sessions = new Map<string, AuthenticatedUser>();
  account!: AuthAccount;

  async findAccount(username: string): Promise<AuthAccount | null> {
    return username === this.account.username ? this.account : null;
  }
  async createSession(tokenHash: string): Promise<void> {
    this.sessions.set(tokenHash, { id: "1", username: "admin", role: "administrador" });
  }
  async findSession(tokenHash: string): Promise<AuthenticatedUser | null> {
    return this.sessions.get(tokenHash) ?? null;
  }
  async revokeSession(tokenHash: string): Promise<void> { this.sessions.delete(tokenHash); }
  async recordSuccessfulLogin(): Promise<void> {}
  async deleteExpiredSessions(): Promise<void> {}
  async getDashboardSummary(): Promise<DashboardSummary> {
    return { miembros: 1, miembrosActivos: 1, miembrosEnRiesgo: 0, ultimaActividad: null };
  }
  async findMemberConsent(id: string): Promise<boolean | null> {
    return id === "U000001" ? true : null;
  }
  async close(): Promise<void> {}
}

class MemoryInteractionStore implements InteractionStore {
  readonly records = new Map<string, CleanInteraction>();
  async ensureIndexes(): Promise<void> {}
  async list(_filters: InteractionFilters): Promise<InteractionPage> {
    return { data: [...this.records.values()], total: this.records.size };
  }
  async findById(id: string): Promise<CleanInteraction | null> {
    return this.records.get(id) ?? null;
  }
  async create(interaction: CleanInteraction): Promise<boolean> {
    if (this.records.has(interaction.id_interaccion)) return false;
    this.records.set(interaction.id_interaccion, interaction);
    return true;
  }
  async replace(id: string, interaction: CleanInteraction): Promise<CleanInteraction | null> {
    if (!this.records.has(id)) return null;
    this.records.set(id, interaction);
    return interaction;
  }
  async delete(id: string): Promise<boolean> { return this.records.delete(id); }
  async analytics() { return calculateInteractionAnalytics([...this.records.values()]); }
}

function interactionBody(texto = "Mensaje en tiempo real"): Record<string, unknown> {
  return {
    id_interaccion: "I0000005",
    id_usuario: "U000001",
    timestamp: "2026-11-26T14:00:00Z",
    canal: "Discord",
    tipo: "mensaje",
    texto,
    tema: "videojuegos",
    sentimiento: 0.8,
    idioma: "es",
    dispositivo: "Web",
    reacciones_recibidas: 1,
    etiquetas: ["websocket"],
  };
}

function nextJson(socket: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const onMessage = (data: WebSocket.RawData): void => {
      cleanup();
      try {
        resolve(JSON.parse(data.toString()) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    };
    const onClose = (): void => { cleanup(); reject(new Error("WebSocket cerrado antes del evento")); };
    const cleanup = (): void => {
      socket.off("message", onMessage);
      socket.off("close", onClose);
    };
    socket.once("message", onMessage);
    socket.once("close", onClose);
  });
}

const servers: ReturnType<typeof createCommunityServer>[] = [];
const hubs: RealtimeHub[] = [];
const clients: WebSocket[] = [];
let baseUrl: string;
let wsUrl: string;
let cookie: string;

beforeEach(async () => {
  const auth = new MemoryAuthStore();
  auth.account = {
    id: "1",
    username: "admin",
    passwordHash: await hashPassword("frase-segura-de-prueba-2026"),
    role: "administrador",
    active: true,
  };
  const broker = new InteractionEventBroker();
  const server = createCommunityServer({
    store: auth,
    interactions: new MemoryInteractionStore(),
    realtime: broker,
    sessionTtlHours: 8,
    secureCookie: false,
    logger: { error: () => undefined },
  });
  servers.push(server);
  hubs.push(attachInteractionWebSocket(server, auth, broker, { error: () => undefined }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}/ws/interacciones`;
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "frase-segura-de-prueba-2026" }),
  });
  cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.terminate();
  await Promise.all(hubs.splice(0).map((hub) => hub.close()));
  await Promise.all(
    servers.splice(0).map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe("WebSocket de interacciones", () => {
  it("rechaza el upgrade sin una sesion valida", async () => {
    const socket = new WebSocket(wsUrl);
    clients.push(socket);
    const status = await new Promise<number>((resolve, reject) => {
      socket.once("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      socket.once("open", () => reject(new Error("La conexion no autenticada fue aceptada")));
      socket.once("error", () => undefined);
    });
    expect(status).toBe(401);
  });

  it("responde en ambos sentidos y publica create, update y delete confirmados", async () => {
    const socket = new WebSocket(wsUrl, { headers: { Cookie: cookie } });
    clients.push(socket);
    const ready = nextJson(socket);
    await once(socket, "open");
    await expect(ready).resolves.toMatchObject({ type: "conexion.lista" });

    const pong = nextJson(socket);
    socket.send(JSON.stringify({ type: "ping" }));
    await expect(pong).resolves.toMatchObject({ type: "pong" });

    const createdEvent = nextJson(socket);
    const created = await fetch(`${baseUrl}/api/interacciones`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(interactionBody()),
    });
    expect(created.status).toBe(201);
    await expect(createdEvent).resolves.toMatchObject({
      type: "interaccion.creada",
      data: { id_interaccion: "I0000005", texto: "Mensaje en tiempo real" },
    });

    const updatedEvent = nextJson(socket);
    const replacement = interactionBody("Mensaje actualizado");
    delete replacement.id_interaccion;
    const updated = await fetch(`${baseUrl}/api/interacciones/I0000005`, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(replacement),
    });
    expect(updated.status).toBe(200);
    await expect(updatedEvent).resolves.toMatchObject({
      type: "interaccion.actualizada",
      data: { id_interaccion: "I0000005", texto: "Mensaje actualizado" },
    });

    const deletedEvent = nextJson(socket);
    const deleted = await fetch(`${baseUrl}/api/interacciones/I0000005`, {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    expect(deleted.status).toBe(204);
    await expect(deletedEvent).resolves.toMatchObject({
      type: "interaccion.eliminada",
      data: { id_interaccion: "I0000005", texto: "Mensaje actualizado" },
    });
  });
});
