import type { MemberInput, MemberQuery, MetricInput, MetricQuery, PageQuery } from "./store.js";

const USER_ID = /^U[0-9]{6}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MEMBER_SORT = new Set(["id_usuario","alias","fecha_ingreso","rango_edad","interes","plataforma_principal","estatus"]);
const METRIC_SORT = new Set(["id_usuario","alias","mensajes_30d","reacciones_30d","eventos_asistidos","sentimiento_promedio","ultima_actividad"]);
const MEMBER_FIELDS = new Set(["id_usuario","alias","fecha_ingreso","rango_edad","especie_fursona","interes","plataforma_principal","es_artista","estatus","consentimiento_datos"]);
const METRIC_FIELDS = new Set(["mensajes_30d","reacciones_30d","eventos_asistidos","comisiones_compradas","sentimiento_promedio","ultima_actividad"]);
function clean(value: unknown, max: number): string | null { if (typeof value !== "string") return null; const result=value.trim(); return result && result.length<=max ? result : null; }
function date(value: unknown): value is string { return typeof value === "string" && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)); }
function integer(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function baseQuery(params: URLSearchParams, sortFields: Set<string>): PageQuery | null {
  const page=Number(params.get("page") ?? "1"), limit=Number(params.get("limit") ?? "20");
  const sort=params.get("sort") ?? "id_usuario", order=params.get("order") ?? "asc", search=params.get("search")?.trim() || undefined;
  if (!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||!sortFields.has(sort)||!(["asc","desc"].includes(order))||(search&&search.length>100)) return null;
  return { page,limit,sort,order: order as "asc"|"desc",search };
}
export function memberQuery(params: URLSearchParams): MemberQuery | null {
  const allowed=new Set(["page","limit","search","sort","order","estatus","plataforma","interes"]); if ([...params.keys()].some((k)=>!allowed.has(k))) return null;
  const base=baseQuery(params,MEMBER_SORT); if(!base) return null; const estatus=params.get("estatus")||undefined;
  if (estatus && !["activo","en_riesgo","inactivo"].includes(estatus)) return null;
  return {...base,estatus,plataforma:params.get("plataforma")||undefined,interes:params.get("interes")||undefined};
}
export function metricQuery(params: URLSearchParams): MetricQuery | null {
  const allowed=new Set(["page","limit","search","sort","order","actividad","desde","hasta"]); if ([...params.keys()].some((k)=>!allowed.has(k))) return null;
  const base=baseQuery(params,METRIC_SORT); if(!base) return null; const actividad=params.get("actividad")||undefined, desde=params.get("desde")||undefined,hasta=params.get("hasta")||undefined;
  if ((actividad&&!["alta","media","baja"].includes(actividad))||(desde&&!date(desde))||(hasta&&!date(hasta))||(desde&&hasta&&desde>hasta)) return null;
  return {...base,actividad:actividad as MetricQuery["actividad"],desde,hasta};
}
export function memberInput(value: unknown, pathId?: string): MemberInput | null {
  if(!value||typeof value!=="object"||Array.isArray(value)) return null; const x=value as Record<string,unknown>;
  if (Object.keys(x).some((key) => !MEMBER_FIELDS.has(key))) return null;
  const id=pathId??x.id_usuario; if(pathId&&x.id_usuario!==undefined&&x.id_usuario!==pathId) return null;
  const alias=clean(x.alias,100), especie=clean(x.especie_fursona,50), interes=clean(x.interes,100), plataforma=clean(x.plataforma_principal,50);
  if(typeof id!=="string"||!USER_ID.test(id)||!alias||!date(x.fecha_ingreso)||!(["18-24","25-31","32-38","39+"].includes(String(x.rango_edad)))||!especie||!interes||!plataforma||typeof x.es_artista!=="boolean"||!(["activo","en_riesgo","inactivo"].includes(String(x.estatus)))||typeof x.consentimiento_datos!=="boolean") return null;
  return {id_usuario:id,alias,fecha_ingreso:x.fecha_ingreso,rango_edad:String(x.rango_edad),especie_fursona:especie,interes,plataforma_principal:plataforma,es_artista:x.es_artista,estatus:String(x.estatus),consentimiento_datos:x.consentimiento_datos};
}
export function metricInput(value: unknown): MetricInput | null {
  if(!value||typeof value!=="object"||Array.isArray(value)) return null; const x=value as Record<string,unknown>;
  if (Object.keys(x).some((key) => !METRIC_FIELDS.has(key))) return null;
  if(!integer(x.mensajes_30d)||!integer(x.reacciones_30d)||!integer(x.eventos_asistidos)||!integer(x.comisiones_compradas)||typeof x.sentimiento_promedio!=="number"||!Number.isFinite(x.sentimiento_promedio)||x.sentimiento_promedio< -1||x.sentimiento_promedio>1||!date(x.ultima_actividad)) return null;
  return x as unknown as MetricInput;
}
export function validUserId(id: string): boolean { return USER_ID.test(id); }
