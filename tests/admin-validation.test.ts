import { describe, expect, it } from "vitest";
import { memberInput, memberQuery, metricInput, metricQuery } from "../src/admin/validation.js";

describe("validaciones administrativas", () => {
  it("acepta filtros paginados y rechaza campos o ordenamientos desconocidos", () => {
    expect(memberQuery(new URLSearchParams("page=2&limit=20&search=U000001&estatus=activo"))).toMatchObject({ page: 2, limit: 20, estatus: "activo" });
    expect(memberQuery(new URLSearchParams("sort=latitud"))).toBeNull();
    expect(metricQuery(new URLSearchParams("desde=2026-01-01&hasta=2026-11-27&actividad=alta"))).not.toBeNull();
    expect(metricQuery(new URLSearchParams("desde=2026-11-28&hasta=2026-11-27"))).toBeNull();
  });

  it("valida miembros y evita métricas negativas o sentimiento fuera de rango", () => {
    const member = { id_usuario: "U000001", alias: "Luna", fecha_ingreso: "2026-01-02", rango_edad: "18-24", especie_fursona: "Zorro", interes: "Videojuegos", plataforma_principal: "Discord", es_artista: true, estatus: "activo", consentimiento_datos: false };
    expect(memberInput(member)).toMatchObject({ id_usuario: "U000001", alias: "Luna" });
    expect(memberInput({ ...member, alias: "   " })).toBeNull();
    expect(memberInput({ ...member, latitud: 20.5 })).toBeNull();
    const metrics = { mensajes_30d: 1, reacciones_30d: 2, eventos_asistidos: 0, comisiones_compradas: 0, sentimiento_promedio: 0.25, ultima_actividad: "2026-11-27" };
    expect(metricInput(metrics)).toEqual(metrics);
    expect(metricInput({ ...metrics, mensajes_30d: -1 })).toBeNull();
    expect(metricInput({ ...metrics, sentimiento_promedio: 1.1 })).toBeNull();
    expect(metricInput({ ...metrics, id_usuario: "U000001" })).toBeNull();
  });
});
