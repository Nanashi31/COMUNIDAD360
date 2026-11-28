import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { INTERACTION_ID, parseInteraction, parseInteractionFilters } from "../interactions/validation.js";
import type { InteractionStore } from "../interactions/store.js";
import { interactionEvent, type InteractionEventPublisher } from "../realtime/events.js";
import { verifyPassword } from "./password.js";
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  expiredSessionCookie,
  hashSessionToken,
  parseCookies,
  sessionCookie,
} from "./session.js";
import type { AuthStore, AuthenticatedUser } from "./store.js";
import type { AdminStore } from "../admin/store.js";
import { memberInput, memberQuery, metricInput, metricQuery, validUserId } from "../admin/validation.js";
import { adminEvent } from "../realtime/events.js";

interface AppOptions {
  store: AuthStore;
  interactions: InteractionStore;
  admin?: AdminStore;
  realtime?: InteractionEventPublisher;
  sessionTtlHours: number;
  secureCookie: boolean;
  publicDir?: string;
  logger?: Pick<Console, "error">;
}

interface LoginBody {
  username: string;
  password: string;
}

const INSTITUTIONAL_EMAIL_DOMAIN = "@utmetropolitana.edu.mx";
const COPIED_PASSWORD_BOUNDARY_CHARS = /^[\u00a0\u202f\ufeff]+|[\u00a0\u202f\ufeff]+$/gu;

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
} as const;

function setSecurityHeaders(response: ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.setHeader(name, value);
  }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  setSecurityHeaders(response);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function redirect(response: ServerResponse, location: string): void {
  setSecurityHeaders(response);
  response.writeHead(303, { Location: location, "Cache-Control": "no-store" });
  response.end();
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const contentType = request.headers["content-type"]?.split(";", 1)[0];
  if (contentType !== "application/json") throw new Error("content_type");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 10_000) throw new Error("body_too_large");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("invalid_json");
  }
}

function loginBody(value: unknown): LoginBody | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.username !== "string" || typeof candidate.password !== "string") {
    return null;
  }
  const identifier = candidate.username.trim().toLowerCase();
  const username = identifier.endsWith(INSTITUTIONAL_EMAIL_DOMAIN)
    ? identifier.slice(0, -INSTITUTIONAL_EMAIL_DOMAIN.length)
    : identifier;
  const password = candidate.password.replace(COPIED_PASSWORD_BOUNDARY_CHARS, "");
  if (!/^[a-z0-9._-]{3,100}$/.test(username)) return null;
  if (password.length === 0 || password.length > 256) return null;
  return { username, password };
}

function requestIp(request: IncomingMessage): string {
  return request.socket.remoteAddress ?? "desconocida";
}

class LoginRateLimiter {
  private readonly attempts = new Map<string, { count: number; startedAt: number }>();
  private readonly windowMs = 15 * 60 * 1000;
  private readonly limit = 5;

  isBlocked(key: string, now = Date.now()): boolean {
    const current = this.attempts.get(key);
    if (!current || now - current.startedAt >= this.windowMs) {
      if (current) this.attempts.delete(key);
      return false;
    }
    return current.count >= this.limit;
  }

  fail(key: string, now = Date.now()): void {
    const current = this.attempts.get(key);
    if (!current || now - current.startedAt >= this.windowMs) {
      this.attempts.set(key, { count: 1, startedAt: now });
    } else {
      current.count += 1;
    }
  }

  reset(key: string): void {
    this.attempts.delete(key);
  }
}

async function authenticatedUser(
  request: IncomingMessage,
  store: AuthStore,
): Promise<AuthenticatedUser | null> {
  const token = parseCookies(request.headers.cookie).get(SESSION_COOKIE_NAME);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return store.findSession(hashSessionToken(token));
}

async function serveFile(
  response: ServerResponse,
  filePath: string,
  contentType: string,
  noStore = false,
): Promise<void> {
  const content = await readFile(filePath);
  setSecurityHeaders(response);
  response.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": noStore ? "no-store" : "public, max-age=300",
  });
  response.end(content);
}

function isAdmin(user: AuthenticatedUser): boolean {
  return user.role.trim().toLowerCase() === "administrador";
}

