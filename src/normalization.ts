import { CATEGORY_MAPS, NULL_MARKERS, type CategoryName } from "./schema.js";

export function normalizeKey(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("es-MX")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

export function optionalString(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return NULL_MARKERS.has(normalizeKey(trimmed)) ? null : trimmed;
}

export function requiredString(
  value: string | undefined,
  field: string,
  maxLength: number,
  errors: string[],
): string | null {
  const normalized = optionalString(value);
  if (normalized === null) {
    errors.push(`${field}_obligatorio`);
    return null;
  }
  if (normalized.length > maxLength) errors.push(`${field}_excede_${maxLength}`);
  return normalized;
}

export function controlledCategory(
  value: string | undefined,
  category: CategoryName,
  field: string,
  errors: string[],
): string | null {
  const normalized = optionalString(value);
  if (normalized === null) {
    errors.push(`${field}_obligatorio`);
    return null;
  }
  const map = CATEGORY_MAPS[category] as Record<string, string>;
  const result = map[normalizeKey(normalized)];
  if (!result) {
    errors.push(`${field}_categoria_invalida`);
    return null;
  }
  return result;
}

export function strictBoolean(
  value: string | undefined,
  field: string,
  errors: string[],
): boolean | null {
  const normalized = optionalString(value);
  if (normalized === null) {
    errors.push(`${field}_obligatorio`);
    return null;
  }
  const key = normalizeKey(normalized);
  if (["1", "si", "true", "verdadero"].includes(key)) return true;
  if (["0", "no", "false", "falso"].includes(key)) return false;
  errors.push(`${field}_booleano_invalido`);
  return null;
}

export function nonNegativeInteger(
  value: string | undefined,
  field: string,
  errors: string[],
): number | null {
  const normalized = optionalString(value);
  if (normalized === null) {
    errors.push(`${field}_obligatorio`);
    return null;
  }
  if (!/^\d+$/.test(normalized)) {
    errors.push(`${field}_entero_no_negativo_invalido`);
    return null;
  }
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) {
    errors.push(`${field}_fuera_de_rango`);
    return null;
  }
  return parsed;
}

export function boundedNumber(
  value: string | undefined,
  field: string,
  min: number,
  max: number,
  errors: string[],
  optional = false,
): number | null {
  const normalized = optionalString(value);
  if (normalized === null) {
    if (!optional) errors.push(`${field}_obligatorio`);
    return null;
  }
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) {
    errors.push(`${field}_numero_invalido`);
    return null;
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    errors.push(`${field}_fuera_de_rango`);
    return null;
  }
  return parsed;
}

export function parseDayMonthYear(
  value: string | undefined,
  field: string,
  errors: string[],
): string | null {
  const normalized = optionalString(value);
  if (normalized === null) {
    errors.push(`${field}_obligatorio`);
    return null;
  }
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(normalized);
  if (!match) {
    errors.push(`${field}_fecha_invalida`);
    return null;
  }
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    errors.push(`${field}_fecha_invalida`);
    return null;
  }
  return date.toISOString().slice(0, 10);
}

export function parseTimestampWithZone(
  value: string | undefined,
  errors: string[],
): string | null {
  const normalized = optionalString(value);
  if (normalized === null) {
    errors.push("timestamp_obligatorio");
    return null;
  }
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(normalized)) {
    errors.push("timestamp_sin_zona");
    return null;
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/i.exec(
    normalized,
  );
  if (!parts) {
    errors.push("timestamp_invalido");
    return null;
  }
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const hour = Number(parts[4]);
  const minute = Number(parts[5]);
  const second = Number(parts[6]);
  const offsetHour = parts[8] === undefined ? 0 : Number(parts[8]);
  const offsetMinute = parts[9] === undefined ? 0 : Number(parts[9]);
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  ) {
    errors.push("timestamp_invalido");
    return null;
  }
  const epoch = Date.parse(normalized);
  if (!Number.isFinite(epoch)) {
    errors.push("timestamp_invalido");
    return null;
  }
  return new Date(epoch).toISOString();
}

export function uniqueTags(value: string | undefined): string[] {
  const normalized = optionalString(value);
  if (normalized === null) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const rawTag of normalized.split("|")) {
    const tag = rawTag.trim();
    const key = normalizeKey(tag);
    if (key && !seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags;
}

export function mayContainPersonalLocation(text: string | null): boolean {
  if (!text) return false;
  const coordinatePattern = /[-+]?\d{1,2}\.\d{3,}\s*[,;]\s*[-+]?\d{1,3}\.\d{3,}/;
  const addressPattern = /\b(?:calle|avenida|av\.|colonia|domicilio|vivo en|mi direccion|ubicacion exacta|codigo postal|c\.?\s*p\.?)\b/i;
  return coordinatePattern.test(text) || addressPattern.test(normalizeKey(text));
}

export function stableObject(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(stableObject);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== "_id")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stableObject(child)]),
    );
  }
  return value;
}

export function sameContent(left: unknown, right: unknown): boolean {
  return JSON.stringify(stableObject(left)) === JSON.stringify(stableObject(right));
}
