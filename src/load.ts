import type { PoolClient } from "pg";
import pg from "pg";
import { MongoClient, type Collection, type Document } from "mongodb";
import { sameContent, stableObject } from "./normalization.js";
import type { CleanInteraction, CleanMember, LoadSummary } from "./types.js";

const { Pool } = pg;

export class LoadError extends Error {
  constructor(
    message: string,
    public readonly loadSummary: LoadSummary,
  ) {
    super(message);
    this.name = "LoadError";
  }
}

function initialSummary(): LoadSummary {
  return {
    ejecutada: true,
    estado: "fallida",
    postgres: {
      confirmada: false,
      miembros_insertados: 0,
      miembros_existentes: 0,
      conflictos: 0,
    },
    mongodb: {
      intentada: false,
      interacciones_insertadas: 0,
      interacciones_existentes: 0,
      conflictos: 0,
      indice_unico_verificado: false,
    },
    pendiente: [],
  };
}

function requireEnvironment(): { databaseUrl: string; mongoUri: string; mongoDb: string } {
  const missing = ["DATABASE_URL", "MONGODB_URI", "MONGODB_DB"].filter(
    (name) => !process.env[name]?.trim(),
  );
  if (missing.length > 0) {
    throw new Error(`Faltan variables de entorno para carga: ${missing.join(", ")}`);
  }
  return {
    databaseUrl: process.env.DATABASE_URL!,
    mongoUri: process.env.MONGODB_URI!,
    mongoDb: process.env.MONGODB_DB!,
  };
}

async function resolveSimpleCatalog(
  client: PoolClient,
  table: "pais" | "interes" | "plataforma",
  idColumn: "id_pais" | "id_interes" | "id_plataforma",
  name: string,
): Promise<number> {
  await client.query(`INSERT INTO ${table} (nombre) VALUES ($1) ON CONFLICT (nombre) DO NOTHING`, [name]);
  const result = await client.query<{ id: number }>(
    `SELECT ${idColumn} AS id FROM ${table} WHERE nombre = $1`,
    [name],
  );
  if (!result.rows[0]) throw new Error(`No se pudo resolver catalogo ${table}`);
  return result.rows[0].id;
}

async function resolveCity(client: PoolClient, member: CleanMember): Promise<number | null> {
  if (!member.pais || !member.estado || !member.ciudad) return null;
  const countryId = await resolveSimpleCatalog(client, "pais", "id_pais", member.pais);
  await client.query(
    "INSERT INTO estado (id_pais, nombre) VALUES ($1, $2) ON CONFLICT (id_pais, nombre) DO NOTHING",
    [countryId, member.estado],
  );
  const stateResult = await client.query<{ id_estado: number }>(
    "SELECT id_estado FROM estado WHERE id_pais = $1 AND nombre = $2",
    [countryId, member.estado],
  );
  const stateId = stateResult.rows[0]?.id_estado;
  if (!stateId) throw new Error("No se pudo resolver catalogo estado");
  await client.query(
    "INSERT INTO ciudad (id_estado, nombre) VALUES ($1, $2) ON CONFLICT (id_estado, nombre) DO NOTHING",
    [stateId, member.ciudad],
  );
  const cityResult = await client.query<{ id_ciudad: number }>(
    "SELECT id_ciudad FROM ciudad WHERE id_estado = $1 AND nombre = $2",
    [stateId, member.ciudad],
  );
  const cityId = cityResult.rows[0]?.id_ciudad;
  if (!cityId) throw new Error("No se pudo resolver catalogo ciudad");
  return cityId;
}

