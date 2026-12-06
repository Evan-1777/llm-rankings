export interface AxisDomain {
  min: number;
  max: number;
}

export interface AxisTicks {
  step: number;
  major: number[];
  minor: number[];
}

export interface AxisLayoutItem {
  slug: string;
  score: number;
  x: number;
  left: number;
  width: number;
  lane: number;
  stackIndex: number;
  stackSize: number;
}

export interface AxisLayoutStack {
  key: number;
  score: number;
  x: number;
  slugs: string[];
  baseLane: number;
  topLane: number;
}

export interface OffscreenModel {
  slug: string;
  score: number;
}

export interface HorizontalAxisLayout {
  items: AxisLayoutItem[];
  stacks: AxisLayoutStack[];
  laneCount: number;
  offscreenLeft: OffscreenModel[];
  offscreenRight: OffscreenModel[];
  padX: number;
  innerWidth: number;
}

function toSteps(value: number, precision: number): number {
  return Math.round(value * precision + (value >= 0 ? 1e-9 : -1e-9));
}

function toTenths(value: number): number {
  return toSteps(value, 10);
}

function fromTenths(tenths: number): number {
  return Math.round(tenths) / 10;
}

export function scoreToPixelX(
  score: number,
  viewMin: number,
  viewMax: number,
  plotWidth: number,
  padX = 72,
): number {
  const innerWidth = Math.max(40, plotWidth - padX * 2);
  const span = Math.max(0.1, viewMax - viewMin);
  return padX + ((score - viewMin) / span) * innerWidth;
}

export function pixelXToScore(
  pixelX: number,
  viewMin: number,
  viewMax: number,
  plotWidth: number,
  padX = 72,
): number {
  const innerWidth = Math.max(40, plotWidth - padX * 2);
  const span = Math.max(0.1, viewMax - viewMin);
  return viewMin + ((pixelX - padX) / innerWidth) * span;
}

export function computeAutoDomain(
  scores: number[],
  effectiveBaselineMax: number | null,
  maxCap?: number,
): AxisDomain {
  const hasCap = maxCap != null && Number.isFinite(maxCap) && maxCap > 0;
  const clampDomain = (min: number, max: number): AxisDomain => {
    if (!hasCap) return { min, max };
    const cappedMax = Math.min(max, maxCap);
    const cappedMin = Math.max(0, Math.min(min, cappedMax - 0.5));
    return { min: cappedMin, max: Math.max(cappedMin + 0.5, cappedMax) };
  };

  const valid = scores.filter((value) => Number.isFinite(value) && value >= 0);
  if (valid.length === 0) {
    const max =
      effectiveBaselineMax != null && Number.isFinite(effectiveBaselineMax) && effectiveBaselineMax > 10
        ? fromTenths(Math.ceil(effectiveBaselineMax * 1.08 * 10))
        : 10;
    return clampDomain(0, max);
  }

  const allValues =
    effectiveBaselineMax != null && Number.isFinite(effectiveBaselineMax) && effectiveBaselineMax > 0
      ? [...valid, effectiveBaselineMax]
      : valid;
  const minVal = Math.min(...valid);
  const maxVal = Math.max(...allValues);
  const rawSpan = maxVal - minVal;

  if (rawSpan < 1) {
    const min = Math.max(0, fromTenths(Math.floor((minVal - 1) * 10)));
    const max = fromTenths(Math.ceil(Math.max(min + 2, maxVal + 1) * 10));
    return clampDomain(min, max);
  }

  const pad = Math.max(0.2, rawSpan * 0.09);
  const min = Math.max(0, fromTenths(Math.floor((minVal - pad) * 10)));
  const max = Math.max(min + 0.5, fromTenths(Math.ceil((maxVal + pad) * 10)));
  return clampDomain(min, max);
}

export function pickAxisTicks(min: number, max: number, targetCount = 8): AxisTicks {
  const safeMin = Math.max(0, min);
  const safeMax = Math.max(safeMin + 0.5, max);
  const span = safeMax - safeMin;
  const rough = span / Math.max(2, targetCount);
  const exp = Math.floor(Math.log10(rough));
  const pow = 10 ** exp;
  const frac = rough / pow;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  const stepTenths = Math.max(1, Math.round(nice * pow * 10));
  const step = fromTenths(stepTenths);

  const minTenths = toTenths(safeMin);
  const maxTenths = toTenths(safeMax);

  const major: number[] = [];
  const startMajor = Math.ceil(minTenths / stepTenths) * stepTenths;
  for (let t = startMajor; t <= maxTenths; t += stepTenths) {
    major.push(fromTenths(t));
  }

  let minorStepTenths = 0;
  if (stepTenths >= 10) {
    minorStepTenths = Math.round(stepTenths / 2);
  } else if (stepTenths === 5 || stepTenths === 2) {
    minorStepTenths = 1;
  }

  const minor: number[] = [];
  if (minorStepTenths >= 1) {
    const majorSet = new Set(major.map((v) => toTenths(v)));
    const startMinor = Math.ceil(minTenths / minorStepTenths) * minorStepTenths;
    for (let t = startMinor; t <= maxTenths; t += minorStepTenths) {
      if (!majorSet.has(t)) minor.push(fromTenths(t));
    }
  }

  return { step, major, minor };
}

