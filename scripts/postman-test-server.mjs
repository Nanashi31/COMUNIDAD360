import { createCommunityServer } from "../dist/auth/app.js";
import { hashPassword } from "../dist/auth/password.js";
import { InteractionEventBroker } from "../dist/realtime/events.js";
import { attachInteractionWebSocket } from "../dist/realtime/hub.js";
import { calculateInteractionAnalytics } from "../dist/analytics/calculations.js";

const syntheticPasswordHash = await hashPassword("Postman-fase4-segura");

class MemoryAuthStore {
  sessions = new Map();
  account = {
    id: "1",
    username: "admin",
    passwordHash: syntheticPasswordHash,
    role: "administrador",
    active: true,
  };

  async findAccount(username) { return username === this.account.username ? this.account : null; }
  async createSession(tokenHash) {
    this.sessions.set(tokenHash, { id: "1", username: "admin", role: "administrador" });
  }
  async findSession(tokenHash) { return this.sessions.get(tokenHash) ?? null; }
  async revokeSession(tokenHash) { this.sessions.delete(tokenHash); }
  async recordSuccessfulLogin() {}
  async deleteExpiredSessions() {}
  async getDashboardSummary() {
    return { miembros: 1, miembrosActivos: 1, miembrosEnRiesgo: 0, ultimaActividad: null };
  }
  async findMemberConsent(id) { return id === "U000001" ? true : null; }
  async close() {}
}

class MemoryInteractionStore {
  records = new Map();
  constructor() {
    const types = ["mensaje", "comentario", "reaccion", "respuesta_encuesta", "rsvp_evento"];
    const sentiments = [0.82, 0.55, 0.18, 0, -0.12, -0.46];
    for (let index = 0; index < 36; index += 1) {
      const timestamp = new Date(Date.UTC(2026, 10, 25 - (index % 14), (index * 5) % 24));
      const interaction = {
        id_interaccion: `I8${String(index).padStart(6, "0")}`,
        id_usuario: `U${String((index % 7) + 1).padStart(6, "0")}`,
        timestamp: timestamp.toISOString(),
        canal: index % 2 === 0 ? "Discord" : "Instagram",
        tipo: types[index % types.length],
        texto: `Interaccion sintetica ${index + 1}`,
        tema: "videojuegos",
        sentimiento: sentiments[index % sentiments.length],
        idioma: "es",
        dispositivo: "Web",
        longitud_texto: 24,
        reacciones_recibidas: (index * 3) % 11,
        etiquetas: ["demostracion"],
      };
      this.records.set(interaction.id_interaccion, interaction);
    }
  }
  async ensureIndexes() {}
  async list(filters) {
    const data = [...this.records.values()]
      .filter((item) => !filters.idUsuario || item.id_usuario === filters.idUsuario)
      .filter((item) => !filters.tipo || item.tipo === filters.tipo)
      .filter((item) => !filters.tema || item.tema === filters.tema)
      .filter((item) => !filters.desde || new Date(item.timestamp) >= filters.desde)
      .filter((item) => !filters.hasta || new Date(item.timestamp) <= filters.hasta)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    return {
      data: data.slice(filters.offset, filters.offset + filters.limit),
      total: data.length,
    };
  }
  async findById(id) { return this.records.get(id) ?? null; }
  async create(interaction) {
    if (this.records.has(interaction.id_interaccion)) return false;
    this.records.set(interaction.id_interaccion, interaction);
    return true;
  }
  async replace(id, interaction) {
    if (!this.records.has(id)) return null;
    this.records.set(id, interaction);
    return interaction;
  }
  async delete(id) { return this.records.delete(id); }
  async analytics() { return calculateInteractionAnalytics([...this.records.values()]); }
}

class MemoryAdminStore {
  members = new Map([
    ["U000001", { id_usuario: "U000001", alias: "Admin Demo", fecha_ingreso: "2026-01-10", rango_edad: "25-31", especie_fursona: "Zorro", interes: "Videojuegos", plataforma_principal: "Discord", es_artista: true, estatus: "activo", consentimiento_datos: true }],
  ]);
  metrics = new Map([
    ["U000001", { id_usuario: "U000001", alias: "Admin Demo", mensajes_30d: 24, reacciones_30d: 18, eventos_asistidos: 2, comisiones_compradas: 1, sentimiento_promedio: 0.45, ultima_actividad: "2026-11-26" }],
  ]);
  page(values, query) {
    const data = values.slice((query.page - 1) * query.limit, query.page * query.limit);
    return { data, pagination: { page: query.page, limit: query.limit, total: values.length, totalPages: Math.ceil(values.length / query.limit) } };
  }
  async listMembers(query) {
    const values = [...this.members.values()].filter((item) => !query.search || item.id_usuario.includes(query.search) || item.alias.toLowerCase().includes(query.search.toLowerCase()));
    return this.page(values, query);
  }
  async findMember(id) { return this.members.get(id) ?? null; }
  async createMember(input) {
    if (!["Videojuegos", "Arte digital"].includes(input.interes) || !["Discord", "Instagram"].includes(input.plataforma_principal)) return "catalog_missing";
    if (this.members.has(input.id_usuario)) return "duplicate";
    this.members.set(input.id_usuario, { ...input }); return "created";
  }
  async updateMember(id, input) {
    if (!this.members.has(id)) return "missing";
    if (!["Videojuegos", "Arte digital"].includes(input.interes) || !["Discord", "Instagram"].includes(input.plataforma_principal)) return "catalog_missing";
    this.members.set(id, { ...input, id_usuario: id }); return "updated";
  }
  async deactivateMember(id) {
    const item = this.members.get(id); if (!item || item.estatus === "inactivo") return false;
    this.members.set(id, { ...item, estatus: "inactivo" }); return true;
  }
  async listMetrics(query) { return this.page([...this.metrics.values()], query); }
  async updateMetrics(id, input) {
    const current = this.metrics.get(id); if (!current) return false;
    this.metrics.set(id, { ...current, ...input }); return true;
  }
  async catalogs() { return { plataformas: ["Discord", "Instagram"], intereses: ["Arte digital", "Videojuegos"], paises: ["México"] }; }
}

const realtime = new InteractionEventBroker();
const authStore = new MemoryAuthStore();
const server = createCommunityServer({
  store: authStore,
  interactions: new MemoryInteractionStore(),
  admin: new MemoryAdminStore(),
  realtime,
  sessionTtlHours: 1,
  secureCookie: false,
});
const realtimeHub = attachInteractionWebSocket(server, authStore, realtime);

const port = Number(process.env.POSTMAN_TEST_PORT ?? 3010);
server.listen(port, "127.0.0.1", () => {
  console.log(`Servidor aislado de contrato disponible en http://127.0.0.1:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void realtimeHub.close().finally(() => server.close(() => process.exit(0)));
  });
}
