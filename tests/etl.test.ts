import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runEtl } from "../src/etl.js";

const USER_HEADERS = [
  "id_usuario",
  "alias",
  "fecha_ingreso",
  "pais",
  "estado",
  "ciudad",
  "latitud",
  "longitud",
  "zona_horaria",
  "rango_edad",
  "especie_fursona",
  "interes_principal",
  "plataforma_principal",
  "es_artista",
  "mensajes_30d",
  "reacciones_30d",
  "eventos_asistidos",
  "comisiones_compradas",
  "sentimiento_promedio",
  "ultima_actividad",
  "estatus",
  "consentimiento_datos",
];

const INTERACTION_HEADERS = [
  "id_interaccion",
  "id_usuario",
  "timestamp",
  "canal",
  "tipo",
  "texto",
  "tema",
  "sentimiento",
  "idioma",
  "pais",
  "estado",
  "ciudad",
  "dispositivo",
  "longitud_texto",
  "reacciones_recibidas",
  "etiquetas",
];

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function csv(headers: string[], rows: Record<string, string>[]): string {
  return `${headers.join(",")}\n${rows
    .map((row) => headers.map((header) => csvCell(row[header] ?? "")).join(","))
    .join("\n")}\n`;
}

function member(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    id_usuario: "U000001",
    alias: "Pixel",
    fecha_ingreso: "01/01/2026",
    pais: "México",
    estado: "Jalisco",
    ciudad: "Guadalajara",
    latitud: "20.67",
    longitud: "-103.35",
    zona_horaria: "America/Mexico_City",
    rango_edad: "18-24",
    especie_fursona: "Zorro",
    interes_principal: "Arte digital",
    plataforma_principal: "Telegram",
    es_artista: "1",
    mensajes_30d: "4",
    reacciones_30d: "7",
    eventos_asistidos: "1",
    comisiones_compradas: "0",
    sentimiento_promedio: "0.5",
    ultima_actividad: "02/01/2026",
    estatus: "activo",
    consentimiento_datos: "si",
    ...overrides,
  };
}

function interaction(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    id_interaccion: "I0000001",
    id_usuario: "U000001",
    timestamp: "2026-01-02T10:00:00-06:00",
    canal: "Telegram",
    tipo: "mensaje",
    texto: "Hola comunidad",
    tema: "videojuegos",
    sentimiento: "0.2",
    idioma: "es",
    pais: "México",
    estado: "Jalisco",
    ciudad: "Guadalajara",
    dispositivo: "Android",
    longitud_texto: "999",
    reacciones_recibidas: "2",
    etiquetas: "arte|arte||juegos",
    ...overrides,
  };
}

async function fixture(
  users: Record<string, string>[],
  interactions: Record<string, string>[],
): Promise<{ usersCsv: string; interactionsCsv: string; outputDir: string }> {
  const directory = await mkdtemp(path.join(tmpdir(), "community360-etl-"));
  const usersCsv = path.join(directory, "usuarios.csv");
  const interactionsCsv = path.join(directory, "interacciones.csv");
  const outputDir = path.join(directory, "output");
  await writeFile(usersCsv, csv(USER_HEADERS, users), "utf8");
  await writeFile(interactionsCsv, csv(INTERACTION_HEADERS, interactions), "utf8");
  return { usersCsv, interactionsCsv, outputDir };
}

describe("ETL COMMUNITY 360", () => {
  it("conserva una fila y pone la copia exacta en cuarentena", async () => {
    const row = member();
    const files = await fixture([row, { ...row }], [interaction()]);
    const result = await runEtl(files);

    expect(result.members).toHaveLength(1);
    expect(result.summary.fuentes.usuarios.duplicados_exactos_descartados).toBe(1);
    expect(result.quarantine.some((entry) => entry.motivos.includes("id_usuario_duplicado_exacto"))).toBe(true);
  });

  it("aísla todas las versiones contradictorias y las colisiones de alias", async () => {
    const files = await fixture(
      [
        member(),
        member({ alias: "Otro alias" }),
        member({ id_usuario: "U000002", alias: "  REPETIDO  " }),
        member({ id_usuario: "U000003", alias: "repetido" }),
      ],
      [],
    );
    const result = await runEtl(files);

    expect(result.members).toHaveLength(0);
    expect(result.summary.fuentes.usuarios.conflictos).toBe(4);
    expect(result.quarantine.filter((entry) => entry.motivos.includes("id_usuario_contenido_contradictorio"))).toHaveLength(2);
    expect(result.quarantine.filter((entry) => entry.motivos.includes("alias_colision_entre_identificadores"))).toHaveLength(2);
  });

  it("rechaza decimales como enteros y timestamps sin zona", async () => {
    const files = await fixture(
      [member({ mensajes_30d: "3.5" }), member({ id_usuario: "U000002", alias: "Valido" })],
      [
        interaction({ id_usuario: "U000002", timestamp: "2026-01-02T10:00:00" }),
        interaction({
          id_interaccion: "I0000002",
          id_usuario: "U000002",
          timestamp: "2026-02-30T10:00:00Z",
        }),
      ],
    );
    const result = await runEtl(files);

    expect(result.members.map((item) => item.id_usuario)).toEqual(["U000002"]);
    expect(result.interactions).toHaveLength(0);
    expect(result.summary.rechazos_por_motivo.mensajes_30d_entero_no_negativo_invalido).toBe(1);
    expect(result.summary.rechazos_por_motivo.timestamp_sin_zona).toBe(1);
    expect(result.summary.rechazos_por_motivo.timestamp_invalido).toBe(1);
  });

  it("aísla referencias huérfanas y elimina su geografía incluso en cuarentena", async () => {
    const files = await fixture([member()], [interaction({ id_usuario: "U999999" })]);
    const result = await runEtl(files);
    const quarantined = result.quarantine.find((entry) => entry.origen === "interacciones")!;

    expect(result.interactions).toHaveLength(0);
    expect(quarantined.motivos).toContain("miembro_referenciado_no_disponible");
    expect(quarantined.registro).not.toHaveProperty("pais");
    expect(quarantined.registro).not.toHaveProperty("estado");
    expect(quarantined.registro).not.toHaveProperty("ciudad");
  });

  it("retira toda geografía sin consentimiento y permite una reacción sin texto", async () => {
    const files = await fixture(
      [member({ consentimiento_datos: "no" })],
      [interaction({ tipo: "reaccion", texto: "", longitud_texto: "50" })],
    );
    const result = await runEtl(files);

    expect(result.members[0]).not.toHaveProperty("pais");
    expect(result.members[0]).not.toHaveProperty("latitud");
    expect(result.interactions[0]).not.toHaveProperty("ubicacion");
    expect(result.interactions[0]?.longitud_texto).toBe(0);
    expect(result.summary.miembros_geografia_retirada).toBe(1);
  });

  it("se puede ejecutar dos veces sobre la misma salida sin acumular registros", async () => {
    const files = await fixture([member()], [interaction()]);
    const first = await runEtl(files);
    const second = await runEtl(files);
    const exported = JSON.parse(await readFile(second.outputPaths.interactions, "utf8")) as unknown[];

    expect(first.interactions).toHaveLength(1);
    expect(second.interactions).toHaveLength(1);
    expect(exported).toHaveLength(1);
  });
});
