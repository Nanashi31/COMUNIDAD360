import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import {
  CATEGORY_MAPS,
  REQUIRED_INTERACTION_COLUMNS,
  REQUIRED_USER_COLUMNS,
} from "./schema.js";
import {
  boundedNumber,
  controlledCategory,
  mayContainPersonalLocation,
  nonNegativeInteger,
  normalizeKey,
  optionalString,
  parseDayMonthYear,
  parseTimestampWithZone,
  requiredString,
  strictBoolean,
  uniqueTags,
} from "./normalization.js";
import type {
  CleanInteraction,
  CleanMember,
  CsvRow,
  EtlResult,
  EtlSummary,
  QuarantineEntry,
  QuarantineOrigin,
  RunOptions,
  SourceRow,
  SourceSummary,
} from "./types.js";

interface CandidateMember {
  source: SourceRow;
  clean: CleanMember;
}

interface Context {
  quarantine: QuarantineEntry[];
  summary: EtlSummary;
}

type AccountingKind = "duplicate" | "conflict" | "reject";

function emptySourceSummary(received: number): SourceSummary {
  return {
    recibidos: received,
    duplicados_exactos_descartados: 0,
    conflictos: 0,
    rechazados: 0,
    aceptados: 0,
  };
}

function count(map: Record<string, number>, key: string, amount = 1): void {
  map[key] = (map[key] ?? 0) + amount;
}

function trackCorrections(context: Context, row: CsvRow): void {
  for (const [field, value] of Object.entries(row)) {
    if (value !== value.trim()) count(context.summary.correcciones_de_campos, `${field}_espacios_extremos`);
  }
}

function assertColumns(actual: string[], expected: readonly string[], fileLabel: string): void {
  const missing = expected.filter((column) => !actual.includes(column));
  if (missing.length > 0) {
    throw new Error(`${fileLabel}: faltan columnas obligatorias: ${missing.join(", ")}`);
  }
}

async function readCsv(filePath: string, expected: readonly string[], label: string): Promise<SourceRow[]> {
  const input = await readFile(filePath, "utf8");
  let headers: string[] = [];
  const records = parse(input, {
    bom: true,
    columns: (parsedHeaders: string[]) => {
      headers = parsedHeaders;
      return parsedHeaders;
    },
    skip_empty_lines: true,
    relax_column_count: false,
    trim: false,
  }) as CsvRow[];
  assertColumns(headers, expected, label);
  return records.map((data, index) => ({ rowNumber: index + 2, data }));
}

function rawSignature(row: CsvRow): string {
  return JSON.stringify(Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))));
}

function removeExplicitGeography(record: CsvRow): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...record };
  for (const field of ["pais", "estado", "ciudad", "latitud", "longitud", "zona_horaria"]) {
    delete copy[field];
  }
  return copy;
}

function consentFromRaw(row: CsvRow): boolean | null {
  const errors: string[] = [];
  return strictBoolean(row.consentimiento_datos, "consentimiento_datos", errors);
}

function sanitizeMemberRaw(row: CsvRow): Record<string, unknown> {
  return consentFromRaw(row) === true ? { ...row } : removeExplicitGeography(row);
}

function sanitizeInteractionRaw(row: CsvRow, consentById: Map<string, boolean>): Record<string, unknown> {
  const record =
    consentById.get(row.id_usuario ?? "") === true ? { ...row } : removeExplicitGeography(row);
  if (mayContainPersonalLocation(optionalString(row.texto))) {
    record.requiere_revision_privacidad = true;
  }
  return record;
}

function addQuarantine(
  context: Context,
  origin: QuarantineOrigin,
  source: SourceRow,
  identifier: string | null,
  reasons: string[],
  record: Record<string, unknown>,
  kind: AccountingKind,
): void {
  const uniqueReasons = [...new Set(reasons)];
  context.quarantine.push({
    origen: origin,
    fila: source.rowNumber,
    identificador: identifier,
    motivos: uniqueReasons,
    registro: record,
  });
  const sourceSummary = context.summary.fuentes[origin];
  if (kind === "duplicate") sourceSummary.duplicados_exactos_descartados += 1;
  if (kind === "conflict") sourceSummary.conflictos += 1;
  if (kind === "reject") sourceSummary.rechazados += 1;
  for (const reason of uniqueReasons) count(context.summary.rechazos_por_motivo, reason);
}

