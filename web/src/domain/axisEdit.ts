import type { EditionImputation, RankingDimension, RankingModel } from "../api/types.ts";
import type { QuickEditAction, QuickEditCell, QuickEditChange } from "./quickEdit.ts";
import { compareNames, composite, computeImputedValue, convertScore, editionImputation, formatDimension, resolveBaselines } from "./ranking.ts";

export type AxisModelMeta = Record<string, { name: string; slug: string }>;

export interface AxisState {
  order: string[];
  scores: Record<string, number>;
  skips: Record<string, boolean>;
  anchorSlug: string | null;
}

export interface AxisGap {
  index: number;
  upperSlug: string;
  lowerSlug: string;
  delta: number;
}

export type AxisMutationResult =
  | { ok: true; state: AxisState }
  | { ok: false; error: string; maxAllowed?: number; minAllowed?: number };

export type AxisDropTarget =
  | { kind: "empty" }
  | { kind: "top" }
  | { kind: "bottom" }
  | { kind: "tie"; targetSlug: string }
  | { kind: "between"; upperSlug: string; lowerSlug: string };

export interface AxisPreviewRow {
  slug: string;
  name: string;
  vendor: string;
  hidden: boolean;
  beforeScore: number | null;
  afterScore: number | null;
  beforeRank: number | null;
  afterRank: number | null;
  /** Positive when score rises. */
  scoreDelta: number | null;
  /** Positive when rank improves (e.g. 3 -> 1 yields +2). */
  rankDelta: number | null;
  scoredCount: number;
}

export interface AxisImpactPreview {
  rows: AxisPreviewRow[];
  bySlug: Record<string, AxisPreviewRow>;
  skipMedian: number | null;
  unratedValue: number | null;
  effectiveBaselineMax: number | null;
}

function toTenths(value: number): number {
  return Math.round(value * 10 + (value >= 0 ? 1e-9 : -1e-9));
}

function fromTenths(tenths: number): number {
  return Math.round(tenths) / 10;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function metaOf(slug: string, modelMeta?: AxisModelMeta): { name: string; slug: string } {
  return modelMeta?.[slug] ?? { name: slug, slug };
}

function sortOrderByScore(
  slugs: string[],
  scores: Record<string, number>,
  modelMeta?: AxisModelMeta,
): string[] {
  return [...slugs].sort((a, b) => {
    const diff = toTenths(scores[b]) - toTenths(scores[a]);
    if (diff !== 0) return diff;
    return compareNames(metaOf(a, modelMeta), metaOf(b, modelMeta));
  });
}

/** Strict non-negative 1-decimal parser; rejects empty strings, NaN, Infinity and negatives. */
export function parseAxisNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return null;
  return fromTenths(toTenths(value));
}

function resolveAxisNumber(input: number | string): number | null {
  if (typeof input === "string") return parseAxisNumber(input);
  if (!Number.isFinite(input) || input < 0) return null;
  return fromTenths(toTenths(input));
}

export function createAxisState(
  models: RankingModel[],
  dimensionId: number,
): { state: AxisState; baseline: Record<string, QuickEditCell> } {
  const key = String(dimensionId);
  const scores: Record<string, number> = {};
  const skips: Record<string, boolean> = {};
  const baseline: Record<string, QuickEditCell> = {};
  const modelMeta: AxisModelMeta = {};
  const active: string[] = [];

  for (const model of models) {
    const rawValue = model.scores[key];
    const hasValue = rawValue != null && Number.isFinite(rawValue) && rawValue >= 0;
    const value = hasValue ? rawValue : null;
    const skip = model.skips.includes(dimensionId);
    baseline[model.slug] = { value, skip };
    skips[model.slug] = skip;
    modelMeta[model.slug] = { name: model.name, slug: model.slug };
    if (!skip && value != null) {
      scores[model.slug] = fromTenths(toTenths(value));
      active.push(model.slug);
    }
  }

  return {
    state: {
      order: sortOrderByScore(active, scores, modelMeta),
      scores,
      skips,
      anchorSlug: null,
    },
    baseline,
  };
}

export function toggleAnchor(state: AxisState, slug: string): AxisState {
  if (state.scores[slug] == null) return state;
  return {
    ...state,
    anchorSlug: state.anchorSlug === slug ? null : slug,
  };
}

