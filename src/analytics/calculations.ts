import type { CleanInteraction } from "../types.js";

export interface DistributionItem {
  key: string;
  count: number;
}

export interface HeatmapCell {
  day: number;
  block: number;
  count: number;
}

export interface TimelinePoint {
  date: string;
  count: number;
}

export interface InteractionAnalytics {
  generatedAt: string;
  totals: {
    interactions: number;
    members: number;
    reactions: number;
    averageSentiment: number | null;
  };
  byType: DistributionItem[];
  bySentiment: DistributionItem[];
  heatmap: HeatmapCell[];
  timeline: TimelinePoint[];
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function calculateInteractionAnalytics(
  interactions: CleanInteraction[],
  generatedAt = new Date(),
): InteractionAnalytics {
  const members = new Set<string>();
  const types = new Map<string, number>();
  const sentiments = new Map<string, number>([
    ["positivo", 0],
    ["neutral", 0],
    ["negativo", 0],
  ]);
  const heatmapCounts = new Map<string, number>();
  const dailyCounts = new Map<string, number>();
  let reactions = 0;
  let sentimentSum = 0;
  let latestTimestamp = Number.NEGATIVE_INFINITY;

  for (const interaction of interactions) {
    members.add(interaction.id_usuario);
    types.set(interaction.tipo, (types.get(interaction.tipo) ?? 0) + 1);
    reactions += interaction.reacciones_recibidas;
    sentimentSum += interaction.sentimiento;
    const sentimentKey =
      interaction.sentimiento >= 0.2
        ? "positivo"
        : interaction.sentimiento <= -0.2
          ? "negativo"
          : "neutral";
    sentiments.set(sentimentKey, (sentiments.get(sentimentKey) ?? 0) + 1);

    const timestamp = new Date(interaction.timestamp);
    const timestampValue = timestamp.getTime();
    if (!Number.isNaN(timestampValue)) {
      latestTimestamp = Math.max(latestTimestamp, timestampValue);
      const day = timestamp.getUTCDay();
      const block = Math.floor(timestamp.getUTCHours() / 6);
      const heatmapKey = `${day}:${block}`;
      heatmapCounts.set(heatmapKey, (heatmapCounts.get(heatmapKey) ?? 0) + 1);
      const date = isoDate(timestamp);
      dailyCounts.set(date, (dailyCounts.get(date) ?? 0) + 1);
    }
  }

  const heatmap: HeatmapCell[] = [];
  for (let day = 0; day < 7; day += 1) {
    for (let block = 0; block < 4; block += 1) {
      heatmap.push({ day, block, count: heatmapCounts.get(`${day}:${block}`) ?? 0 });
    }
  }

  const timeline: TimelinePoint[] = [];
  if (Number.isFinite(latestTimestamp)) {
    const latest = new Date(latestTimestamp);
    const cursor = new Date(Date.UTC(
      latest.getUTCFullYear(),
      latest.getUTCMonth(),
      latest.getUTCDate() - 13,
    ));
    for (let index = 0; index < 14; index += 1) {
      const date = isoDate(cursor);
      timeline.push({ date, count: dailyCounts.get(date) ?? 0 });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  return {
    generatedAt: generatedAt.toISOString(),
    totals: {
      interactions: interactions.length,
      members: members.size,
      reactions,
      averageSentiment:
        interactions.length > 0
          ? Number((sentimentSum / interactions.length).toFixed(4))
          : null,
    },
    byType: [...types.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key)),
    bySentiment: ["positivo", "neutral", "negativo"].map((key) => ({
      key,
      count: sentiments.get(key) ?? 0,
    })),
    heatmap,
    timeline,
  };
}