function deduplicate(
  rows: SourceRow[],
  idField: "id_usuario" | "id_interaccion",
  origin: QuarantineOrigin,
  context: Context,
  sanitize: (row: CsvRow) => Record<string, unknown>,
): SourceRow[] {
  const groups = new Map<string, SourceRow[]>();
  for (const source of rows) {
    const identifier = source.data[idField] ?? "";
    const group = groups.get(identifier) ?? [];
    group.push(source);
    groups.set(identifier, group);
  }

  const candidates: SourceRow[] = [];
  for (const [identifier, group] of groups) {
    if (group.length === 1) {
      candidates.push(group[0]!);
      continue;
    }
    const signatures = new Set(group.map(({ data }) => rawSignature(data)));
    if (signatures.size === 1) {
      candidates.push(group[0]!);
      for (const duplicate of group.slice(1)) {
        addQuarantine(
          context,
          origin,
          duplicate,
          identifier || null,
          [`${idField}_duplicado_exacto`],
          sanitize(duplicate.data),
          "duplicate",
        );
      }
    } else {
      for (const conflict of group) {
        addQuarantine(
          context,
          origin,
          conflict,
          identifier || null,
          [`${idField}_contenido_contradictorio`],
          sanitize(conflict.data),
          "conflict",
        );
      }
    }
  }
  return candidates;
}

function validateIdentifier(
  raw: string | undefined,
  pattern: RegExp,
  field: string,
  errors: string[],
): string | null {
  if (!raw || !pattern.test(raw)) {
    errors.push(`${field}_formato_invalido`);
    return null;
  }
  return raw;
}

