import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
import type { CleanInteraction } from "../src/types.js";
import { calculateInteractionAnalytics } from "../src/analytics/calculations.js";

class MemoryAuthStore implements AuthStore {
  readonly sessions = new Map<string, AuthenticatedUser>();
  account!: AuthAccount;
  readonly consent = new Map<string, boolean>([["U000001", true], ["U000002", false]]);

  async findAccount(username: string): Promise<AuthAccount | null> {
    return username === this.account.username ? this.account : null;
  }
  async createSession(tokenHash: string): Promise<void> {
    this.sessions.set(tokenHash, {
      id: this.account.id,
      username: this.account.username,
      role: this.account.role,
    });
  }
  async findSession(tokenHash: string): Promise<AuthenticatedUser | null> {
    return this.sessions.get(tokenHash) ?? null;
  }
  async revokeSession(tokenHash: string): Promise<void> { this.sessions.delete(tokenHash); }
  async recordSuccessfulLogin(): Promise<void> {}
  async deleteExpiredSessions(): Promise<void> {}
  async getDashboardSummary(): Promise<DashboardSummary> {
    return { miembros: 2, miembrosActivos: 2, miembrosEnRiesgo: 0, ultimaActividad: null };
  }
  async findMemberConsent(id: string): Promise<boolean | null> {
    return this.consent.get(id) ?? null;
  }
  async close(): Promise<void> {}
}

class MemoryInteractionStore implements InteractionStore {
  readonly records = new Map<string, CleanInteraction>();

  async ensureIndexes(): Promise<void> {}
  async list(filters: InteractionFilters): Promise<InteractionPage> {
    const all = [...this.records.values()]
      .filter((item) => !filters.idUsuario || item.id_usuario === filters.idUsuario)
      .filter((item) => !filters.tipo || item.tipo === filters.tipo)
      .filter((item) => !filters.tema || item.tema === filters.tema)
      .filter((item) => !filters.desde || new Date(item.timestamp) >= filters.desde)
      .filter((item) => !filters.hasta || new Date(item.timestamp) <= filters.hasta)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    return { data: all.slice(filters.offset, filters.offset + filters.limit), total: all.length };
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

const servers: ReturnType<typeof createCommunityServer>[] = [];
let auth: MemoryAuthStore;
let interactions: MemoryInteractionStore;
let baseUrl: string;
let cookie: string;

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id_interaccion: "I0000001",
    id_usuario: "U000001",
    timestamp: "2026-11-25T18:30:00Z",
    canal: "Discord",
    tipo: "mensaje",
    texto: "Mensaje de prueba",
    tema: "videojuegos",
    sentimiento: 0.5,
    idioma: "es",
    dispositivo: "Web",
    reacciones_recibidas: 2,
    etiquetas: ["prueba"],
    ...overrides,
  };
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { Cookie: cookie, ...(init.headers ?? {}) },
  });
}

beforeEach(async () => {
  auth = new MemoryAuthStore();
  auth.account = {
    id: "1",
    username: "admin",
    passwordHash: await hashPassword("frase-segura-de-prueba-2026"),
    role: "administrador",
    active: true,
  };
  interactions = new MemoryInteractionStore();
  const server = createCommunityServer({
    store: auth,
    interactions,
    sessionTtlHours: 8,
    secureCookie: false,
    logger: { error: () => undefined },
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "frase-segura-de-prueba-2026" }),
  });
  cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe("API REST de interacciones", () => {
  it("protege las rutas y valida los parametros historicos", async () => {
    const unauthorized = await fetch(`${baseUrl}/api/interacciones`);
    expect(unauthorized.status).toBe(401);

    const invalid = await request("/api/interacciones?limit=101");
    expect(invalid.status).toBe(400);

    const valid = await request("/api/interacciones?limit=10&offset=0&tipo=mensaje");
    expect(valid.status).toBe(200);
    await expect(valid.json()).resolves.toEqual({
      data: [],
      pagination: { limit: 10, offset: 0, total: 0 },
    });
  });

  it("crea, consulta, reemplaza y elimina una interaccion", async () => {
    const created = await request("/api/interacciones", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body()),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("location")).toBe("/api/interacciones/I0000001");
    await expect(created.json()).resolves.toMatchObject({
      id_interaccion: "I0000001",
      longitud_texto: 17,
    });

    const analytics = await request("/api/dashboard/analitica");
    expect(analytics.status).toBe(200);
    await expect(analytics.json()).resolves.toMatchObject({
      totals: { interactions: 1, members: 1, reactions: 2, averageSentiment: 0.5 },
    });

    const duplicate = await request("/api/interacciones", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body()),
    });
    expect(duplicate.status).toBe(409);

    const found = await request("/api/interacciones/I0000001");
    expect(found.status).toBe(200);

    const replacement = body({ texto: "Texto reemplazado", reacciones_recibidas: 4 });
    delete replacement.id_interaccion;
    const replaced = await request("/api/interacciones/I0000001", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(replacement),
    });
    expect(replaced.status).toBe(200);
    await expect(replaced.json()).resolves.toMatchObject({ texto: "Texto reemplazado" });
    const analyticsAfterReplace = await request("/api/dashboard/analitica");
    await expect(analyticsAfterReplace.json()).resolves.toMatchObject({
      totals: { interactions: 1, reactions: 4 },
    });

    const deleted = await request("/api/interacciones/I0000001", { method: "DELETE" });
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe("");
    const analyticsAfterDelete = await request("/api/dashboard/analitica");
    await expect(analyticsAfterDelete.json()).resolves.toMatchObject({
      totals: { interactions: 0, members: 0, reactions: 0, averageSentiment: null },
    });

    const missing = await request("/api/interacciones/I0000001");
    expect(missing.status).toBe(404);
  });

  it("rechaza campos calculados, referencias inexistentes y ubicacion sin consentimiento", async () => {
    const calculated = await request("/api/interacciones", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body({ longitud_texto: 999 })),
    });
    expect(calculated.status).toBe(400);

    const missingMember = await request("/api/interacciones", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body({ id_usuario: "U999999" })),
    });
    expect(missingMember.status).toBe(422);

    const noConsent = await request("/api/interacciones", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body({
        id_usuario: "U000002",
        ubicacion: { pais: "Mexico", estado: "Jalisco", ciudad: "Guadalajara" },
      })),
    });
    expect(noConsent.status).toBe(422);
    expect(interactions.records.size).toBe(0);
  });

  it("permite consultar pero reserva las mutaciones al administrador", async () => {
    for (const session of auth.sessions.values()) session.role = "consulta";
    expect((await request("/api/interacciones")).status).toBe(200);
    const forbidden = await request("/api/interacciones", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body()),
    });
    expect(forbidden.status).toBe(403);
    await expect(forbidden.json()).resolves.toEqual({ error: "Se requiere el rol administrador." });
    expect(interactions.records.size).toBe(0);
  });
});
