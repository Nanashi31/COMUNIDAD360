import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createCommunityServer } from "../src/auth/app.js";
import { readAuthConfig } from "../src/auth/config.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import type {
  InteractionFilters,
  InteractionPage,
  InteractionStore,
} from "../src/interactions/store.js";
import type { CleanInteraction } from "../src/types.js";
import { calculateInteractionAnalytics } from "../src/analytics/calculations.js";
import type {
  AuthAccount,
  AuthStore,
  AuthenticatedUser,
  DashboardSummary,
} from "../src/auth/store.js";

class MemoryAuthStore implements AuthStore {
  readonly sessions = new Map<string, { user: AuthenticatedUser; expiresAt: Date }>();
  account: AuthAccount | null = null;
  loginRecorded = false;

  async findAccount(username: string): Promise<AuthAccount | null> {
    return this.account?.username === username ? this.account : null;
  }

  async createSession(tokenHash: string, accountId: string, expiresAt: Date): Promise<void> {
    if (!this.account || this.account.id !== accountId) throw new Error("Cuenta inexistente");
    this.sessions.set(tokenHash, {
      user: {
        id: this.account.id,
        username: this.account.username,
        role: this.account.role,
      },
      expiresAt,
    });
  }

  async findSession(tokenHash: string): Promise<AuthenticatedUser | null> {
    const session = this.sessions.get(tokenHash);
    return session && session.expiresAt > new Date() ? session.user : null;
  }

  async revokeSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }

  async recordSuccessfulLogin(): Promise<void> {
    this.loginRecorded = true;
  }

  async deleteExpiredSessions(): Promise<void> {}

  async getDashboardSummary(): Promise<DashboardSummary> {
    return {
      miembros: 1068,
      miembrosActivos: 700,
      miembrosEnRiesgo: 120,
      ultimaActividad: "2026-11-20",
    };
  }

  async findMemberConsent(): Promise<boolean | null> {
    return true;
  }

  async close(): Promise<void> {}
}

class EmptyInteractionStore implements InteractionStore {
  async ensureIndexes(): Promise<void> {}
  async list(_filters: InteractionFilters): Promise<InteractionPage> {
    return { data: [], total: 0 };
  }
  async findById(): Promise<CleanInteraction | null> { return null; }
  async create(): Promise<boolean> { return true; }
  async replace(): Promise<CleanInteraction | null> { return null; }
  async delete(): Promise<boolean> { return false; }
  async analytics() { return calculateInteractionAnalytics([]); }
}

const runningServers: ReturnType<typeof createCommunityServer>[] = [];

afterEach(async () => {
  await Promise.all(
    runningServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

async function start(store: AuthStore): Promise<string> {
  const server = createCommunityServer({
    store,
    interactions: new EmptyInteractionStore(),
    sessionTtlHours: 8,
    secureCookie: false,
    logger: { error: () => undefined },
  });
  runningServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

describe("autenticacion COMMUNITY 360", () => {
  it("acepta contrasenas de 14 caracteres y rechaza las mas cortas", async () => {
    const password = "prueba-local-no-produccion-2026!";
    const passwordHash = await hashPassword(password);

    await expect(verifyPassword(password, passwordHash)).resolves.toBe(true);
    await expect(hashPassword("1234567890123")).rejects.toThrow(
      "La contrasena debe contener al menos 14 caracteres",
    );
  });

  it("genera un hash scrypt con sal aleatoria y verifica sin guardar texto plano", async () => {
    const password = "frase-segura-de-prueba-2026";
    const first = await hashPassword(password);
    const second = await hashPassword(password);

    expect(first).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(first).not.toContain(password);
    expect(first).not.toBe(second);
    await expect(verifyPassword(password, first)).resolves.toBe(true);
    await expect(verifyPassword("frase-incorrecta", first)).resolves.toBe(false);
  });

  it("rechaza configuracion sin conexion y aplica valores predeterminados seguros", () => {
    expect(() => readAuthConfig({})).toThrow("DATABASE_URL");
    expect(readAuthConfig({ DATABASE_URL: "postgresql://example" })).toEqual({
      databaseUrl: "postgresql://example",
      port: 3000,
      sessionTtlHours: 8,
      secureCookie: false,
    });
  });

  it("protege dashboard y REST, crea una sesion HttpOnly y permite cerrarla", async () => {
    const store = new MemoryAuthStore();
    store.account = {
      id: "1",
      username: "admin",
      passwordHash: await hashPassword("frase-segura-de-prueba-2026"),
      role: "administrador",
      active: true,
    };
    const baseUrl = await start(store);

    const dashboardWithoutSession = await fetch(`${baseUrl}/dashboard`, { redirect: "manual" });
    expect(dashboardWithoutSession.status).toBe(303);
    expect(dashboardWithoutSession.headers.get("location")).toBe("/login");

    const apiWithoutSession = await fetch(`${baseUrl}/api/dashboard/resumen`);
    expect(apiWithoutSession.status).toBe(401);

    const invalidLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "incorrecta" }),
    });
    expect(invalidLogin.status).toBe(401);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "frase-segura-de-prueba-2026" }),
    });
    expect(login.status).toBe(200);
    expect(store.loginRecorded).toBe(true);
    const setCookie = login.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).not.toContain("frase-segura");
    const cookie = setCookie.split(";", 1)[0]!;

    const session = await fetch(`${baseUrl}/api/auth/session`, { headers: { Cookie: cookie } });
    expect(session.status).toBe(200);
    await expect(session.json()).resolves.toEqual({
      user: { username: "admin", role: "administrador" },
    });

    const summary = await fetch(`${baseUrl}/api/dashboard/resumen`, {
      headers: { Cookie: cookie },
    });
    expect(summary.status).toBe(200);
    await expect(summary.json()).resolves.toMatchObject({ miembros: 1068 });

    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");

    const expiredSession = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookie },
    });
    expect(expiredSession.status).toBe(401);
  });

  it("acepta el correo institucional y descarta espacios copiados en los bordes", async () => {
    const store = new MemoryAuthStore();
    const password = "frase-docente-segura-de-prueba-2026";
    store.account = {
      id: "2",
      username: "docente.prueba",
      passwordHash: await hashPassword(password),
      role: "administrador",
      active: true,
    };
    const baseUrl = await start(store);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "  DOCENTE.PRUEBA@utmetropolitana.edu.mx\u00a0",
        password: ` \u00a0${password}\u00a0 `,
      }),
    });

    expect(login.status).toBe(200);
    await expect(login.json()).resolves.toEqual({
      user: { username: "docente.prueba", role: "administrador" },
    });
  });
});