function validateMember(source: SourceRow, context: Context): CandidateMember | null {
  const row = source.data;
  const errors: string[] = [];
  trackCorrections(context, row);

  const id = validateIdentifier(row.id_usuario, /^U[0-9]{6}$/, "id_usuario", errors);
  const alias = requiredString(row.alias, "alias", 100, errors);
  const fechaIngreso = parseDayMonthYear(row.fecha_ingreso, "fecha_ingreso", errors);
  const consentimiento = strictBoolean(row.consentimiento_datos, "consentimiento_datos", errors);

  let pais = optionalString(row.pais);
  let estado = optionalString(row.estado);
  let ciudad = optionalString(row.ciudad);
  let latitud = boundedNumber(row.latitud, "latitud", -90, 90, errors, true);
  let longitud = boundedNumber(row.longitud, "longitud", -180, 180, errors, true);
  let zonaHoraria = optionalString(row.zona_horaria);

  const hadGeography = [
    pais,
    estado,
    ciudad,
    optionalString(row.latitud),
    optionalString(row.longitud),
    zonaHoraria,
  ].some((value) => value !== null);
  if (consentimiento !== true) {
    if (hadGeography) context.summary.miembros_geografia_retirada += 1;
    pais = estado = ciudad = zonaHoraria = null;
    latitud = longitud = null;
  } else {
    const placeParts = [pais, estado, ciudad].filter((value) => value !== null).length;
    if (placeParts !== 0 && placeParts !== 3) errors.push("geografia_jerarquia_incompleta");
    if (pais && pais.length > 100) errors.push("pais_excede_100");
    if (estado && estado.length > 100) errors.push("estado_excede_100");
    if (ciudad && ciudad.length > 100) errors.push("ciudad_excede_100");
    if (zonaHoraria && zonaHoraria.length > 100) errors.push("zona_horaria_excede_100");
    if ((latitud === null) !== (longitud === null)) errors.push("coordenadas_incompletas");
  }

  const rangoEdad = controlledCategory(row.rango_edad, "rango_edad", "rango_edad", errors);
  const especie = requiredString(row.especie_fursona, "especie_fursona", 50, errors);
  const interes = controlledCategory(row.interes_principal, "interes", "interes_principal", errors);
  const plataforma = controlledCategory(
    row.plataforma_principal,
    "plataforma",
    "plataforma_principal",
    errors,
  );
  const esArtista = strictBoolean(row.es_artista, "es_artista", errors);
  const estatus = controlledCategory(row.estatus, "estatus", "estatus", errors);
  const mensajes = nonNegativeInteger(row.mensajes_30d, "mensajes_30d", errors);
  const reacciones = nonNegativeInteger(row.reacciones_30d, "reacciones_30d", errors);
  const eventos = nonNegativeInteger(row.eventos_asistidos, "eventos_asistidos", errors);
  const comisiones = nonNegativeInteger(row.comisiones_compradas, "comisiones_compradas", errors);
  const sentimiento = boundedNumber(
    row.sentimiento_promedio,
    "sentimiento_promedio",
    -1,
    1,
    errors,
  );
  const ultimaActividad = parseDayMonthYear(row.ultima_actividad, "ultima_actividad", errors);
  if (fechaIngreso && ultimaActividad && ultimaActividad < fechaIngreso) {
    errors.push("ultima_actividad_anterior_fecha_ingreso");
  }

  if (errors.length > 0) {
    addQuarantine(
      context,
      "usuarios",
      source,
      id,
      errors,
      sanitizeMemberRaw(row),
      "reject",
    );
    return null;
  }

  const clean: CleanMember = {
    id_usuario: id!,
    alias: alias!,
    fecha_ingreso: fechaIngreso!,
    rango_edad: rangoEdad!,
    especie_fursona: especie!,
    interes_principal: interes!,
    plataforma_principal: plataforma!,
    es_artista: esArtista!,
    estatus: estatus!,
    consentimiento_datos: consentimiento!,
    metricas: {
      mensajes_30d: mensajes!,
      reacciones_30d: reacciones!,
      eventos_asistidos: eventos!,
      comisiones_compradas: comisiones!,
      sentimiento_promedio: sentimiento!,
      ultima_actividad: ultimaActividad!,
    },
  };
  if (consentimiento === true && pais && estado && ciudad) {
    clean.pais = pais;
    clean.estado = estado;
    clean.ciudad = ciudad;
  }
  if (consentimiento === true) {
    clean.latitud = latitud;
    clean.longitud = longitud;
    clean.zona_horaria = zonaHoraria;
  }
  if (alias !== row.alias) count(context.summary.correcciones_de_campos, "alias_normalizado");
  if (fechaIngreso !== row.fecha_ingreso) count(context.summary.correcciones_de_campos, "fecha_ingreso_iso");
  if (ultimaActividad !== row.ultima_actividad) count(context.summary.correcciones_de_campos, "ultima_actividad_iso");
  if (rangoEdad !== row.rango_edad) count(context.summary.correcciones_de_campos, "rango_edad_homologado");
  if (interes !== row.interes_principal) count(context.summary.correcciones_de_campos, "interes_homologado");
  if (plataforma !== row.plataforma_principal) count(context.summary.correcciones_de_campos, "plataforma_homologada");
  if (estatus !== row.estatus) count(context.summary.correcciones_de_campos, "estatus_homologado");
  return { source, clean };
}

function isolateAliasCollisions(candidates: CandidateMember[], context: Context): CleanMember[] {
  const groups = new Map<string, CandidateMember[]>();
  for (const candidate of candidates) {
    const key = normalizeKey(candidate.clean.alias);
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }
  const accepted: CleanMember[] = [];
  for (const group of groups.values()) {
    const distinctIds = new Set(group.map(({ clean }) => clean.id_usuario));
    if (distinctIds.size > 1) {
      for (const candidate of group) {
        addQuarantine(
          context,
          "usuarios",
          candidate.source,
          candidate.clean.id_usuario,
          ["alias_colision_entre_identificadores"],
          sanitizeMemberRaw(candidate.source.data),
          "conflict",
        );
      }
    } else {
      accepted.push(...group.map(({ clean }) => clean));
    }
  }
  return accepted;
}

