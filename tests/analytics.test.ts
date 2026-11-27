import { describe, expect, it } from "vitest";
import { calculateInteractionAnalytics } from "../src/analytics/calculations.js";
import type { CleanInteraction } from "../src/types.js";

function interaction(
  id: string,
  user: string,
  timestamp: string,
  type: string,
  sentiment: number,
  reactions: number,
): CleanInteraction {
  return {
    id_interaccion: id,
    id_usuario: user,
    timestamp,
    canal: "Discord",
    tipo: type,
    texto: "Prueba",
    tema: "videojuegos",
    sentimiento: sentiment,
    idioma: "es",
    dispositivo: "Web",
    longitud_texto: 6,
    reacciones_recibidas: reactions,
    etiquetas: [],
  };
}

describe("calculos del dashboard analitico", () => {
  it("aplica las formulas documentadas y rellena series temporales", () => {
    const result = calculateInteractionAnalytics(
      [
        interaction("I0000001", "U000001", "2026-11-22T02:00:00Z", "mensaje", 0.8, 2),
        interaction("I0000002", "U000001", "2026-11-22T07:00:00Z", "mensaje", 0, 3),
        interaction("I0000003", "U000002", "2026-11-23T20:00:00Z", "comentario", -0.5, 4),
      ],
      new Date("2026-11-26T12:00:00Z"),
    );

    expect(result.generatedAt).toBe("2026-11-26T12:00:00.000Z");
    expect(result.totals).toEqual({
      interactions: 3,
      members: 2,
      reactions: 9,
      averageSentiment: 0.1,
      messages30d: 2,
      reactions30d: 0,
      topPlatform: "Discord",
      topTheme: "videojuegos",
    });
    expect(result.byPlatform).toEqual([
      { key: "Discord", count: 3 },
    ]);
    expect(result.byType).toEqual([
      { key: "mensaje", count: 2 },
      { key: "comentario", count: 1 },
    ]);
    expect(result.bySentiment).toEqual([
      { key: "positivo", count: 1 },
      { key: "neutral", count: 1 },
      { key: "negativo", count: 1 },
    ]);
    expect(result.heatmap).toHaveLength(28);
    expect(result.heatmap).toContainEqual({ day: 0, block: 0, count: 1 });
    expect(result.heatmap).toContainEqual({ day: 1, block: 3, count: 1 });
    expect(result.timeline).toHaveLength(14);
    expect(result.timeline.at(-1)).toEqual({ date: "2026-11-23", count: 1 });
  });

  it("evita divisiones entre cero", () => {
    const result = calculateInteractionAnalytics([], new Date("2026-11-26T12:00:00Z"));
    expect(result.totals.averageSentiment).toBeNull();
    expect(result.timeline).toEqual([]);
    expect(result.heatmap).toHaveLength(28);
  });
});