export interface PercentageStackInput {
  key: number;
  x: number;
  label: string;
  priority: number;
}

export interface StackPercentageItem {
  key: number;
  x: number;
  labelX: number;
  width: number;
  label: string;
  priority: number;
  visible: boolean;
}

export function computeConvertedPercent(
  score: number | null | undefined,
  effectiveBaselineMax: number | null | undefined,
): number | null {
  if (
    score == null ||
    effectiveBaselineMax == null ||
    !Number.isFinite(score) ||
    !Number.isFinite(effectiveBaselineMax) ||
    score < 0 ||
    effectiveBaselineMax <= 0
  ) {
    return null;
  }
  const pct = (score / effectiveBaselineMax) * 100;
  return Number.isFinite(pct) ? pct : null;
}

export function formatConvertedPercent(
  score: number | null | undefined,
  effectiveBaselineMax: number | null | undefined,
): string {
  const pct = computeConvertedPercent(score, effectiveBaselineMax);
  if (pct == null) return "—";
  const rounded = Math.round(pct * 10 + 1e-9) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

/**
 * Places one centered percentage readout below each stack using priority-descending
 * greedy collision avoidance. Higher-priority focus items (drag > hover > selected >
 * anchor) stay visible and nudge symmetrically only when colliding with another focus
 * item; regular items never offset horizontally and yield cleanly when crowded.
 */
export function layoutStackPercentages(
  stacks: PercentageStackInput[],
  {
    minX,
    maxX,
    minGap = 6,
    charWidth = 6.5,
    minWidth = 28,
  }: {
    minX: number;
    maxX: number;
    minGap?: number;
    charWidth?: number;
    minWidth?: number;
  },
): StackPercentageItem[] {
  const widthFor = (label: string) => Math.max(minWidth, Math.ceil(label.length * charWidth + 4));
  const collidesWithAny = (cx: number, w: number, list: Array<{ labelX: number; width: number }>) =>
    list.some((item) => Math.abs(cx - item.labelX) < (w + item.width) / 2 + minGap - 1e-6);

  const clampCenter = (cx: number, w: number) => {
    const low = minX + w / 2;
    const high = maxX - w / 2;
    if (low > high) return (minX + maxX) / 2;
    return Math.max(low, Math.min(high, cx));
  };

  const placed: StackPercentageItem[] = [];
  const results = new Map<number, StackPercentageItem>();

  const focusStacks = stacks
    .filter((stack) => stack.priority > 0)
    .sort((a, b) => b.priority - a.priority || a.x - b.x);

  for (const stack of focusStacks) {
    const w = widthFor(stack.label);
    let labelX = clampCenter(stack.x, w);
    if (collidesWithAny(labelX, w, placed)) {
      const candidates: number[] = [];
      for (const other of placed) {
        const delta = (other.width + w) / 2 + minGap + 0.01;
        candidates.push(clampCenter(other.labelX - delta, w), clampCenter(other.labelX + delta, w));
      }
      const valid = candidates.filter((cand) => !collidesWithAny(cand, w, placed));
      if (valid.length > 0) {
        valid.sort((a, b) => Math.abs(a - stack.x) - Math.abs(b - stack.x));
        labelX = valid[0];
      } else {
        // Fallback outside bounds if plot span is narrower than focus cluster width.
        const fallbackCandidates: number[] = [];
        for (const other of placed) {
          const delta = (other.width + w) / 2 + minGap + 0.01;
          fallbackCandidates.push(other.labelX - delta, other.labelX + delta);
        }
        const open = fallbackCandidates.filter((cand) => !collidesWithAny(cand, w, placed));
        if (open.length > 0) {
          open.sort((a, b) => Math.abs(a - stack.x) - Math.abs(b - stack.x));
          labelX = open[0];
        }
      }
    }
    const item: StackPercentageItem = {
      key: stack.key,
      x: stack.x,
      labelX,
      width: w,
      label: stack.label,
      priority: stack.priority,
      visible: true,
    };
    placed.push(item);
    results.set(stack.key, item);
  }

  const regularStacks = stacks
    .filter((stack) => stack.priority <= 0)
    .sort((a, b) => a.x - b.x);

  for (const stack of regularStacks) {
    const w = widthFor(stack.label);
    const fitsRange = stack.x - w / 2 >= minX - 1e-6 && stack.x + w / 2 <= maxX + 1e-6;
    const visible = fitsRange && !collidesWithAny(stack.x, w, placed);
    const item: StackPercentageItem = {
      key: stack.key,
      x: stack.x,
      labelX: stack.x,
      width: w,
      label: stack.label,
      priority: stack.priority,
      visible,
    };
    if (visible) placed.push(item);
    results.set(stack.key, item);
  }

  return stacks.map((stack) => results.get(stack.key)!);
}

export function computeSkipMedianRawScore(
  skipMedian: number | null | undefined,
  effectiveBaselineMax: number | null | undefined,
): number | null {
  if (
    skipMedian == null ||
    effectiveBaselineMax == null ||
    !Number.isFinite(skipMedian) ||
    !Number.isFinite(effectiveBaselineMax) ||
    effectiveBaselineMax <= 0
  ) {
    return null;
  }
  return (skipMedian / 100) * effectiveBaselineMax;
}

export function computeDenseClusterRange(scores: number[]): AxisDomain | null {
  const valid = scores.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (valid.length < 4) return null;
  const totalSpan = valid[valid.length - 1] - valid[0];
  if (totalSpan < 0.8) return null;

  const q1 = valid[Math.floor((valid.length - 1) * 0.25)];
  const q3 = valid[Math.floor((valid.length - 1) * 0.75)];
  const iqr = q3 - q1;
  const tolerance = 1.5 * Math.max(iqr, 0.2);
  const lowFence = q1 - tolerance;
  const highFence = q3 + tolerance;

  const inliers = valid.filter((v) => v >= lowFence && v <= highFence);
  if (inliers.length < 3 || inliers.length >= valid.length) return null;

  const inlierSpan = inliers[inliers.length - 1] - inliers[0];
  if (inlierSpan >= totalSpan * 0.65) return null;

  const pad = Math.max(0.2, fromTenths(Math.ceil(Math.max(inlierSpan * 0.18, 0.2) * 10)));
  const min = Math.max(0, fromTenths(Math.floor((inliers[0] - pad) * 10)));
  const max = Math.max(min + 0.5, fromTenths(Math.ceil((inliers[inliers.length - 1] + pad) * 10)));
  return { min, max };
}

export function layoutHorizontalAxis({
  order,
  scores,
  viewMin,
  viewMax,
  plotWidth,
  labelWidth = 128,
  minGapX = 8,
  padX = 72,
  precision = 10,
}: {
  order: string[];
  scores: Record<string, number>;
  viewMin: number;
  viewMax: number;
  plotWidth: number;
  labelWidth?: number;
  minGapX?: number;
  padX?: number;
  precision?: number;
}): HorizontalAxisLayout {
  const innerWidth = Math.max(40, plotWidth - padX * 2);
  const safePrecision = precision > 0 && Number.isFinite(precision) ? precision : 10;
  const minStep = toSteps(viewMin, safePrecision);
  const maxStep = toSteps(viewMax, safePrecision);

  const offscreenLeft: OffscreenModel[] = [];
  const offscreenRight: OffscreenModel[] = [];
  const clusterMap = new Map<number, { stepKey: number; score: number; slugs: string[] }>();

  for (const slug of order) {
    const score = scores[slug];
    if (score == null || !Number.isFinite(score)) continue;
    const stepKey = toSteps(score, safePrecision);
    if (stepKey < minStep) {
      offscreenLeft.push({ slug, score });
      continue;
    }
    if (stepKey > maxStep) {
      offscreenRight.push({ slug, score });
      continue;
    }
    const existing = clusterMap.get(stepKey);
    if (existing) {
      existing.slugs.push(slug);
    } else {
      clusterMap.set(stepKey, { stepKey, score, slugs: [slug] });
    }
  }

  offscreenLeft.sort((a, b) => a.score - b.score);
  offscreenRight.sort((a, b) => a.score - b.score);

  const clusters = [...clusterMap.values()].sort((a, b) => a.stepKey - b.stepKey);
  const lanes: Array<Array<{ left: number; right: number }>> = [];
  const items: AxisLayoutItem[] = [];
  const stacks: AxisLayoutStack[] = [];

  for (const cluster of clusters) {
    const x = scoreToPixelX(cluster.score, viewMin, viewMax, plotWidth, padX);
    const boxLeft = x - labelWidth / 2;
    const occLeft = boxLeft - minGapX / 2;
    const occRight = boxLeft + labelWidth + minGapX / 2;
    const stackSize = cluster.slugs.length;

    let baseLane = 0;
    while (true) {
      let fits = true;
      for (let offset = 0; offset < stackSize; offset += 1) {
        const laneBoxes = lanes[baseLane + offset];
        if (!laneBoxes) continue;
        if (laneBoxes.some((box) => !(box.right <= occLeft || box.left >= occRight))) {
          fits = false;
          break;
        }
      }
      if (fits) break;
      baseLane += 1;
    }

    for (let offset = 0; offset < stackSize; offset += 1) {
      const laneIndex = baseLane + offset;
      if (!lanes[laneIndex]) lanes[laneIndex] = [];
      lanes[laneIndex].push({ left: occLeft, right: occRight });
    }

    cluster.slugs.forEach((slug, stackIndex) => {
      items.push({
        slug,
        score: cluster.score,
        x,
        left: boxLeft,
        width: labelWidth,
        lane: baseLane + stackIndex,
        stackIndex,
        stackSize,
      });
    });

    stacks.push({
      key: cluster.stepKey,
      score: cluster.score,
      x,
      slugs: cluster.slugs,
      baseLane,
      topLane: baseLane + stackSize - 1,
    });
  }

  return {
    items,
    stacks,
    laneCount: lanes.length,
    offscreenLeft,
    offscreenRight,
    padX,
    innerWidth,
  };
}