function validateInteraction(
  source: SourceRow,
  membersById: Map<string, CleanMember>,
  consentById: Map<string, boolean>,
  context: Context,
): CleanInteraction | null {
  const row = source.data;
  const errors: string[] = [];
  trackCorrections(context, row);
  const id = validateIdentifier(row.id_interaccion, /^I[0-9]{7}$/, "id_interaccion", errors);
  const memberId = validateIdentifier(row.id_usuario, /^U[0-9]{6}$/, "id_usuario", errors);
  const timestamp = parseTimestampWithZone(row.timestamp, errors);
  const canal = controlledCategory(row.canal, "plataforma", "canal", errors);
  const tipo = controlledCategory(row.tipo, "tipo", "tipo", errors);
  const tema = controlledCategory(row.tema, "tema", "tema", errors);
  const sentimiento = boundedNumber(row.sentimiento, "sentimiento", -1, 1, errors);
  const idioma = controlledCategory(row.idioma, "idioma", "idioma", errors);
  const dispositivo = controlledCategory(row.dispositivo, "dispositivo", "dispositivo", errors);
  const reacciones = nonNegativeInteger(row.reacciones_recibidas, "reacciones_recibidas", errors);
  const texto = optionalString(row.texto);
  const privacyReview = mayContainPersonalLocation(texto);
  if (privacyReview) context.summary.textos_para_revision_privacidad += 1;
  if (tipo !== "reaccion" && texto === null) errors.push("texto_obligatorio_para_tipo");
  const tags = uniqueTags(row.etiquetas);
  const member = memberId ? membersById.get(memberId) : undefined;
  if (memberId && !member) errors.push("miembro_referenciado_no_disponible");

  let ubicacion: CleanInteraction["ubicacion"];
  if (member?.consentimiento_datos === true) {
    const pais = optionalString(row.pais);
    const estado = optionalString(row.estado);
    const ciudad = optionalString(row.ciudad);
    const parts = [pais, estado, ciudad].filter((value) => value !== null).length;
    if (parts !== 0 && parts !== 3) errors.push("ubicacion_interaccion_incompleta");
    if (parts === 3) ubicacion = { pais: pais!, estado: estado!, ciudad: ciudad! };
  }

  if (errors.length > 0) {
    addQuarantine(
      context,
      "interacciones",
      source,
      id,
      errors,
      sanitizeInteractionRaw(row, consentById),
      "reject",
    );
    return null;
  }

  const computedLength = texto ? Array.from(texto).length : 0;
  const interaction: CleanInteraction = {
    id_interaccion: id!,
    id_usuario: memberId!,
    timestamp: timestamp!,
    canal: canal!,
    tipo: tipo!,
    texto,
    tema: tema!,
    sentimiento: sentimiento!,
    idioma: idioma!,
    dispositivo: dispositivo!,
    longitud_texto: computedLength,
    reacciones_recibidas: reacciones!,
    etiquetas: tags,
  };
  if (ubicacion) interaction.ubicacion = ubicacion;
  if (privacyReview) {
    interaction.requiere_revision_privacidad = true;
  }
  if (timestamp !== row.timestamp) count(context.summary.correcciones_de_campos, "timestamp_convertido_utc");
  if (texto !== row.texto) count(context.summary.correcciones_de_campos, "texto_normalizado");
  if (String(computedLength) !== optionalString(row.longitud_texto)) {
    count(context.summary.correcciones_de_campos, "longitud_texto_recalculada");
  }
  const rawTags = optionalString(row.etiquetas);
  if (JSON.stringify(tags) !== JSON.stringify(rawTags ? rawTags.split("|") : [])) {
    count(context.summary.correcciones_de_campos, "etiquetas_normalizadas");
  }
  if (canal !== row.canal) count(context.summary.correcciones_de_campos, "canal_homologado");
  return interaction;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function finalizeSummary(summary: EtlSummary, quarantine: QuarantineEntry[]): void {
  summary.fuentes.total_aceptados =
    summary.fuentes.usuarios.aceptados + summary.fuentes.interacciones.aceptados;
  summary.fuentes.total_cuarentena = quarantine.length;
  const u = summary.fuentes.usuarios;
  const i = summary.fuentes.interacciones;
  summary.contabilizacion.usuarios = `${u.recibidos} = ${u.aceptados} aceptados + ${u.duplicados_exactos_descartados} duplicados + ${u.conflictos} conflictos + ${u.rechazados} rechazados`;
  summary.contabilizacion.interacciones = `${i.recibidos} = ${i.aceptados} aceptadas + ${i.duplicados_exactos_descartados} duplicadas + ${i.conflictos} conflictos + ${i.rechazados} rechazadas`;
}

export async function runEtl(options: RunOptions): Promise<EtlResult> {
  const userRows = await readCsv(options.usersCsv, REQUIRED_USER_COLUMNS, "CSV de usuarios");
  const interactionRows = await readCsv(
    options.interactionsCsv,
    REQUIRED_INTERACTION_COLUMNS,
    "CSV de interacciones",
  );
  const summary: EtlSummary = {
    generado_en: new Date().toISOString(),
    modo: options.mode ?? "local",
    fuentes: {
      usuarios: emptySourceSummary(userRows.length),
      interacciones: emptySourceSummary(interactionRows.length),
      total_recibidos: userRows.length + interactionRows.length,
      total_aceptados: 0,
      total_cuarentena: 0,
    },
    rechazos_por_motivo: {},
    correcciones_de_campos: {},
    miembros_geografia_retirada: 0,
    textos_para_revision_privacidad: 0,
    contabilizacion: { usuarios: "", interacciones: "" },
  };
  const context: Context = { quarantine: [], summary };

  const deduplicatedUsers = deduplicate(
    userRows,
    "id_usuario",
    "usuarios",
    context,
    sanitizeMemberRaw,
  );
  const validMemberCandidates = deduplicatedUsers
    .map((source) => validateMember(source, context))
    .filter((candidate): candidate is CandidateMember => candidate !== null);
  const members = isolateAliasCollisions(validMemberCandidates, context).sort((a, b) =>
    a.id_usuario.localeCompare(b.id_usuario),
  );
  summary.fuentes.usuarios.aceptados = members.length;
  const membersById = new Map(members.map((member) => [member.id_usuario, member]));
  const consentById = new Map(members.map((member) => [member.id_usuario, member.consentimiento_datos]));

  const deduplicatedInteractions = deduplicate(
    interactionRows,
    "id_interaccion",
    "interacciones",
    context,
    (row) => sanitizeInteractionRaw(row, consentById),
  );
  const interactions = deduplicatedInteractions
    .map((source) => validateInteraction(source, membersById, consentById, context))
    .filter((interaction): interaction is CleanInteraction => interaction !== null)
    .sort((a, b) => a.id_interaccion.localeCompare(b.id_interaccion));
  summary.fuentes.interacciones.aceptados = interactions.length;
  context.quarantine.sort((a, b) => a.origen.localeCompare(b.origen) || a.fila - b.fila);
  finalizeSummary(summary, context.quarantine);

  await mkdir(options.outputDir, { recursive: true });
  const outputPaths = {
    members: path.resolve(options.outputDir, "usuarios_depurados.json"),
    interactions: path.resolve(options.outputDir, "interacciones_depuradas.json"),
    quarantine: path.resolve(options.outputDir, "cuarentena.json"),
    summary: path.resolve(options.outputDir, "resumen_etl.json"),
  };
  await Promise.all([
    writeJson(outputPaths.members, members),
    writeJson(outputPaths.interactions, interactions),
    writeJson(outputPaths.quarantine, context.quarantine),
    writeJson(outputPaths.summary, summary),
  ]);

  return { members, interactions, quarantine: context.quarantine, summary, outputPaths };
}

export async function rewriteSummary(result: EtlResult): Promise<void> {
  await writeJson(result.outputPaths.summary, result.summary);
}

export const controlledValues = CATEGORY_MAPS;