export function getAxisGaps(state: AxisState): AxisGap[] {
  const gaps: AxisGap[] = [];
  for (let index = 0; index < state.order.length - 1; index += 1) {
    const upperSlug = state.order[index];
    const lowerSlug = state.order[index + 1];
    const delta = fromTenths(toTenths(state.scores[upperSlug]) - toTenths(state.scores[lowerSlug]));
    gaps.push({ index, upperSlug, lowerSlug, delta });
  }
  return gaps;
}

export function getRippleSide(state: AxisState, gapIndex: number): "up" | "down" {
  if (state.anchorSlug != null) {
    const anchorIndex = state.order.indexOf(state.anchorSlug);
    if (anchorIndex !== -1 && gapIndex < anchorIndex) return "up";
  }
  return "down";
}

export function updateGapDelta(
  state: AxisState,
  gapIndex: number,
  rawNextDelta: number | string,
): AxisMutationResult {
  if (gapIndex < 0 || gapIndex >= state.order.length - 1) {
    return { ok: false, error: "无效分差位置" };
  }
  const nextDelta = resolveAxisNumber(rawNextDelta);
  if (nextDelta == null) {
    return { ok: false, error: "分差须为非负数字" };
  }

  const upperSlug = state.order[gapIndex];
  const lowerSlug = state.order[gapIndex + 1];
  const oldTenths = toTenths(state.scores[upperSlug]) - toTenths(state.scores[lowerSlug]);
  const diffTenths = toTenths(nextDelta) - oldTenths;
  if (diffTenths === 0) return { ok: true, state };

  const side = getRippleSide(state, gapIndex);
  const nextScores = { ...state.scores };

  if (side === "up") {
    for (let i = 0; i <= gapIndex; i += 1) {
      const slug = state.order[i];
      nextScores[slug] = fromTenths(toTenths(nextScores[slug]) + diffTenths);
    }
  } else {
    const minBelowTenths = toTenths(state.scores[state.order[state.order.length - 1]]);
    if (minBelowTenths - diffTenths < 0) {
      const maxAllowed = fromTenths(oldTenths + minBelowTenths);
      return {
        ok: false,
        error: `最低分将低于 0.0，最大允许分差 ${formatDimension(maxAllowed)}`,
        maxAllowed,
      };
    }
    for (let i = gapIndex + 1; i < state.order.length; i += 1) {
      const slug = state.order[i];
      nextScores[slug] = fromTenths(toTenths(nextScores[slug]) - diffTenths);
    }
  }

  return { ok: true, state: { ...state, scores: nextScores } };
}

export function updateNodeScore(
  state: AxisState,
  slug: string,
  rawNextScore: number | string,
  modelMeta?: AxisModelMeta,
): AxisMutationResult {
  if (state.scores[slug] == null) {
    return { ok: false, error: "模型未在当前轴上" };
  }
  const nextScore = resolveAxisNumber(rawNextScore);
  if (nextScore == null) {
    return { ok: false, error: "分数须为非负数字" };
  }

  const oldTenths = toTenths(state.scores[slug]);
  const nextTenths = toTenths(nextScore);
  const shiftTenths = nextTenths - oldTenths;
  if (shiftTenths === 0) return { ok: true, state };

  if (state.anchorSlug === slug) {
    const lowestTenths = toTenths(state.scores[state.order[state.order.length - 1]]);
    if (lowestTenths + shiftTenths < 0) {
      const minAllowed = fromTenths(oldTenths - lowestTenths);
      return {
        ok: false,
        error: `整轴下移后最低分将低于 0.0，最低允许 ${formatDimension(minAllowed)}`,
        minAllowed,
      };
    }
    const nextScores: Record<string, number> = { ...state.scores };
    for (const item of state.order) {
      nextScores[item] = fromTenths(toTenths(nextScores[item]) + shiftTenths);
    }
    return { ok: true, state: { ...state, scores: nextScores } };
  }

  const nextScores = { ...state.scores, [slug]: nextScore };
  return {
    ok: true,
    state: {
      ...state,
      scores: nextScores,
      order: sortOrderByScore(state.order, nextScores, modelMeta),
    },
  };
}

