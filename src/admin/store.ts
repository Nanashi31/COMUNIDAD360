import type { Pool } from "pg";

export interface PageQuery {
  page: number;
  limit: number;
  search?: string;
  sort: string;
  order: "asc" | "desc";
}

export interface MemberQuery extends PageQuery {
  estatus?: string;
  plataforma?: string;
  interes?: string;
}

export interface MetricQuery extends PageQuery {
  actividad?: "alta" | "media" | "baja";
  desde?: string;
  hasta?: string;
}

export interface MemberInput {
  id_usuario: string;
  alias: string;
  fecha_ingreso: string;
  rango_edad: string;
  especie_fursona: string;
  interes: string;
  plataforma_principal: string;
  es_artista: boolean;
  estatus: string;
  consentimiento_datos: boolean;
}

export interface MetricInput {
  mensajes_30d: number;
  reacciones_30d: number;
  eventos_asistidos: number;
  comisiones_compradas: number;
  sentimiento_promedio: number;
  ultima_actividad: string;
}

export interface AdminPage<T> { data: T[]; pagination: { page: number; limit: number; total: number; totalPages: number } }
export interface Catalogs { plataformas: string[]; intereses: string[]; paises: string[] }

export interface AdminStore {
  listMembers(query: MemberQuery): Promise<AdminPage<Record<string, unknown>>>;
  findMember(id: string): Promise<Record<string, unknown> | null>;
  createMember(input: MemberInput): Promise<"created" | "duplicate" | "catalog_missing">;
  updateMember(id: string, input: MemberInput): Promise<"updated" | "missing" | "catalog_missing">;
  deactivateMember(id: string): Promise<boolean>;
  listMetrics(query: MetricQuery): Promise<AdminPage<Record<string, unknown>>>;
  updateMetrics(id: string, input: MetricInput): Promise<boolean>;
  catalogs(): Promise<Catalogs>;
}

const MEMBER_SORT: Record<string, string> = {
  id_usuario: "m.id_usuario", alias: "m.alias", fecha_ingreso: "m.fecha_ingreso",
  rango_edad: "m.rango_edad", interes: "i.nombre", plataforma_principal: "p.nombre", estatus: "m.estatus",
};
const METRIC_SORT: Record<string, string> = {
  id_usuario: "mm.id_usuario", alias: "m.alias", mensajes_30d: "mm.mensajes_30d",
  reacciones_30d: "mm.reacciones_30d", eventos_asistidos: "mm.eventos_asistidos",
  sentimiento_promedio: "mm.sentimiento_promedio", ultima_actividad: "mm.ultima_actividad",
};

