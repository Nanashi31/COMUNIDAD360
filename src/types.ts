export type CsvRow = Record<string, string>;

export interface SourceRow {
  rowNumber: number;
  data: CsvRow;
}

export interface MemberMetrics {
  mensajes_30d: number;
  reacciones_30d: number;
  eventos_asistidos: number;
  comisiones_compradas: number;
  sentimiento_promedio: number;
  ultima_actividad: string;
}

export interface CleanMember {
  id_usuario: string;
  alias: string;
  fecha_ingreso: string;
  pais?: string;
  estado?: string;
  ciudad?: string;
  latitud?: number | null;
  longitud?: number | null;
  zona_horaria?: string | null;
  rango_edad: string;
  especie_fursona: string;
  interes_principal: string;
  plataforma_principal: string;
  es_artista: boolean;
  estatus: string;
  consentimiento_datos: boolean;
  metricas: MemberMetrics;
}

export interface Location {
  pais: string;
  estado: string;
  ciudad: string;
}

export interface CleanInteraction {
  id_interaccion: string;
  id_usuario: string;
  timestamp: string;
  canal: string;
  tipo: string;
  texto: string | null;
  tema: string;
  sentimiento: number;
  idioma: string;
  dispositivo: string;
  longitud_texto: number;
  reacciones_recibidas: number;
  etiquetas: string[];
  ubicacion?: Location;
  requiere_revision_privacidad?: boolean;
}

export type QuarantineOrigin = "usuarios" | "interacciones";

export interface QuarantineEntry {
  origen: QuarantineOrigin;
  fila: number;
  identificador: string | null;
  motivos: string[];
  registro: Record<string, unknown>;
}

export interface SourceSummary {
  recibidos: number;
  duplicados_exactos_descartados: number;
  conflictos: number;
  rechazados: number;
  aceptados: number;
}

export interface LoadSummary {
  ejecutada: true;
  estado: "completa" | "parcial" | "fallida";
  postgres: {
    confirmada: boolean;
    miembros_insertados: number;
    miembros_existentes: number;
    conflictos: number;
  };
  mongodb: {
    intentada: boolean;
    interacciones_insertadas: number;
    interacciones_existentes: number;
    conflictos: number;
    indice_unico_verificado: boolean;
  };
  pendiente: string[];
}

export interface EtlSummary {
  generado_en: string;
  modo: "local" | "carga";
  fuentes: {
    usuarios: SourceSummary;
    interacciones: SourceSummary;
    total_recibidos: number;
    total_aceptados: number;
    total_cuarentena: number;
  };
  rechazos_por_motivo: Record<string, number>;
  correcciones_de_campos: Record<string, number>;
  miembros_geografia_retirada: number;
  textos_para_revision_privacidad: number;
  contabilizacion: {
    usuarios: string;
    interacciones: string;
  };
  carga?: LoadSummary;
}

export interface EtlResult {
  members: CleanMember[];
  interactions: CleanInteraction[];
  quarantine: QuarantineEntry[];
  summary: EtlSummary;
  outputPaths: {
    members: string;
    interactions: string;
    quarantine: string;
    summary: string;
  };
}

export interface RunOptions {
  usersCsv: string;
  interactionsCsv: string;
  outputDir: string;
  mode?: "local" | "carga";
}