export function placeModelOnAxis(
  state: AxisState,
  slug: string,
  target: AxisDropTarget,
  baselineMax: number | null,
  _modelMeta: AxisModelMeta,
): AxisState {
  if (target.kind === "tie" && target.targetSlug === slug) return state;
  if (target.kind === "between" && (target.upperSlug === slug || target.lowerSlug === slug)) {
    return state;
  }

  const wasOnAxis = state.order.includes(slug);
  const cleaned = state.order.filter((item) => item !== slug);

  // Reordering the sole on-axis node onto top/bottom is a no-op.
  if (wasOnAxis && cleaned.length === 0 && (target.kind === "top" || target.kind === "bottom")) {
    return state;
  }

  let insertIndex = 0;
  let score = 0;

  if (target.kind === "empty" || cleaned.length === 0) {
    if (target.kind === "tie" || target.kind === "between") return state;
    if (target.kind === "empty" && cleaned.length > 0) return state;
    score =
      baselineMax != null && Number.isFinite(baselineMax) && baselineMax > 0
        ? fromTenths(toTenths(baselineMax * 0.8))
        : 8.0;
    insertIndex = 0;
  } else if (target.kind === "top") {
    score = fromTenths(toTenths(state.scores[cleaned[0]]) + 10);
    insertIndex = 0;
  } else if (target.kind === "bottom") {
    const bottomTenths = toTenths(state.scores[cleaned[cleaned.length - 1]]);
    if (bottomTenths >= 10) score = fromTenths(bottomTenths - 10);
    else if (bottomTenths > 0) score = fromTenths(Math.floor(bottomTenths / 2));
    else score = 0;
    insertIndex = cleaned.length;
  } else if (target.kind === "tie") {
    const targetIndex = cleaned.indexOf(target.targetSlug);
    if (targetIndex === -1 || state.scores[target.targetSlug] == null) return state;
    score = state.scores[target.targetSlug];
    insertIndex = targetIndex + 1;
  } else {
    const upperIndex = cleaned.indexOf(target.upperSlug);
    const lowerIndex = cleaned.indexOf(target.lowerSlug);
    if (upperIndex === -1 || lowerIndex === -1 || lowerIndex !== upperIndex + 1) return state;
    const upperTenths = toTenths(state.scores[target.upperSlug]);
    const lowerTenths = toTenths(state.scores[target.lowerSlug]);
    const gapTenths = upperTenths - lowerTenths;
    score =
      gapTenths >= 2
        ? fromTenths(Math.round((upperTenths + lowerTenths) / 2))
        : state.scores[target.upperSlug];
    insertIndex = upperIndex + 1;
  }

  const nextOrder = [...cleaned];
  nextOrder.splice(insertIndex, 0, slug);

  return {
    ...state,
    order: nextOrder,
    scores: { ...state.scores, [slug]: score },
    skips: { ...state.skips, [slug]: false },
  };
}

export interface NeighborDeltas {
  leftSlug: string | null;
  leftDelta: number | null;
  rightSlug: string | null;
  rightDelta: number | null;
  tiedWith: string[];
}

export function snapAxisScore(
  rawScore: number,
  shiftKey: boolean,
  existingScores?: Record<string, number>,
  excludeSlug?: string,
): { score: number; tiedSlugs: string[] } {
  const safe = Number.isFinite(rawScore) ? Math.max(0, rawScore) : 0;
  const stepTenths = shiftKey ? 5 : 1;
  const snappedTenths = Math.max(0, Math.round((safe * 10) / stepTenths) * stepTenths);
  const tiedSlugs: string[] = [];
  if (existingScores) {
    for (const [slug, value] of Object.entries(existingScores)) {
      if (slug === excludeSlug) continue;
      if (value != null && Number.isFinite(value) && toTenths(value) === snappedTenths) {
        tiedSlugs.push(slug);
      }
    }
  }
  return { score: fromTenths(snappedTenths), tiedSlugs };
}

export function placeModelAtScore(
  state: AxisState,
  slug: string,
  rawScore: number,
  modelMeta?: AxisModelMeta,
): AxisState {
  if (!Number.isFinite(rawScore) || rawScore < 0) return state;
  const score = fromTenths(toTenths(rawScore));
  const nextScores = { ...state.scores, [slug]: score };
  const nextSkips = { ...state.skips, [slug]: false };
  const active = state.order.includes(slug) ? state.order : [...state.order, slug];
  return {
    ...state,
    order: sortOrderByScore(active, nextScores, modelMeta),
    scores: nextScores,
    skips: nextSkips,
  };
}