function dateOnly(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function numberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

async function loadPostgres(
  client: PoolClient,
  members: CleanMember[],
  summary: LoadSummary,
): Promise<Set<string>> {
  const conflictIds = new Set<string>();
  if (members.length === 0) return conflictIds;

  const interests = [...new Set(members.map((member) => member.interes_principal))];
  const platforms = [...new Set(members.map((member) => member.plataforma_principal))];
  const locations = members
    .filter(
      (member): member is CleanMember & { pais: string; estado: string; ciudad: string } =>
        member.consentimiento_datos && Boolean(member.pais && member.estado && member.ciudad),
    )
    .map(({ pais, estado, ciudad }) => ({ pais, estado, ciudad }));

  await client.query(
    `INSERT INTO interes (nombre)
     SELECT DISTINCT value FROM jsonb_array_elements_text($1::jsonb)
     ON CONFLICT (nombre) DO NOTHING`,
    [JSON.stringify(interests)],
  );
  console.log("PostgreSQL: catalogo interes resuelto.");
  await client.query(
    `INSERT INTO plataforma (nombre)
     SELECT DISTINCT value FROM jsonb_array_elements_text($1::jsonb)
     ON CONFLICT (nombre) DO NOTHING`,
    [JSON.stringify(platforms)],
  );
  console.log("PostgreSQL: catalogo plataforma resuelto.");
  if (locations.length > 0) {
    const locationJson = JSON.stringify(locations);
    await client.query(
      `INSERT INTO pais (nombre)
       SELECT DISTINCT x.pais
       FROM jsonb_to_recordset($1::jsonb) AS x(pais text, estado text, ciudad text)
       ON CONFLICT (nombre) DO NOTHING`,
      [locationJson],
    );
    console.log("PostgreSQL: catalogo pais resuelto.");
    await client.query(
      `INSERT INTO estado (id_pais, nombre)
       SELECT DISTINCT p.id_pais, x.estado
       FROM jsonb_to_recordset($1::jsonb) AS x(pais text, estado text, ciudad text)
       JOIN pais p ON p.nombre = x.pais
       ON CONFLICT (id_pais, nombre) DO NOTHING`,
      [locationJson],
    );
    console.log("PostgreSQL: catalogo estado resuelto.");
    await client.query(
      `INSERT INTO ciudad (id_estado, nombre)
       SELECT DISTINCT e.id_estado, x.ciudad
       FROM jsonb_to_recordset($1::jsonb) AS x(pais text, estado text, ciudad text)
       JOIN pais p ON p.nombre = x.pais
       JOIN estado e ON e.id_pais = p.id_pais AND e.nombre = x.estado
       ON CONFLICT (id_estado, nombre) DO NOTHING`,
      [locationJson],
    );
    console.log("PostgreSQL: catalogo ciudad resuelto.");
  }

  const interestRows = await client.query<{ id_interes: number; nombre: string }>(
    "SELECT id_interes, nombre FROM interes WHERE nombre = ANY($1::text[])",
    [interests],
  );
  const platformRows = await client.query<{ id_plataforma: number; nombre: string }>(
    "SELECT id_plataforma, nombre FROM plataforma WHERE nombre = ANY($1::text[])",
    [platforms],
  );
  const cityRows = locations.length
    ? await client.query<{ id_ciudad: number; pais: string; estado: string; ciudad: string }>(
        `SELECT c.id_ciudad, p.nombre AS pais, e.nombre AS estado, c.nombre AS ciudad
         FROM ciudad c
         JOIN estado e ON e.id_estado = c.id_estado
         JOIN pais p ON p.id_pais = e.id_pais
         WHERE p.nombre = ANY($1::text[])`,
        [[...new Set(locations.map(({ pais }) => pais))]],
      )
    : { rows: [] };
  console.log("PostgreSQL: identificadores de catalogos verificados.");
  const interestIds = new Map(interestRows.rows.map((row) => [row.nombre, row.id_interes]));
  const platformIds = new Map(platformRows.rows.map((row) => [row.nombre, row.id_plataforma]));
  const cityIds = new Map(
    cityRows.rows.map((row) => [`${row.pais}\u0000${row.estado}\u0000${row.ciudad}`, row.id_ciudad]),
  );

  const prepared = members.map((member) => {
    const idInteres = interestIds.get(member.interes_principal);
    const idPlataforma = platformIds.get(member.plataforma_principal);
    const idCiudad =
      member.pais && member.estado && member.ciudad
        ? cityIds.get(`${member.pais}\u0000${member.estado}\u0000${member.ciudad}`)
        : null;
    if (!idInteres || !idPlataforma || (member.ciudad && !idCiudad)) {
      throw new Error(`No se pudieron resolver catalogos para ${member.id_usuario}`);
    }
    return {
      member,
      sql: {
        id_usuario: member.id_usuario,
        alias: member.alias,
        fecha_ingreso: member.fecha_ingreso,
        id_ciudad: idCiudad ?? null,
        latitud: member.latitud ?? null,
        longitud: member.longitud ?? null,
        zona_horaria: member.zona_horaria ?? null,
        rango_edad: member.rango_edad,
        especie_fursona: member.especie_fursona,
        id_interes: idInteres,
        id_plataforma: idPlataforma,
        es_artista: member.es_artista,
        estatus: member.estatus,
        consentimiento_datos: member.consentimiento_datos,
      },
    };
  });

  const ids = members.map(({ id_usuario }) => id_usuario);
  const existing = await client.query(
    `SELECT m.id_usuario, m.alias, m.fecha_ingreso, m.id_ciudad, m.latitud, m.longitud,
            m.zona_horaria, m.rango_edad, m.especie_fursona, m.id_interes,
            m.id_plataforma, m.es_artista, m.estatus, m.consentimiento_datos,
            mm.id_usuario AS metricas_id_usuario, mm.mensajes_30d, mm.reacciones_30d,
            mm.eventos_asistidos, mm.comisiones_compradas, mm.sentimiento_promedio,
            mm.ultima_actividad
       FROM miembro m
       LEFT JOIN metricas_miembro mm ON mm.id_usuario = m.id_usuario
      WHERE m.id_usuario = ANY($1::varchar[])`,
    [ids],
  );
  console.log("PostgreSQL: miembros existentes comparados.");
  const existingById = new Map(
    (existing.rows as Record<string, unknown>[]).map((row) => [String(row.id_usuario), row]),
  );
  const newMembers: Record<string, unknown>[] = [];
  const metricsToInsert: Record<string, unknown>[] = [];
  for (const item of prepared) {
    const current = existingById.get(item.member.id_usuario);
    if (!current) {
      newMembers.push(item.sql);
      metricsToInsert.push({ id_usuario: item.member.id_usuario, ...item.member.metricas });
      summary.postgres.miembros_insertados += 1;
      continue;
    }
    const actualMember = {
      id_usuario: String(current.id_usuario),
      alias: String(current.alias),
      fecha_ingreso: dateOnly(current.fecha_ingreso),
      id_ciudad: numberOrNull(current.id_ciudad),
      latitud: numberOrNull(current.latitud),
      longitud: numberOrNull(current.longitud),
      zona_horaria: current.zona_horaria ?? null,
      rango_edad: String(current.rango_edad),
      especie_fursona: String(current.especie_fursona),
      id_interes: Number(current.id_interes),
      id_plataforma: Number(current.id_plataforma),
      es_artista: Boolean(current.es_artista),
      estatus: String(current.estatus),
      consentimiento_datos: Boolean(current.consentimiento_datos),
    };
    const hasMetrics = current.metricas_id_usuario !== null;
    const actualMetrics = hasMetrics
      ? {
          mensajes_30d: Number(current.mensajes_30d),
          reacciones_30d: Number(current.reacciones_30d),
          eventos_asistidos: Number(current.eventos_asistidos),
          comisiones_compradas: Number(current.comisiones_compradas),
          sentimiento_promedio: Number(current.sentimiento_promedio),
          ultima_actividad: dateOnly(current.ultima_actividad),
        }
      : null;
    if (
      !sameContent(actualMember, item.sql) ||
      (actualMetrics !== null && !sameContent(actualMetrics, item.member.metricas))
    ) {
      conflictIds.add(item.member.id_usuario);
      summary.postgres.conflictos += 1;
      continue;
    }
    if (!hasMetrics) {
      metricsToInsert.push({ id_usuario: item.member.id_usuario, ...item.member.metricas });
    }
    summary.postgres.miembros_existentes += 1;
  }

  if (newMembers.length > 0) {
    await client.query(
      `INSERT INTO miembro
         (id_usuario, alias, fecha_ingreso, id_ciudad, latitud, longitud, zona_horaria,
          rango_edad, especie_fursona, id_interes, id_plataforma, es_artista, estatus,
          consentimiento_datos)
       SELECT x.id_usuario, x.alias, x.fecha_ingreso, x.id_ciudad, x.latitud, x.longitud,
              x.zona_horaria, x.rango_edad, x.especie_fursona, x.id_interes,
              x.id_plataforma, x.es_artista, x.estatus, x.consentimiento_datos
       FROM jsonb_to_recordset($1::jsonb) AS x(
         id_usuario varchar, alias varchar, fecha_ingreso date, id_ciudad integer,
         latitud numeric, longitud numeric, zona_horaria varchar, rango_edad varchar,
         especie_fursona varchar, id_interes integer, id_plataforma integer,
         es_artista boolean, estatus varchar, consentimiento_datos boolean)`,
      [JSON.stringify(newMembers)],
    );
    console.log("PostgreSQL: lote de miembros insertado.");
  }
  if (metricsToInsert.length > 0) {
    await client.query(
      `INSERT INTO metricas_miembro
         (id_usuario, mensajes_30d, reacciones_30d, eventos_asistidos,
          comisiones_compradas, sentimiento_promedio, ultima_actividad)
       SELECT x.id_usuario, x.mensajes_30d, x.reacciones_30d, x.eventos_asistidos,
              x.comisiones_compradas, x.sentimiento_promedio, x.ultima_actividad
       FROM jsonb_to_recordset($1::jsonb) AS x(
         id_usuario varchar, mensajes_30d integer, reacciones_30d integer,
         eventos_asistidos integer, comisiones_compradas integer,
         sentimiento_promedio numeric, ultima_actividad date)`,
      [JSON.stringify(metricsToInsert)],
    );
    console.log("PostgreSQL: lote de metricas insertado.");
  }
  return conflictIds;
}

async function readCurrentConsent(
  client: PoolClient,
  ids: string[],
): Promise<Map<string, boolean>> {
  if (ids.length === 0) return new Map();
  const result = await client.query<{ id_usuario: string; consentimiento_datos: boolean }>(
    "SELECT id_usuario, consentimiento_datos FROM miembro WHERE id_usuario = ANY($1::varchar[])",
    [ids],
  );
  return new Map(result.rows.map((row) => [row.id_usuario, row.consentimiento_datos]));
}

async function verifyPostgresCommit(client: PoolClient, members: CleanMember[]): Promise<void> {
  if (members.length === 0) return;
  const ids = members.map(({ id_usuario }) => id_usuario);
  const result = await client.query<{
    miembros: number;
    metricas: number;
    violaciones_privacidad: number;
  }>(
    `SELECT
       COUNT(DISTINCT m.id_usuario)::int AS miembros,
       COUNT(DISTINCT mm.id_usuario)::int AS metricas,
       COUNT(*) FILTER (
         WHERE m.consentimiento_datos = FALSE
           AND (m.id_ciudad IS NOT NULL OR m.latitud IS NOT NULL
                OR m.longitud IS NOT NULL OR m.zona_horaria IS NOT NULL)
       )::int AS violaciones_privacidad
     FROM miembro m
     LEFT JOIN metricas_miembro mm ON mm.id_usuario = m.id_usuario
     WHERE m.id_usuario = ANY($1::varchar[])`,
    [ids],
  );
  const verification = result.rows[0];
  if (!verification || verification.miembros !== members.length || verification.metricas !== members.length) {
    throw new Error("La verificacion posterior al COMMIT de PostgreSQL no coincide con el lote limpio");
  }
  if (verification.violaciones_privacidad !== 0) {
    throw new Error("PostgreSQL conserva geografia sin consentimiento; se requiere una accion explicita");
  }
}

function mongoDocument(interaction: CleanInteraction, currentConsent: boolean): Document {
  const document: Document = {
    ...interaction,
    timestamp: new Date(interaction.timestamp),
  };
  if (!currentConsent) delete document.ubicacion;
  return document;
}

async function assertNoUnauthorizedStoredGeography(
  collection: Collection,
  pgClient: PoolClient,
): Promise<void> {
  const ids = (await collection.distinct("id_usuario", { ubicacion: { $exists: true } })).filter(
    (value): value is string => typeof value === "string",
  );
  if (ids.length === 0) return;
  const consent = await readCurrentConsent(pgClient, ids);
  const unauthorized = ids.filter((id) => consent.get(id) !== true);
  if (unauthorized.length > 0) {
    throw new Error(
      `MongoDB contiene geografia no autorizada para ${unauthorized.length} usuario(s); requiere una accion explicita antes de continuar`,
    );
  }
}

async function loadMongo(
  collection: Collection,
  pgClient: PoolClient,
  interactions: CleanInteraction[],
  summary: LoadSummary,
): Promise<void> {
  summary.mongodb.intentada = true;
  await collection.createIndex({ id_interaccion: 1 }, { unique: true, name: "uq_id_interaccion" });
  summary.mongodb.indice_unico_verificado = true;
  await assertNoUnauthorizedStoredGeography(collection, pgClient);

  const userIds = [...new Set(interactions.map(({ id_usuario }) => id_usuario))];
  const consent = await readCurrentConsent(pgClient, userIds);
  const missing = userIds.filter((id) => !consent.has(id));
  if (missing.length > 0) {
    throw new Error(`No se pudieron verificar ${missing.length} referencias en PostgreSQL`);
  }

  const ids = interactions.map(({ id_interaccion }) => id_interaccion);
  const existing = ids.length
    ? await collection.find({ id_interaccion: { $in: ids } }).toArray()
    : [];
  const existingById = new Map(existing.map((document) => [String(document.id_interaccion), document]));
  const toInsert: Document[] = [];
  for (const interaction of interactions) {
    const document = mongoDocument(interaction, consent.get(interaction.id_usuario) === true);
    const current = existingById.get(interaction.id_interaccion);
    if (!current) {
      toInsert.push(document);
    } else if (sameContent(stableObject(current), stableObject(document))) {
      summary.mongodb.interacciones_existentes += 1;
    } else {
      summary.mongodb.conflictos += 1;
    }
  }
  if (toInsert.length > 0) {
    const result = await collection.insertMany(toInsert, { ordered: false });
    summary.mongodb.interacciones_insertadas = result.insertedCount;
  }
}

export async function loadCleanData(
  members: CleanMember[],
  interactions: CleanInteraction[],
): Promise<LoadSummary> {
  const summary = initialSummary();
  let environment: ReturnType<typeof requireEnvironment>;
  try {
    environment = requireEnvironment();
  } catch (error) {
    summary.pendiente.push("Configurar variables de entorno y reintentar la carga completa");
    throw new LoadError((error as Error).message, summary);
  }

  const pool = new Pool({ connectionString: environment.databaseUrl });
  let mongo: MongoClient | undefined;
  let pgClient: PoolClient | undefined;
  try {
    pgClient = await pool.connect();
    pgClient.on("error", (error: Error) => {
      console.error(`PostgreSQL: conexion interrumpida (${error.message}).`);
    });
    await pgClient.query("BEGIN");
    const conflicts = await loadPostgres(pgClient, members, summary);
    await pgClient.query("COMMIT");
    summary.postgres.confirmada = true;
    if (conflicts.size > 0) {
      summary.estado = "parcial";
      summary.pendiente.push(
        `Resolver ${conflicts.size} conflicto(s) de miembro en PostgreSQL; MongoDB no fue modificado`,
      );
      throw new LoadError("La carga se detuvo por conflictos en PostgreSQL", summary);
    }
    await verifyPostgresCommit(pgClient, members);

    mongo = new MongoClient(environment.mongoUri);
    await mongo.connect();
    const collection = mongo.db(environment.mongoDb).collection("interacciones");
    await loadMongo(collection, pgClient, interactions, summary);
    if (summary.mongodb.conflictos > 0) {
      summary.estado = "parcial";
      summary.pendiente.push(
        `Resolver ${summary.mongodb.conflictos} conflicto(s) de interaccion en MongoDB`,
      );
    } else {
      const verified = await collection.countDocuments({
        id_interaccion: { $in: interactions.map(({ id_interaccion }) => id_interaccion) },
      });
      if (verified !== interactions.length) {
        summary.estado = "parcial";
        summary.pendiente.push("Reintentar las interacciones que no se verificaron en MongoDB");
      } else {
        summary.estado = "completa";
      }
    }
    return summary;
  } catch (error) {
    if (pgClient && !summary.postgres.confirmada) {
      await pgClient.query("ROLLBACK").catch(() => undefined);
    }
    if (error instanceof LoadError) throw error;
    summary.estado = summary.postgres.confirmada ? "parcial" : "fallida";
    summary.pendiente.push(
      summary.postgres.confirmada
        ? "PostgreSQL fue confirmado; reintentar la carga idempotente de MongoDB"
        : "PostgreSQL no fue confirmado; reintentar la carga completa",
    );
    throw new LoadError((error as Error).message, summary);
  } finally {
    pgClient?.release();
    await mongo?.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
