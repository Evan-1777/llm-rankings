import type { RankingDimension, RankingModel } from "../api/types.ts";
import {
  formatDisplayScore,
  maxSharePercent,
  scoreEmphasisTone,
  strengthPercentile,
  type BoardDisplays,
  type ScoreDisplayMode,
  type ScoreRange,
  type ScoreTone,
} from "../lib/scoreEmphasis.ts";
import {
  boardColumns,
  compareNames,
  formatDimension,
  formatScore,
  groupValue,
  snapshotBaselines,
} from "./ranking.ts";

export interface AxisModelPoint {
  slug: string;
  name: string;
  vendor: string;
  rank: number | null;
  hidden: boolean;
  coord: number;
  displayLabel: string;
  tone: ScoreTone | null;
}

export interface OffAxisModel {
  slug: string;
  name: string;
  vendor: string;
  rank: number | null;
  hidden: boolean;
}

export interface RankingsAxisGroupOption {
  id: number;
  name: string;
  weight: number;
}

export interface RankingsAxisSpec {
  key: string;
  kind: "composite" | "group" | "dimension";
  title: string;
  subtitle: string;
  weight: number;
  weightZero: boolean;
  groupColor: string | null;
  groupName: string | null;
  subDimensions: RankingsAxisGroupOption[];
  activeSubDimensionId: number | null;
  detailTitle: string;
  detailKicker: string;
  detailMeta: string;
  detailDimensions: RankingDimension[];
  isPercentage: boolean;
  precision: number;
  effectiveBaselineMax: number | null;
  maxCap?: number;
  coordsBySlug: Record<string, number>;
  order: string[];
  pointsBySlug: Record<string, AxisModelPoint>;
  skippedModels: OffAxisModel[];
  unratedModels: OffAxisModel[];
}

function toOffAxis(model: RankingModel): OffAxisModel {
  return {
    slug: model.slug,
    name: model.name,
    vendor: model.vendor,
    rank: model.rank,
    hidden: model.hidden,
  };
}

function safeDisplayCoordinate(
  rawValue: number,
  displayMode: ScoreDisplayMode,
  range: ScoreRange | null | undefined,
  max: number | null | undefined,
): number {
  if (!displayMode.percentage) return rawValue;
  if (displayMode.maxShare) {
    const share = maxSharePercent(rawValue, max);
    return share != null && Number.isFinite(share) ? share : 0;
  }
  const strength = strengthPercentile(rawValue, range);
  return strength != null && Number.isFinite(strength) ? strength : 50;
}

function sortPoints(points: AxisModelPoint[]): string[] {
  return [...points]
    .sort((a, b) => {
      if (b.coord !== a.coord) return b.coord - a.coord;
      if (a.rank != null || b.rank != null) {
        if (a.rank == null) return 1;
        if (b.rank == null) return -1;
        if (a.rank !== b.rank) return a.rank - b.rank;
      }
      return compareNames(a, b);
    })
    .map((point) => point.slug);
}

/**
 * Maps a rankings snapshot into ordered horizontal axis specs: composite axis first,
 * followed by board columns (dimension groups supporting sub-dimension selection,
 * and ungrouped dimensions including weight-0 dimensions).
 */