export function computeNeighborDeltas(state: AxisState, slug: string): NeighborDeltas {
  const idx = state.order.indexOf(slug);
  if (idx === -1 || state.scores[slug] == null) {
    return { leftSlug: null, leftDelta: null, rightSlug: null, rightDelta: null, tiedWith: [] };
  }
  const selfTenths = toTenths(state.scores[slug]);
  const leftSlug = idx + 1 < state.order.length ? state.order[idx + 1] : null;
  const rightSlug = idx - 1 >= 0 ? state.order[idx - 1] : null;
  const leftDelta = leftSlug != null ? fromTenths(selfTenths - toTenths(state.scores[leftSlug])) : null;
  const rightDelta = rightSlug != null ? fromTenths(toTenths(state.scores[rightSlug]) - selfTenths) : null;
  const tiedWith = state.order.filter((other) => other !== slug && toTenths(state.scores[other]) === selfTenths);
  return { leftSlug, leftDelta, rightSlug, rightDelta, tiedWith };
}

export function removeModelFromAxis(state: AxisState, slug: string, markSkip: boolean): AxisState {
  const nextScores = { ...state.scores };
  delete nextScores[slug];
  return {
    order: state.order.filter((item) => item !== slug),
    scores: nextScores,
    skips: { ...state.skips, [slug]: markSkip },
    anchorSlug: state.anchorSlug === slug ? null : state.anchorSlug,
  };
}

export function unskipModel(
  state: AxisState,
  baseline: Record<string, QuickEditCell>,
  slug: string,
  modelMeta: AxisModelMeta,
): AxisState {
  if (!state.skips[slug]) return state;
  const nextSkips = { ...state.skips, [slug]: false };
  const retained = baseline[slug]?.value ?? null;
  if (retained != null && Number.isFinite(retained) && retained >= 0) {
    const normalized = fromTenths(toTenths(retained));
    const nextScores = { ...state.scores, [slug]: normalized };
    const nextOrder = sortOrderByScore(
      [...state.order.filter((item) => item !== slug), slug],
      nextScores,
      modelMeta,
    );
    return { ...state, order: nextOrder, scores: nextScores, skips: nextSkips };
  }
  return { ...state, skips: nextSkips };
}

export function collectAxisChanges(
  state: AxisState,
  baseline: Record<string, QuickEditCell>,
  dimensionId: number,
): QuickEditChange[] {
  const changes: QuickEditChange[] = [];
  const slugs = Object.keys(baseline).sort(compareText);

  for (const slug of slugs) {
    const base = baseline[slug];
    const skip = Boolean(state.skips[slug]);
    const nextValue = skip ? base.value : state.scores[slug] ?? null;
    const actions: QuickEditAction[] = [];

    if (skip) {
      if (!base.skip) actions.push({ kind: "skip" });
    } else {
      if (base.skip) actions.push({ kind: "unskip" });
      if (nextValue == null) {
        if (base.value != null) actions.push({ kind: "deleteScore" });
      } else if (base.value == null || toTenths(nextValue) !== toTenths(base.value)) {
        actions.push({ kind: "score", value: nextValue });
      }
    }

    if (actions.length > 0) {
      changes.push({ slug, dimensionId, actions, value: nextValue, skip });
    }
  }

  return changes;
}

export function commitAxisChange(
  baseline: Record<string, QuickEditCell>,
  change: QuickEditChange,
): Record<string, QuickEditCell> {
  return {
    ...baseline,
    [change.slug]: { value: change.value, skip: change.skip },
  };
}

interface ComputedEntry {
  model: RankingModel;
  score: number | null;
  scoredCount: number;
  rank: number | null;
}

