import type { RankingDimension, RankingModel, Rankings } from "../api/types.ts";
import { computeAutoDomain, fromTenths, type AxisDomain } from "./axisLayout.ts";
import {
  displayScoreLabel,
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
    subtitle: displayScoreLabel(displayMode, "加权平均", "相对强度", "最高分占比"),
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
          subtitle: activeSubDim.name,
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
          subtitle: "组综合",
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
      subtitle: "",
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

export interface AxisNeighborhood {
  targetStatus: "scored" | "skipped" | "unrated";
  windowOrder: string[];
  axisRank: number | null;
  axisTotal: number;
  higherOutsideCount: number;
  lowerOutsideCount: number;
}

export interface AxisModelSlice {
  axis: RankingsAxisSpec;
  neighborhood: AxisNeighborhood;
  localDomain: AxisDomain;
}

export interface AxisModelHighlight {
  axisKey: string;
  title: string;
  groupName: string | null;
  displayLabel: string;
  axisRank: number;
  axisTotal: number;
}

export interface AxisModelExportSummary {
  model: RankingModel;
  totalModels: number;
  compositeDisplay: string;
  scoredWeightedCount: number;
  totalWeightedCount: number;
  skippedCount: number;
  strongest: AxisModelHighlight | null;
  weakest: AxisModelHighlight | null;
}

export interface AxisModelExportData {
  targetModel: RankingModel;
  summary: AxisModelExportSummary;
  slices: AxisModelSlice[];
}

const NEIGHBORHOOD_LIMIT = 5;

/**
 * Selects up to 5 neighboring models centered on targetSlug (expanding toward the
 * opposite side at board extremes) so dense axes stay legible around the target.
 */
export function selectAxisNeighborhood(axis: RankingsAxisSpec, targetSlug: string): AxisNeighborhood {
  const n = axis.order.length;
  const idx = axis.order.indexOf(targetSlug);
  if (idx >= 0) {
    let start = 0;
    let end = n;
    if (n > NEIGHBORHOOD_LIMIT) {
      start = idx - 2;
      end = idx + 3;
      if (start < 0) {
        end = Math.min(n, end + -start);
        start = 0;
      }
      if (end > n) {
        start = Math.max(0, start - (end - n));
        end = n;
      }
    }
    return {
      targetStatus: "scored",
      windowOrder: axis.order.slice(start, end),
      axisRank: idx + 1,
      axisTotal: n,
      higherOutsideCount: start,
      lowerOutsideCount: Math.max(0, n - end),
    };
  }

  const isSkipped = axis.skippedModels.some((model) => model.slug === targetSlug);
  const windowOrder = axis.order.slice(0, Math.min(NEIGHBORHOOD_LIMIT, n));
  return {
    targetStatus: isSkipped ? "skipped" : "unrated",
    windowOrder,
    axisRank: null,
    axisTotal: n,
    higherOutsideCount: 0,
    lowerOutsideCount: Math.max(0, n - windowOrder.length),
  };
}

/**
 * Fits a tenths-aligned local axis domain around the windowed neighbors with a
 * guaranteed >= 0.5 span matching pickAxisTicks and layoutHorizontalAxis.
 */
export function computeLocalAxisDomain(coords: number[], maxCap?: number): AxisDomain {
  const valid = coords.filter((value) => Number.isFinite(value) && value >= 0);
  if (valid.length === 0) {
    return computeAutoDomain([], null, maxCap);
  }

  const hasCap = maxCap != null && Number.isFinite(maxCap) && maxCap > 0;
  const clampLocal = (rawMin: number, rawMax: number): AxisDomain => {
    let min = Math.max(0, fromTenths(Math.floor(rawMin * 10 + 1e-9)));
    let max = Math.max(min + 0.5, fromTenths(Math.ceil(rawMax * 10 - 1e-9)));
    if (hasCap) {
      max = Math.min(max, maxCap);
      if (max - min < 0.5) {
        min = Math.max(0, fromTenths(Math.floor((max - 0.5) * 10 + 1e-9)));
      }
      max = Math.max(min + 0.5, max);
    }
    return { min, max };
  };

  const minVal = Math.min(...valid);
  const maxVal = Math.max(...valid);
  const rawSpan = maxVal - minVal;

  if (rawSpan === 0) {
    return clampLocal(minVal - 0.5, maxVal + 0.5);
  }

  if (rawSpan < 1) {
    const pad = Math.max(0.1, rawSpan * 0.18);
    let lo = Math.max(0, fromTenths(Math.floor((minVal - pad) * 10 + 1e-9)));
    let hi = fromTenths(Math.ceil((maxVal + pad) * 10 - 1e-9));
    if (hi - lo < 0.5) {
      const mid = (minVal + maxVal) / 2;
      lo = Math.max(0, fromTenths(Math.floor((mid - 0.25) * 10 + 1e-9)));
      hi = fromTenths(Math.ceil((mid + 0.25) * 10 - 1e-9));
    }
    return clampLocal(lo, hi);
  }

  return computeAutoDomain(valid, null, maxCap);
}

interface HighlightCandidate {
  sliceIndex: number;
  weightZero: boolean;
  ratio: number;
  highlight: AxisModelHighlight;
}

function compareBestCandidate(a: HighlightCandidate, b: HighlightCandidate): number {
  if (a.ratio !== b.ratio) return a.ratio - b.ratio;
  if (a.highlight.axisRank !== b.highlight.axisRank) return a.highlight.axisRank - b.highlight.axisRank;
  if (b.highlight.axisTotal !== a.highlight.axisTotal) return b.highlight.axisTotal - a.highlight.axisTotal;
  return a.sliceIndex - b.sliceIndex;
}

function compareWorstCandidate(a: HighlightCandidate, b: HighlightCandidate): number {
  if (a.ratio !== b.ratio) return b.ratio - a.ratio;
  if (b.highlight.axisRank !== a.highlight.axisRank) return b.highlight.axisRank - a.highlight.axisRank;
  if (b.highlight.axisTotal !== a.highlight.axisTotal) return b.highlight.axisTotal - a.highlight.axisTotal;
  return b.sliceIndex - a.sliceIndex;
}

/**
 * Builds single-model neighborhood export slices across the composite axis and all
 * enabled numeric columns (groups always forced to group composite, zero weights included).
 */
export function buildAxisModelExportData(
  rankings: Rankings,
  targetSlug: string,
  displayMode: ScoreDisplayMode,
  displays: BoardDisplays,
  emphasis = true,
): AxisModelExportData {
  const targetModel = rankings.models.find((model) => model.slug === targetSlug);
  if (!targetModel) {
    throw new Error("未找到目标模型");
  }

  // Always pass empty activeGroupDims so groups export at group-composite level.
  const axes = buildRankingsAxes(
    rankings.dimensions,
    rankings.models,
    displayMode,
    displays,
    {},
    emphasis,
    rankings.totalWeight,
  );

  const slices: AxisModelSlice[] = axes.map((axis) => {
    const neighborhood = selectAxisNeighborhood(axis, targetSlug);
    const windowCoords = neighborhood.windowOrder
      .map((slug) => axis.coordsBySlug[slug])
      .filter((coord): coord is number => coord != null && Number.isFinite(coord));
    const localDomain = computeLocalAxisDomain(windowCoords, axis.maxCap);
    return { axis, neighborhood, localDomain };
  });

  const weightedDims = rankings.dimensions.filter((dimension) => dimension.weight > 0);
  const skipLookup = new Set(targetModel.skips);
  const scoredWeightedCount = weightedDims.filter((dimension) => {
    if (skipLookup.has(dimension.id)) return false;
    const raw = targetModel.scores[String(dimension.id)];
    return raw != null && Number.isFinite(raw) && raw >= 0;
  }).length;
  const skippedCount = rankings.dimensions.filter((dimension) => skipLookup.has(dimension.id)).length;

  const allCandidates: HighlightCandidate[] = [];
  slices.forEach((slice, sliceIndex) => {
    if (slice.axis.kind === "composite") return;
    if (slice.neighborhood.targetStatus !== "scored" || slice.neighborhood.axisRank == null) return;
    const point = slice.axis.pointsBySlug[targetSlug];
    if (!point) return;
    const total = slice.neighborhood.axisTotal;
    const ratio = total > 1 ? (slice.neighborhood.axisRank - 1) / (total - 1) : 0;
    allCandidates.push({
      sliceIndex,
      weightZero: slice.axis.weightZero,
      ratio,
      highlight: {
        axisKey: slice.axis.key,
        title: slice.axis.title,
        groupName: slice.axis.groupName,
        displayLabel: point.displayLabel,
        axisRank: slice.neighborhood.axisRank,
        axisTotal: total,
      },
    });
  });

  const weightedCandidates = allCandidates.filter((candidate) => !candidate.weightZero);
  const pool = weightedCandidates.length > 0 ? weightedCandidates : allCandidates;
  const strongestCandidate = pool.length > 0 ? [...pool].sort(compareBestCandidate)[0] : null;
  const remaining = strongestCandidate
    ? pool.filter((candidate) => candidate.highlight.axisKey !== strongestCandidate.highlight.axisKey)
    : [];
  const weakestCandidate = remaining.length > 0 ? [...remaining].sort(compareWorstCandidate)[0] : null;

  return {
    targetModel,
    summary: {
      model: targetModel,
      totalModels: rankings.models.length,
      compositeDisplay: formatDisplayScore(
        targetModel.score,
        displayMode,
        displays.compositeRange,
        displays.compositeMax,
        formatScore,
      ),
      scoredWeightedCount,
      totalWeightedCount: weightedDims.length,
      skippedCount,
      strongest: strongestCandidate?.highlight ?? null,
      weakest: weakestCandidate?.highlight ?? null,
    },
    slices,
  };
}