export function createCommunityServer(options: AppOptions): Server {
  const publicDir = options.publicDir ?? path.resolve(process.cwd(), "public");
  const logger = options.logger ?? console;
  const ttlSeconds = options.sessionTtlHours * 60 * 60;
  const limiter = new LoginRateLimiter();
  let cleanupCounter = 0;

  return createServer(async (request, response) => {
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? "/", "http://localhost");
    try {
      if (method === "GET" && url.pathname === "/") {
        redirect(response, (await authenticatedUser(request, options.store)) ? "/dashboard" : "/login");
        return;
      }

      if (method === "GET" && url.pathname === "/login") {
        if (await authenticatedUser(request, options.store)) {
          redirect(response, "/dashboard");
          return;
        }
        await serveFile(response, path.join(publicDir, "login.html"), "text/html; charset=utf-8", true);
        return;
      }

      if (method === "GET" && url.pathname === "/dashboard") {
        if (!(await authenticatedUser(request, options.store))) {
          redirect(response, "/login");
          return;
        }
        await serveFile(
          response,
          path.join(publicDir, "dashboard.html"),
          "text/html; charset=utf-8",
          true,
        );
        return;
      }

      const assets: Record<string, [string, string]> = {
        "/assets/styles.css": ["styles.css", "text/css; charset=utf-8"],
        "/assets/login.js": ["login.js", "text/javascript; charset=utf-8"],
        "/assets/dashboard.js": ["dashboard.js", "text/javascript; charset=utf-8"],
      };
      const asset = assets[url.pathname];
      if (method === "GET" && asset) {
        const [file, contentType] = asset;
        await serveFile(response, path.join(publicDir, file), contentType);
        return;
      }

      if (method === "POST" && url.pathname === "/api/auth/login") {
        const ip = requestIp(request);
        if (limiter.isBlocked(ip)) {
          response.setHeader("Retry-After", "900");
          json(response, 429, { error: "Demasiados intentos. Intenta nuevamente mas tarde." });
          return;
        }
        let body: LoginBody | null = null;
        try {
          body = loginBody(await readJson(request));
        } catch {
          json(response, 400, { error: "Solicitud JSON invalida." });
          return;
        }
        if (!body) {
          json(response, 400, { error: "Usuario o contrasena con formato invalido." });
          return;
        }
        const account = await options.store.findAccount(body.username);
        const valid = account?.active && (await verifyPassword(body.password, account.passwordHash));
        if (!account || !valid) {
          limiter.fail(ip);
          json(response, 401, { error: "Credenciales invalidas." });
          return;
        }
        const token = createSessionToken();
        const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
        await options.store.createSession(hashSessionToken(token), account.id, expiresAt);
        await options.store.recordSuccessfulLogin(account.id);
        limiter.reset(ip);
        cleanupCounter += 1;
        if (cleanupCounter % 20 === 0) void options.store.deleteExpiredSessions().catch(() => undefined);
        response.setHeader(
          "Set-Cookie",
          sessionCookie(token, { secure: options.secureCookie, maxAgeSeconds: ttlSeconds }),
        );
        json(response, 200, {
          user: { username: account.username, role: account.role },
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/auth/logout") {
        const token = parseCookies(request.headers.cookie).get(SESSION_COOKIE_NAME);
        if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
          await options.store.revokeSession(hashSessionToken(token));
        }
        response.setHeader("Set-Cookie", expiredSessionCookie(options.secureCookie));
        setSecurityHeaders(response);
        response.writeHead(204, { "Cache-Control": "no-store" });
        response.end();
        return;
      }

      if (method === "GET" && url.pathname === "/api/auth/session") {
        const user = await authenticatedUser(request, options.store);
        if (!user) {
          json(response, 401, { error: "Autenticacion requerida." });
          return;
        }
        json(response, 200, { user: { username: user.username, role: user.role } });
        return;
      }

      if (url.pathname === "/api/interacciones") {
        const user = await authenticatedUser(request, options.store);
        if (!user) {
          json(response, 401, { error: "Autenticacion requerida." });
          return;
        }
        if (method === "GET") {
          const filters = parseInteractionFilters(url.searchParams);
          if (!filters) {
            json(response, 400, { error: "Parametros de consulta invalidos." });
            return;
          }
          const page = await options.interactions.list(filters);
          json(response, 200, {
            data: page.data,
            pagination: { limit: filters.limit, offset: filters.offset, total: page.total },
          });
          return;
        }
        if (method === "POST") {
          if (!isAdmin(user)) { json(response, 403, { error: "Se requiere el rol administrador." }); return; }
          let body: unknown;
          try {
            body = await readJson(request);
          } catch {
            json(response, 400, { error: "Solicitud JSON invalida." });
            return;
          }
          const interaction = parseInteraction(body);
          if (!interaction) {
            json(response, 400, { error: "Los datos de la interaccion son invalidos." });
            return;
          }
          const consent = await options.store.findMemberConsent(interaction.id_usuario);
          if (consent === null) {
            json(response, 422, { error: "El usuario indicado no existe." });
            return;
          }
          if (interaction.ubicacion && !consent) {
            json(response, 422, { error: "El usuario no autorizo almacenar su ubicacion." });
            return;
          }
          if (!(await options.interactions.create(interaction))) {
            json(response, 409, { error: "Ya existe una interaccion con ese identificador." });
            return;
          }
          options.realtime?.publish(interactionEvent("interaccion.creada", interaction));
          response.setHeader("Location", `/api/interacciones/${interaction.id_interaccion}`);
          json(response, 201, interaction);
          return;
        }
        response.setHeader("Allow", "GET, POST");
        json(response, 405, { error: "Metodo no permitido." });
        return;
      }

      const interactionMatch = /^\/api\/interacciones\/([^/]+)$/.exec(url.pathname);
      if (interactionMatch) {
        const user = await authenticatedUser(request, options.store);
        if (!user) {
          json(response, 401, { error: "Autenticacion requerida." });
          return;
        }
        const id = interactionMatch[1];
        if (!id || !INTERACTION_ID.test(id)) {
          json(response, 400, { error: "Identificador de interaccion invalido." });
          return;
        }
        if (method === "GET") {
          const interaction = await options.interactions.findById(id);
          if (!interaction) {
            json(response, 404, { error: "Interaccion no encontrada." });
            return;
          }
          json(response, 200, interaction);
          return;
        }
        if (method === "PUT") {
          if (!isAdmin(user)) { json(response, 403, { error: "Se requiere el rol administrador." }); return; }
          let body: unknown;
          try {
            body = await readJson(request);
          } catch {
            json(response, 400, { error: "Solicitud JSON invalida." });
            return;
          }
          const interaction = parseInteraction(body, id);
          if (!interaction) {
            json(response, 400, { error: "Los datos de la interaccion son invalidos." });
            return;
          }
          const consent = await options.store.findMemberConsent(interaction.id_usuario);
          if (consent === null) {
            json(response, 422, { error: "El usuario indicado no existe." });
            return;
          }
          if (interaction.ubicacion && !consent) {
            json(response, 422, { error: "El usuario no autorizo almacenar su ubicacion." });
            return;
          }
          const replaced = await options.interactions.replace(id, interaction);
          if (!replaced) {
            json(response, 404, { error: "Interaccion no encontrada." });
            return;
          }
          options.realtime?.publish(interactionEvent("interaccion.actualizada", replaced));
          json(response, 200, replaced);
          return;
        }
        if (method === "DELETE") {
          if (!isAdmin(user)) { json(response, 403, { error: "Se requiere el rol administrador." }); return; }
          const existing = await options.interactions.findById(id);
          if (!existing || !(await options.interactions.delete(id))) {
            json(response, 404, { error: "Interaccion no encontrada." });
            return;
          }
          options.realtime?.publish(interactionEvent("interaccion.eliminada", existing));
          setSecurityHeaders(response);
          response.writeHead(204, { "Cache-Control": "no-store" });
          response.end();
          return;
        }
        response.setHeader("Allow", "GET, PUT, DELETE");
        json(response, 405, { error: "Metodo no permitido." });
        return;
      }

      if (method === "GET" && url.pathname === "/api/dashboard/resumen") {
        if (!(await authenticatedUser(request, options.store))) {
          json(response, 401, { error: "Autenticacion requerida." });
          return;
        }
        json(response, 200, await options.store.getDashboardSummary());
        return;
      }

      if (method === "GET" && url.pathname === "/api/dashboard/analitica") {
        if (!(await authenticatedUser(request, options.store))) {
          json(response, 401, { error: "Autenticacion requerida." });
          return;
        }
        json(response, 200, await options.interactions.analytics());
        return;
      }

      if (url.pathname === "/api/catalogos" && method === "GET") {
        const user = await authenticatedUser(request, options.store);
        if (!user) { json(response, 401, { error: "Autenticacion requerida." }); return; }
        if (!options.admin) { json(response, 503, { error: "Modulo administrativo no disponible." }); return; }
        json(response, 200, await options.admin.catalogs()); return;
      }

      if (url.pathname === "/api/miembros") {
        const user = await authenticatedUser(request, options.store);
        if (!user) { json(response, 401, { error: "Autenticacion requerida." }); return; }
        if (!options.admin) { json(response, 503, { error: "Modulo administrativo no disponible." }); return; }
        if (method === "GET") {
          const query = memberQuery(url.searchParams); if (!query) { json(response, 400, { error: "Parametros de consulta invalidos." }); return; }
          json(response, 200, await options.admin.listMembers(query)); return;
        }
        if (method === "POST") {
          if (!isAdmin(user)) { json(response, 403, { error: "Se requiere el rol administrador." }); return; }
          let value: unknown; try { value = await readJson(request); } catch { json(response, 400, { error: "Solicitud JSON invalida." }); return; }
          const input = memberInput(value); if (!input) { json(response, 400, { error: "Los datos del miembro son invalidos." }); return; }
          const result = await options.admin.createMember(input);
          if (result === "duplicate") { json(response, 409, { error: "Ya existe un miembro con ese identificador." }); return; }
          if (result === "catalog_missing") { json(response, 422, { error: "El interes o la plataforma no existen." }); return; }
          options.realtime?.publish(adminEvent("miembro.creado", { id_usuario: input.id_usuario }));
          response.setHeader("Location", `/api/miembros/${input.id_usuario}`); json(response, 201, await options.admin.findMember(input.id_usuario)); return;
        }
        response.setHeader("Allow", "GET, POST"); json(response, 405, { error: "Metodo no permitido." }); return;
      }

      const memberMatch = /^\/api\/miembros\/([^/]+)$/.exec(url.pathname);
      if (memberMatch) {
        const user = await authenticatedUser(request, options.store); const id = memberMatch[1] ?? "";
        if (!user) { json(response, 401, { error: "Autenticacion requerida." }); return; }
        if (!options.admin) { json(response, 503, { error: "Modulo administrativo no disponible." }); return; }
        if (!validUserId(id)) { json(response, 400, { error: "Identificador de miembro invalido." }); return; }
        if (method === "GET") { const item=await options.admin.findMember(id); if(!item){json(response,404,{error:"Miembro no encontrado."});return;} json(response,200,item); return; }
        if (!isAdmin(user)) { json(response, 403, { error: "Se requiere el rol administrador." }); return; }
        if (method === "PUT") {
          let value: unknown; try { value=await readJson(request); } catch { json(response,400,{error:"Solicitud JSON invalida."});return; }
          const input=memberInput(value,id); if(!input){json(response,400,{error:"Los datos del miembro son invalidos."});return;}
          const result=await options.admin.updateMember(id,input); if(result==="missing"){json(response,404,{error:"Miembro no encontrado."});return;} if(result==="catalog_missing"){json(response,422,{error:"El interes o la plataforma no existen."});return;}
          options.realtime?.publish(adminEvent("miembro.actualizado",{id_usuario:id})); json(response,200,await options.admin.findMember(id)); return;
        }
        if(method==="DELETE") { if(!(await options.admin.deactivateMember(id))){json(response,404,{error:"Miembro no encontrado o ya inactivo."});return;} options.realtime?.publish(adminEvent("miembro.desactivado",{id_usuario:id})); response.writeHead(204,{"Cache-Control":"no-store"});response.end();return; }
        response.setHeader("Allow","GET, PUT, DELETE"); json(response,405,{error:"Metodo no permitido."});return;
      }

      if (url.pathname === "/api/metricas" && method === "GET") {
        const user=await authenticatedUser(request,options.store); if(!user){json(response,401,{error:"Autenticacion requerida."});return;} if(!options.admin){json(response,503,{error:"Modulo administrativo no disponible."});return;}
        const query=metricQuery(url.searchParams); if(!query){json(response,400,{error:"Parametros de consulta invalidos."});return;} json(response,200,await options.admin.listMetrics(query));return;
      }
      const metricMatch=/^\/api\/metricas\/([^/]+)$/.exec(url.pathname);
      if(metricMatch && method==="PUT") {
        const user=await authenticatedUser(request,options.store); const id=metricMatch[1]??""; if(!user){json(response,401,{error:"Autenticacion requerida."});return;} if(!isAdmin(user)){json(response,403,{error:"Se requiere el rol administrador."});return;} if(!options.admin){json(response,503,{error:"Modulo administrativo no disponible."});return;} if(!validUserId(id)){json(response,400,{error:"Identificador de miembro invalido."});return;}
        let value:unknown;try{value=await readJson(request);}catch{json(response,400,{error:"Solicitud JSON invalida."});return;} const input=metricInput(value);if(!input){json(response,400,{error:"Los datos de metricas son invalidos."});return;} if(!(await options.admin.updateMetrics(id,input))){json(response,404,{error:"Metricas no encontradas."});return;}
        options.realtime?.publish(adminEvent("metricas.actualizadas",{id_usuario:id})); json(response,200,{id_usuario:id,...input});return;
      }

      json(response, 404, { error: "Ruta no encontrada." });
    } catch (error) {
      logger.error("Error al atender la solicitud", error);
      if (!response.headersSent) {
        json(response, 503, { error: "Servicio temporalmente no disponible." });
      } else {
        response.end();
      }
    }
  });
}