function rankEntries(entries: Omit<ComputedEntry, "rank">[]): Map<string, ComputedEntry> {
  const sorted = [...entries].sort((a, b) => {
    if (Boolean(a.model.hidden) !== Boolean(b.model.hidden)) return a.model.hidden ? 1 : -1;
    if ((a.score == null) !== (b.score == null)) return a.score == null ? 1 : -1;
    if (a.score != null && b.score != null && a.score !== b.score) return b.score - a.score;
    return compareNames(a.model, b.model);
  });

  const bySlug = new Map<string, ComputedEntry>();
  let rank = 0;
  for (const entry of sorted) {
    let assignedRank: number | null = null;
    if (entry.score != null && !entry.model.hidden) {
      rank += 1;
      assignedRank = rank;
    }
    bySlug.set(entry.model.slug, { ...entry, rank: assignedRank });
  }
  return bySlug;
}

export function previewDimensionImpact(
  models: RankingModel[],
  dimensions: RankingDimension[],
  dimensionId: number,
  state: AxisState,
  imputation?: Partial<EditionImputation> | null,
): AxisImpactPreview {
  const key = String(dimensionId);

  const beforeScoreSets = models.map((model) => model.scores);
  const beforeBaselines = resolveBaselines(dimensions, beforeScoreSets);
  const beforeEntries = rankEntries(
    models.map((model) => {
      const result = composite(dimensions, model.scores, beforeBaselines, model.skips);
      return { model, score: result.score, scoredCount: result.scoredCount };
    }),
  );

  const draftScoresBySlug = new Map<string, Record<string, number>>();
  const draftSkipsBySlug = new Map<string, number[]>();

  for (const model of models) {
    const scores: Record<string, number> = { ...model.scores };
    const isSkipped = Boolean(state.skips[model.slug]);
    const skips = model.skips.filter((id) => id !== dimensionId);
    if (isSkipped) {
      skips.push(dimensionId);
      // Skipped models keep their retained snapshot score for EffectiveBaselines parity.
    } else {
      const draftValue = state.scores[model.slug];
      if (draftValue != null && Number.isFinite(draftValue) && draftValue >= 0) {
        scores[key] = draftValue;
      } else {
        delete scores[key];
      }
    }
    draftScoresBySlug.set(model.slug, scores);
    draftSkipsBySlug.set(model.slug, skips);
  }

  const afterBaselines = resolveBaselines(dimensions, [...draftScoresBySlug.values()]);
  const effectiveBaselineMax = afterBaselines.get(dimensionId) ?? null;

  const policy = editionImputation(imputation);
  const convertedCandidates: number[] = [];
  for (const model of models) {
    if (state.skips[model.slug]) continue;
    const value = draftScoresBySlug.get(model.slug)?.[key];
    if (value == null || !Number.isFinite(value) || value < 0) continue;
    convertedCandidates.push(convertScore(value, effectiveBaselineMax ?? undefined));
  }
  const skipMedian = computeImputedValue(convertedCandidates, policy.skipPolicy, policy.skipPercent);
  const unratedValue = computeImputedValue(convertedCandidates, policy.unratedPolicy, policy.unratedPercent);

  const previewDimensions = dimensions.map((dimension) =>
    dimension.id === dimensionId ? { ...dimension, skipMedian, unratedValue } : dimension,
  );

  const afterEntries = rankEntries(
    models.map((model) => {
      const result = composite(
        previewDimensions,
        draftScoresBySlug.get(model.slug) ?? {},
        afterBaselines,
        draftSkipsBySlug.get(model.slug),
      );
      return { model, score: result.score, scoredCount: result.scoredCount };
    }),
  );

  const rows: AxisPreviewRow[] = [];
  const bySlug: Record<string, AxisPreviewRow> = {};

  for (const [slug, after] of afterEntries.entries()) {
    const before = beforeEntries.get(slug);
    const beforeScore = before?.score ?? null;
    const afterScore = after.score;
    const beforeRank = before?.rank ?? null;
    const afterRank = after.rank;
    const row: AxisPreviewRow = {
      slug,
      name: after.model.name,
      vendor: after.model.vendor,
      hidden: after.model.hidden,
      beforeScore,
      afterScore,
      beforeRank,
      afterRank,
      scoreDelta: beforeScore != null && afterScore != null ? afterScore - beforeScore : null,
      rankDelta: beforeRank != null && afterRank != null ? beforeRank - afterRank : null,
      scoredCount: after.scoredCount,
    };
    rows.push(row);
    bySlug[slug] = row;
  }

  return { rows, bySlug, skipMedian, unratedValue, effectiveBaselineMax };
}