export function buildRankingsAxes(
  dimensions: RankingDimension[],
  models: RankingModel[],
  displayMode: ScoreDisplayMode,
  displays: BoardDisplays,
  activeGroupDims: Record<string, number | null> = {},
  emphasis = true,
  totalWeight = 0,
): RankingsAxisSpec[] {
  const board = boardColumns(dimensions);
  const baselines = snapshotBaselines(dimensions);
  const isPct = displayMode.percentage;
  const maxCap = isPct ? 100 : undefined;
  const axes: RankingsAxisSpec[] = [];

  // 1. Composite axis
  const compositePoints: AxisModelPoint[] = [];
  const compositeCoords: Record<string, number> = {};
  const compositeUnrated: OffAxisModel[] = [];

  for (const model of models) {
    if (model.score == null || !Number.isFinite(model.score) || model.score < 0) {
      compositeUnrated.push(toOffAxis(model));
      continue;
    }
    const coord = safeDisplayCoordinate(model.score, displayMode, displays.compositeRange, displays.compositeMax);
    const displayLabel = formatDisplayScore(model.score, displayMode, displays.compositeRange, displays.compositeMax, formatScore);
    compositeCoords[model.slug] = coord;
    compositePoints.push({
      slug: model.slug,
      name: model.name,
      vendor: model.vendor,
      rank: model.rank,
      hidden: model.hidden,
      coord,
      displayLabel,
      tone: null,
    });
  }

  axes.push({
    key: "composite",
    kind: "composite",
    title: !isPct ? "综合分" : displayMode.maxShare ? "综合占比" : "综合强度",
    subtitle: totalWeight > 0 ? `总权重 ${totalWeight}` : "加权总分",
    weight: totalWeight,
    weightZero: false,
    groupColor: null,
    groupName: null,
    subDimensions: [],
    activeSubDimensionId: null,
    detailTitle: "综合分",
    detailKicker: "综合",
    detailMeta: "",
    detailDimensions: dimensions,
    isPercentage: isPct,
    precision: isPct ? 10 : 100,
    effectiveBaselineMax: null,
    maxCap,
    coordsBySlug: compositeCoords,
    order: sortPoints(compositePoints),
    pointsBySlug: Object.fromEntries(compositePoints.map((point) => [point.slug, point])),
    skippedModels: [],
    unratedModels: compositeUnrated,
  });

  // Helper to map one single numeric dimension into axis points & off-axis lists.
  const buildSingleDimensionData = (dimension: RankingDimension) => {
    const cell = displays.dimensions.get(dimension.id);
    const range = cell?.range ?? null;
    const max = cell?.max ?? 0;
    const points: AxisModelPoint[] = [];
    const coords: Record<string, number> = {};
    const skipped: OffAxisModel[] = [];
    const unrated: OffAxisModel[] = [];

    for (const model of models) {
      if (model.skips.includes(dimension.id)) {
        skipped.push(toOffAxis(model));
        continue;
      }
      const raw = model.scores[String(dimension.id)];
      if (raw == null || !Number.isFinite(raw) || raw < 0) {
        unrated.push(toOffAxis(model));
        continue;
      }
      const coord = safeDisplayCoordinate(raw, displayMode, range, max);
      const displayLabel = formatDisplayScore(raw, displayMode, range, max, formatDimension);
      const tone = emphasis ? scoreEmphasisTone(raw, range) : null;
      coords[model.slug] = coord;
      points.push({
        slug: model.slug,
        name: model.name,
        vendor: model.vendor,
        rank: model.rank,
        hidden: model.hidden,
        coord,
        displayLabel,
        tone,
      });
    }

    return {
      points,
      coords,
      order: sortPoints(points),
      pointsBySlug: Object.fromEntries(points.map((point) => [point.slug, point])),
      skippedModels: skipped,
      unratedModels: unrated,
    };
  };

  // 2. Column-ordered group and dimension axes
  for (const column of board.columns) {
    if (column.kind === "group") {
      const { group } = column;
      const requestedId = activeGroupDims[group.name] ?? null;
      const activeSubDim =
        requestedId != null ? group.dimensions.find((dim) => dim.id === requestedId) ?? null : null;
      const subDimensions: RankingsAxisGroupOption[] = group.dimensions.map((dim) => ({
        id: dim.id,
        name: dim.name,
        weight: dim.weight,
      }));

      if (activeSubDim) {
        const mapped = buildSingleDimensionData(activeSubDim);
        axes.push({
          key: `group:${group.name}`,
          kind: "group",
          title: group.name,
          subtitle: `${activeSubDim.name} · 权重 ${activeSubDim.weight}`,
          weight: activeSubDim.weight,
          weightZero: activeSubDim.weight <= 0,
          groupColor: group.color,
          groupName: group.name,
          subDimensions,
          activeSubDimensionId: activeSubDim.id,
          detailTitle: activeSubDim.name,
          detailKicker: `维度组 · ${group.name}`,
          detailMeta: "名次按同维度已评分模型",
          detailDimensions: [activeSubDim],
          isPercentage: isPct,
          precision: 10,
          effectiveBaselineMax: isPct ? null : activeSubDim.effectiveBaselineMax,
          maxCap,
          coordsBySlug: mapped.coords,
          order: mapped.order,
          pointsBySlug: mapped.pointsBySlug,
          skippedModels: mapped.skippedModels,
          unratedModels: mapped.unratedModels,
        });
      } else {
        const cell = displays.groups.get(group.name);
        const range = cell?.range ?? null;
        const max = cell?.max ?? 0;
        const points: AxisModelPoint[] = [];
        const coords: Record<string, number> = {};
        const unrated: OffAxisModel[] = [];

        for (const model of models) {
          const val = groupValue(group, model.scores, baselines, model.skips, dimensions);
          if (val == null || !Number.isFinite(val) || val < 0) {
            unrated.push(toOffAxis(model));
            continue;
          }
          const coord = safeDisplayCoordinate(val, displayMode, range, max);
          const displayLabel = formatDisplayScore(val, displayMode, range, max, formatDimension);
          const tone = emphasis ? scoreEmphasisTone(val, range) : null;
          coords[model.slug] = coord;
          points.push({
            slug: model.slug,
            name: model.name,
            vendor: model.vendor,
            rank: model.rank,
            hidden: model.hidden,
            coord,
            displayLabel,
            tone,
          });
        }

        axes.push({
          key: `group:${group.name}`,
          kind: "group",
          title: group.name,
          subtitle: `组综合 · 权重 ${group.weight}`,
          weight: group.weight,
          weightZero: group.weight <= 0,
          groupColor: group.color,
          groupName: group.name,
          subDimensions,
          activeSubDimensionId: null,
          detailTitle: group.name,
          detailKicker: "维度组 / 组内明细",
          detailMeta: `${group.dimensions.map((d) => d.name).join("   /   ")}   ·   组值按综合分公式的组内部分计算`,
          detailDimensions: group.dimensions,
          isPercentage: isPct,
          precision: 10,
          effectiveBaselineMax: null,
          maxCap,
          coordsBySlug: coords,
          order: sortPoints(points),
          pointsBySlug: Object.fromEntries(points.map((point) => [point.slug, point])),
          skippedModels: [],
          unratedModels: unrated,
        });
      }
      continue;
    }

    const { dimension } = column;
    const mapped = buildSingleDimensionData(dimension);
    axes.push({
      key: `dim:${dimension.id}`,
      kind: "dimension",
      title: dimension.name,
      subtitle: dimension.weight <= 0 ? "权重 0 · 不计分" : `权重 ${dimension.weight}`,
      weight: dimension.weight,
      weightZero: dimension.weight <= 0,
      groupColor: null,
      groupName: null,
      subDimensions: [],
      activeSubDimensionId: null,
      detailTitle: dimension.name,
      detailKicker: "维度 / 明细",
      detailMeta: "名次按同维度已评分模型",
      detailDimensions: [dimension],
      isPercentage: isPct,
      precision: 10,
      effectiveBaselineMax: isPct ? null : dimension.effectiveBaselineMax,
      maxCap,
      coordsBySlug: mapped.coords,
      order: mapped.order,
      pointsBySlug: mapped.pointsBySlug,
      skippedModels: mapped.skippedModels,
      unratedModels: mapped.unratedModels,
    });
  }

  return axes;
}