function page<T extends Record<string, unknown>>(rows: T[], query: PageQuery): AdminPage<T> {
  const total = Number(rows[0]?.total_registros ?? 0);
  return {
    data: rows.map(({ total_registros: _total, ...row }) => row as T),
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}

export class PostgresAdminStore implements AdminStore {
  constructor(private readonly pool: Pool) {}

  async listMembers(query: MemberQuery): Promise<AdminPage<Record<string, unknown>>> {
    const values: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, value: unknown): void => { values.push(value); where.push(sql.replace("?", `$${values.length}`)); };
    if (query.search) { values.push(`%${query.search}%`); where.push(`(m.id_usuario ILIKE $${values.length} OR m.alias ILIKE $${values.length})`); }
    if (query.estatus) add("m.estatus = ?", query.estatus);
    if (query.plataforma) add("p.nombre = ?", query.plataforma);
    if (query.interes) add("i.nombre = ?", query.interes);
    values.push(query.limit, (query.page - 1) * query.limit);
    const result = await this.pool.query(
      `SELECT m.id_usuario, m.alias, m.fecha_ingreso, m.rango_edad, m.especie_fursona,
              i.nombre AS interes, p.nombre AS plataforma_principal, m.es_artista,
              m.estatus, m.consentimiento_datos, COUNT(*) OVER()::int AS total_registros
         FROM miembro m JOIN interes i ON i.id_interes=m.id_interes
         JOIN plataforma p ON p.id_plataforma=m.id_plataforma
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY ${MEMBER_SORT[query.sort] ?? MEMBER_SORT.id_usuario} ${query.order.toUpperCase()}
        LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return page(result.rows, query);
  }

  async findMember(id: string): Promise<Record<string, unknown> | null> {
    const result = await this.pool.query(
      `SELECT m.id_usuario, m.alias, m.fecha_ingreso, m.rango_edad, m.especie_fursona,
              i.nombre AS interes, p.nombre AS plataforma_principal, m.es_artista, m.estatus,
              m.consentimiento_datos,
              CASE WHEN m.consentimiento_datos THEN pa.nombre END AS pais,
              CASE WHEN m.consentimiento_datos THEN e.nombre END AS estado,
              CASE WHEN m.consentimiento_datos THEN c.nombre END AS ciudad,
              CASE WHEN m.consentimiento_datos THEN m.zona_horaria END AS zona_horaria
         FROM miembro m JOIN interes i ON i.id_interes=m.id_interes
         JOIN plataforma p ON p.id_plataforma=m.id_plataforma
         LEFT JOIN ciudad c ON c.id_ciudad=m.id_ciudad LEFT JOIN estado e ON e.id_estado=c.id_estado
         LEFT JOIN pais pa ON pa.id_pais=e.id_pais WHERE m.id_usuario=$1 LIMIT 1`, [id]);
    return result.rows[0] ?? null;
  }

  private async catalogIds(input: MemberInput): Promise<{ interest: number; platform: number } | null> {
    const result = await this.pool.query<{ id_interes: number; id_plataforma: number }>(
      `SELECT i.id_interes, p.id_plataforma FROM interes i CROSS JOIN plataforma p
        WHERE i.nombre=$1 AND p.nombre=$2`, [input.interes, input.plataforma_principal]);
    const row = result.rows[0];
    return row ? { interest: row.id_interes, platform: row.id_plataforma } : null;
  }

  async createMember(input: MemberInput): Promise<"created" | "duplicate" | "catalog_missing"> {
    const ids = await this.catalogIds(input); if (!ids) return "catalog_missing";
    const result = await this.pool.query(
      `INSERT INTO miembro (id_usuario,alias,fecha_ingreso,rango_edad,especie_fursona,id_interes,id_plataforma,es_artista,estatus,consentimiento_datos)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id_usuario) DO NOTHING RETURNING id_usuario`,
      [input.id_usuario,input.alias,input.fecha_ingreso,input.rango_edad,input.especie_fursona,ids.interest,ids.platform,input.es_artista,input.estatus,input.consentimiento_datos]);
    return result.rowCount === 1 ? "created" : "duplicate";
  }

  async updateMember(id: string, input: MemberInput): Promise<"updated" | "missing" | "catalog_missing"> {
    const ids = await this.catalogIds(input); if (!ids) return "catalog_missing";
    const result = await this.pool.query(
      `UPDATE miembro SET alias=$2,fecha_ingreso=$3,rango_edad=$4,especie_fursona=$5,id_interes=$6,id_plataforma=$7,
       es_artista=$8,estatus=$9,consentimiento_datos=$10,
       id_ciudad=CASE WHEN $10 THEN id_ciudad ELSE NULL END, latitud=CASE WHEN $10 THEN latitud ELSE NULL END,
       longitud=CASE WHEN $10 THEN longitud ELSE NULL END, zona_horaria=CASE WHEN $10 THEN zona_horaria ELSE NULL END
       WHERE id_usuario=$1`, [id,input.alias,input.fecha_ingreso,input.rango_edad,input.especie_fursona,ids.interest,ids.platform,input.es_artista,input.estatus,input.consentimiento_datos]);
    return result.rowCount === 1 ? "updated" : "missing";
  }

  async deactivateMember(id: string): Promise<boolean> {
    const result = await this.pool.query("UPDATE miembro SET estatus='inactivo' WHERE id_usuario=$1 AND estatus<>'inactivo'", [id]);
    return result.rowCount === 1;
  }

  async listMetrics(query: MetricQuery): Promise<AdminPage<Record<string, unknown>>> {
    const values: unknown[] = []; const where: string[] = [];
    if (query.search) { values.push(`%${query.search}%`); where.push(`(mm.id_usuario ILIKE $${values.length} OR m.alias ILIKE $${values.length})`); }
    if (query.desde) { values.push(query.desde); where.push(`mm.ultima_actividad >= $${values.length}`); }
    if (query.hasta) { values.push(query.hasta); where.push(`mm.ultima_actividad <= $${values.length}`); }
    if (query.actividad) {
      const ranges = { alta: "(mm.mensajes_30d + mm.reacciones_30d) >= 100", media: "(mm.mensajes_30d + mm.reacciones_30d) BETWEEN 25 AND 99", baja: "(mm.mensajes_30d + mm.reacciones_30d) < 25" };
      where.push(ranges[query.actividad]);
    }
    values.push(query.limit, (query.page - 1) * query.limit);
    const result = await this.pool.query(
      `SELECT mm.id_usuario,m.alias,mm.mensajes_30d,mm.reacciones_30d,mm.eventos_asistidos,mm.comisiones_compradas,
       mm.sentimiento_promedio::float,mm.ultima_actividad,COUNT(*) OVER()::int AS total_registros
       FROM metricas_miembro mm JOIN miembro m ON m.id_usuario=mm.id_usuario
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY ${METRIC_SORT[query.sort] ?? METRIC_SORT.id_usuario} ${query.order.toUpperCase()}
       LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
    return page(result.rows, query);
  }

  async updateMetrics(id: string, input: MetricInput): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE metricas_miembro SET mensajes_30d=$2,reacciones_30d=$3,eventos_asistidos=$4,comisiones_compradas=$5,sentimiento_promedio=$6,ultima_actividad=$7 WHERE id_usuario=$1`,
      [id,input.mensajes_30d,input.reacciones_30d,input.eventos_asistidos,input.comisiones_compradas,input.sentimiento_promedio,input.ultima_actividad]);
    return result.rowCount === 1;
  }

  async catalogs(): Promise<Catalogs> {
    const [platforms, interests, countries] = await Promise.all([
      this.pool.query<{ nombre: string }>("SELECT nombre FROM plataforma ORDER BY nombre"),
      this.pool.query<{ nombre: string }>("SELECT nombre FROM interes ORDER BY nombre"),
      this.pool.query<{ nombre: string }>("SELECT nombre FROM pais ORDER BY nombre"),
    ]);
    return { plataformas: platforms.rows.map((x) => x.nombre), intereses: interests.rows.map((x) => x.nombre), paises: countries.rows.map((x) => x.nombre) };
  }
}
