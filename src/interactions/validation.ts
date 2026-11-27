import { CATEGORY_MAPS } from "../schema.js";
import type { CleanInteraction, Location } from "../types.js";
import type { InteractionFilters } from "./store.js";

const TYPES = new Set<string>(Object.values(CATEGORY_MAPS.tipo));
const THEMES = new Set<string>(Object.values(CATEGORY_MAPS.tema));
const DEVICES = new Set<string>(Object.values(CATEGORY_MAPS.dispositivo));
const BODY_KEYS = new Set([
  "id_interaccion",
  "id_usuario",
  "timestamp",
  "canal",
  "tipo",
  "texto",
  "tema",
  "sentimiento",
  "idioma",
  "dispositivo",
  "reacciones_recibidas",
  "etiquetas",
  "ubicacion",
]);

export const INTERACTION_ID = /^I[0-9]{7}$/;
const USER_ID = /^U[0-9]{6}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function location(value: unknown): Location | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (Object.keys(candidate).some((key) => !["pais", "estado", "ciudad"].includes(key))) {
    return null;
  }
  const pais = text(candidate.pais, 100);
  const estado = text(candidate.estado, 100);
  const ciudad = text(candidate.ciudad, 100);
  return pais && estado && ciudad ? { pais, estado, ciudad } : null;
}

export function parseInteraction(
  value: unknown,
  idFromPath?: string,
): CleanInteraction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (Object.keys(candidate).some((key) => !BODY_KEYS.has(key))) return null;
  const id = idFromPath ?? candidate.id_interaccion;
  if (idFromPath && candidate.id_interaccion !== undefined) return null;
  if (typeof id !== "string" || !INTERACTION_ID.test(id)) return null;
  if (typeof candidate.id_usuario !== "string" || !USER_ID.test(candidate.id_usuario)) return null;
  if (
    typeof candidate.timestamp !== "string" ||
    !ISO_INSTANT.test(candidate.timestamp) ||
    Number.isNaN(Date.parse(candidate.timestamp))
  ) return null;
  const canal = text(candidate.canal, 50);
  if (!canal || typeof candidate.tipo !== "string" || !TYPES.has(candidate.tipo)) return null;
  if (candidate.texto !== null && typeof candidate.texto !== "string") return null;
  const texto = candidate.texto === null ? null : text(candidate.texto, 2000);
  if (candidate.texto !== null && texto === null) return null;
  if (candidate.tipo !== "reaccion" && texto === null) return null;
  if (typeof candidate.tema !== "string" || !THEMES.has(candidate.tema)) return null;
  if (
    typeof candidate.sentimiento !== "number" ||
    !Number.isFinite(candidate.sentimiento) ||
    candidate.sentimiento < -1 ||
    candidate.sentimiento > 1
  ) return null;
  if (candidate.idioma !== "es") return null;
  if (typeof candidate.dispositivo !== "string" || !DEVICES.has(candidate.dispositivo)) return null;
  if (
    typeof candidate.reacciones_recibidas !== "number" ||
    !Number.isSafeInteger(candidate.reacciones_recibidas) ||
    candidate.reacciones_recibidas < 0
  ) return null;
  if (!Array.isArray(candidate.etiquetas) || candidate.etiquetas.length > 20) return null;
  const etiquetas = candidate.etiquetas.map((item) => text(item, 50));
  if (etiquetas.some((item) => item === null)) return null;
  const uniqueTags = [...new Set(etiquetas as string[])];
  if (uniqueTags.length !== etiquetas.length) return null;
  const ubicacion = candidate.ubicacion === undefined ? undefined : location(candidate.ubicacion);
  if (candidate.ubicacion !== undefined && !ubicacion) return null;

  return {
    id_interaccion: id,
    id_usuario: candidate.id_usuario,
    timestamp: new Date(candidate.timestamp).toISOString(),
    canal,
    tipo: candidate.tipo,
    texto,
    tema: candidate.tema,
    sentimiento: candidate.sentimiento,
    idioma: "es",
    dispositivo: candidate.dispositivo,
    longitud_texto: texto ? Array.from(texto).length : 0,
    reacciones_recibidas: candidate.reacciones_recibidas,
    etiquetas: uniqueTags,
    ...(ubicacion ? { ubicacion } : {}),
  };
}

function integerParameter(value: string | null, fallback: number, min: number, max: number): number | null {
  if (value === null) return fallback;
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function dateParameter(value: string | null): Date | null | undefined {
  if (value === null) return undefined;
  if (!ISO_INSTANT.test(value) || Number.isNaN(Date.parse(value))) return null;
  return new Date(value);
}

export function parseInteractionFilters(parameters: URLSearchParams): InteractionFilters | null {
  const allowed = new Set(["limit", "offset", "search", "id_usuario", "tipo", "tema", "canal", "sentimiento", "desde", "hasta", "sort", "order"]);
  if ([...parameters.keys()].some((key) => !allowed.has(key))) return null;
  const limit = integerParameter(parameters.get("limit"), 25, 1, 100);
  const offset = integerParameter(parameters.get("offset"), 0, 0, 1_000_000);
  const idUsuario = parameters.get("id_usuario") ?? undefined;
  const search = parameters.get("search")?.trim() || undefined;
  const tipo = parameters.get("tipo") ?? undefined;
  const tema = parameters.get("tema") ?? undefined;
  const canal = parameters.get("canal")?.trim() || undefined;
  const sentimiento = parameters.get("sentimiento") ?? undefined;
  const desde = dateParameter(parameters.get("desde"));
  const hasta = dateParameter(parameters.get("hasta"));
  const sort = parameters.get("sort") ?? "timestamp";
  const order = parameters.get("order") ?? "desc";
  if (
    limit === null || offset === null ||
    (idUsuario !== undefined && !USER_ID.test(idUsuario)) ||
    (search !== undefined && !USER_ID.test(search) && !INTERACTION_ID.test(search)) ||
    (tipo !== undefined && !TYPES.has(tipo)) ||
    (tema !== undefined && !THEMES.has(tema)) ||
    (canal !== undefined && canal.length > 50) ||
    (sentimiento !== undefined && !["positivo", "neutral", "negativo"].includes(sentimiento)) ||
    desde === null || hasta === null ||
    (desde && hasta && desde > hasta) ||
    !["timestamp", "id_interaccion", "tipo", "canal", "sentimiento", "reacciones_recibidas"].includes(sort) ||
    !["asc", "desc"].includes(order)
  ) return null;
  return { limit, offset, search, idUsuario, tipo, tema, canal, sentimiento: sentimiento as InteractionFilters["sentimiento"], desde, hasta, sort: sort as InteractionFilters["sort"], order: order as InteractionFilters["order"] };
}
