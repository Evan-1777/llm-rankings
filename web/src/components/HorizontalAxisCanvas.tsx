import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EditionImputation, RankingModel } from "../api/types";
import {
  computeNeighborDeltas,
  placeModelAtScore,
  snapAxisScore,
  updateNodeScore,
  type AxisModelMeta,
  type AxisState,
} from "../domain/axisEdit";
import {
  computeAutoDomain,
  computeChipCalloutBox,
  computeDenseClusterRange,
  computeSkipMedianRawScore,
  formatConvertedPercent,
  layoutHorizontalAxis,
  layoutStackPercentages,
  measureAxisChipWidth,
  pickAxisTicks,
  pixelXToScore,
  scoreToPixelX,
  splitAxisChipName,
  type AxisDomain,
} from "../domain/axisLayout";
import { formatDimension, formatSkipRefLabel } from "../domain/ranking";
import { Icon } from "./Icons";
import styles from "./HorizontalAxisCanvas.module.css";

export interface PoolDragState {
  slug: string;
  clientX: number;
  clientY: number;
  shiftKey?: boolean;
}

export interface HorizontalAxisCanvasProps {
  axisState: AxisState;
  modelBySlug: Record<string, RankingModel>;
  modelMeta: AxisModelMeta;
  effectiveBaselineMax: number | null;
  configuredBaselineMax?: number | null;
  retainedSkippedMax?: number | null;
  skipMedian: number | null;
  imputation?: Partial<EditionImputation> | null;
  saving: boolean;
  selectedSlug: string | null;
  hoveredSlug: string | null;
  focusRequest?: { slug: string; nonce: number } | null;
  poolDrag?: PoolDragState | null;
  onSelectSlug: (slug: string | null) => void;
  onHoverSlug: (slug: string | null) => void;
  onCommitAxis: (next: AxisState) => void;
  poolDropTargetRef?: { current: { slug: string; score: number } | null };
}

const MIN_GAP_X = 8;
const PAD_X = 72;
const TOP_MARGIN = 40;
const LANE_HEIGHT = 34;
const TAG_HEIGHT = 28;
const STEM_BASE_GAP = 16;
const PCT_BAND_TOP = 8;
const RULER_OFFSET = 30;
const RULER_HEIGHT = 30;
const DRAG_THRESHOLD_PX = 4;

interface DragPreview {
  slug: string;
  startX: number;
  startY: number;
  active: boolean;
  shiftKey: boolean;
  snappedScore: number;
  tiedSlugs: string[];
  state: AxisState;
  floorWarning: string | null;
}

interface BrushState {
  startX: number;
  endX: number;
  active: boolean;
}

function formatTick(value: number, step: number): string {
  const rounded = Math.round(value * 10) / 10;
  return step < 1 || rounded % 1 !== 0 ? rounded.toFixed(1) : String(Math.round(rounded));
}

function clampViewDomain(min: number, max: number): AxisDomain {
  const safeMin = Math.max(0, Math.round(min * 10) / 10);
  const safeMax = Math.max(safeMin + 0.5, Math.round(max * 10) / 10);
  return { min: safeMin, max: safeMax };
}

export function HorizontalAxisCanvas({
  axisState,
  modelBySlug,
  modelMeta,
  effectiveBaselineMax,
  configuredBaselineMax = null,
  retainedSkippedMax = null,
  skipMedian,
  imputation,
  saving,
  selectedSlug,
  hoveredSlug,
  focusRequest,
  poolDrag,
  onSelectSlug,
  onHoverSlug,
  onCommitAxis,
  poolDropTargetRef,
}: HorizontalAxisCanvasProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [plotWidth, setPlotWidth] = useState(1000);
  const [scrollViewport, setScrollViewport] = useState({ left: 0, width: 1000 });
  const [focusedSlug, setFocusedSlug] = useState<string | null>(null);
  const [customDomain, setCustomDomain] = useState<AxisDomain | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const dragRef = useRef<DragPreview | null>(null);
  const [brush, setBrush] = useState<BrushState | null>(null);
  const brushRef = useRef<BrushState | null>(null);

  const scoresList = useMemo(
    () => axisState.order.map((slug) => axisState.scores[slug]).filter((v) => v != null && Number.isFinite(v)),
    [axisState.order, axisState.scores],
  );
  // Freeze autoDomain during pointer drag so dragging past the top score never shifts the scale under the cursor.
  const autoDomain = useMemo(
    () => computeAutoDomain(scoresList, effectiveBaselineMax),
    [effectiveBaselineMax, scoresList],
  );
  const denseCluster = useMemo(() => computeDenseClusterRange(scoresList), [scoresList]);

  const viewDomain = customDomain ?? autoDomain;
  const fullSpan = Math.max(0.5, autoDomain.max - autoDomain.min);
  const viewSpan = Math.max(0.5, viewDomain.max - viewDomain.min);
  const zoomRatio = Math.max(0.1, fullSpan / viewSpan);

  // Measure plot stage & scroll container widths smoothly when viewport or scroll area resizes.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const scroller = scrollRef.current;
    if (!stage) return;
    const measure = () => {
      const next = Math.max(720, Math.round(stage.clientWidth));
      setPlotWidth((curr) => (Math.abs(curr - next) <= 1 ? curr : next));
      if (scroller) {
        const left = Math.round(scroller.scrollLeft);
        const width = Math.round(scroller.clientWidth);
        setScrollViewport((curr) =>
          Math.abs(curr.left - left) <= 1 && Math.abs(curr.width - width) <= 1 ? curr : { left, width },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    if (scroller) observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  // Center or reveal offscreen node when requested from preview table click.
  useEffect(() => {
    if (!focusRequest) return;
    const score = axisState.scores[focusRequest.slug];
    if (score == null) return;
    if (score < viewDomain.min || score > viewDomain.max) {
      const half = viewSpan / 2;
      const nextMin = Math.max(0, score - half);
      const nextMax = nextMin + viewSpan;
      setCustomDomain(clampViewDomain(nextMin, nextMax));
    }
    const scrollEl = scrollRef.current;
    if (scrollEl && scrollEl.scrollWidth > scrollEl.clientWidth) {
      const targetX = scoreToPixelX(score, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
      scrollEl.scrollTo({ left: Math.max(0, targetX - scrollEl.clientWidth / 2), behavior: "smooth" });
    }
  }, [axisState.scores, focusRequest, plotWidth, viewDomain.max, viewDomain.min, viewSpan]);

  // Project external pool drag cursor onto exact horizontal axis score when pointer hovers canvas.
  const poolHover = useMemo(() => {
    if (!poolDrag || !stageRef.current) return null;
    const rect = stageRef.current.getBoundingClientRect();
    if (
      poolDrag.clientX < rect.left - 8 ||
      poolDrag.clientX > rect.right + 8 ||
      poolDrag.clientY < rect.top - 24 ||
      poolDrag.clientY > rect.bottom + 24
    ) {
      return null;
    }
    const localX = poolDrag.clientX - rect.left;
    const raw = pixelXToScore(localX, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
    const snapped = snapAxisScore(raw, Boolean(poolDrag.shiftKey), axisState.scores);
    const previewState = placeModelAtScore(axisState, poolDrag.slug, snapped.score, modelMeta);
    const deltas = computeNeighborDeltas(previewState, poolDrag.slug);
    return {
      slug: poolDrag.slug,
      score: snapped.score,
      x: scoreToPixelX(snapped.score, viewDomain.min, viewDomain.max, plotWidth, PAD_X),
      tiedCount: snapped.tiedSlugs.length,
      deltas,
    };
  }, [axisState, modelMeta, plotWidth, poolDrag, viewDomain.max, viewDomain.min]);

  if (poolDropTargetRef) {
    poolDropTargetRef.current = poolHover ? { slug: poolHover.slug, score: poolHover.score } : null;
  }

  const effectiveState = dragPreview?.active ? dragPreview.state : axisState;
  const activeFocusSlug = dragPreview?.active ? dragPreview.slug : hoveredSlug ?? focusedSlug ?? selectedSlug;
  const activeCalloutSlug = dragPreview?.active ? null : hoveredSlug ?? focusedSlug ?? selectedSlug;

  // Freeze chip widths on un-dragged axisState with 5-char score placeholder ("100.0") so crossing 10/100 during drag never shifts lanes.
  const { widthsBySlug, truncatedBySlug } = useMemo(() => {
    const widths: Record<string, number> = {};
    const truncated: Record<string, boolean> = {};
    for (const slug of axisState.order) {
      const model = modelBySlug[slug];
      const badgeCount = axisState.anchorSlug === slug || model?.hidden ? 1 : 0;
      const measured = measureAxisChipWidth({
        name: model?.name ?? slug,
        scoreText: "100.0",
        badgeCount,
      });
      widths[slug] = measured.width;
      truncated[slug] = measured.truncated;
    }
    return { widthsBySlug: widths, truncatedBySlug: truncated };
  }, [axisState.anchorSlug, axisState.order, modelBySlug]);

  const layout = useMemo(
    () =>
      layoutHorizontalAxis({
        order: effectiveState.order,
        scores: effectiveState.scores,
        viewMin: viewDomain.min,
        viewMax: viewDomain.max,
        plotWidth,
        widthsBySlug,
        minGapX: MIN_GAP_X,
        padX: PAD_X,
        edgePad: 8,
      }),
    [effectiveState.order, effectiveState.scores, plotWidth, viewDomain.max, viewDomain.min, widthsBySlug],
  );

  const ticks = useMemo(() => pickAxisTicks(viewDomain.min, viewDomain.max, 9), [viewDomain.max, viewDomain.min]);
  const liveEffectiveBaselineMax = useMemo(() => {
    if (configuredBaselineMax != null && Number.isFinite(configuredBaselineMax) && configuredBaselineMax > 0) {
      return configuredBaselineMax;
    }
    let max = -1;
    let found = false;
    for (const slug of effectiveState.order) {
      const value = effectiveState.scores[slug];
      if (value != null && Number.isFinite(value) && value >= 0) {
        if (!found || value > max) max = value;
        found = true;
      }
    }
    if (poolHover && Number.isFinite(poolHover.score) && poolHover.score >= 0) {
      if (!found || poolHover.score > max) max = poolHover.score;
      found = true;
    }
    if (retainedSkippedMax != null && Number.isFinite(retainedSkippedMax) && retainedSkippedMax >= 0) {
      if (!found || retainedSkippedMax > max) max = retainedSkippedMax;
      found = true;
    }
    return found ? max : effectiveBaselineMax;
  }, [configuredBaselineMax, effectiveBaselineMax, effectiveState.order, effectiveState.scores, poolHover, retainedSkippedMax]);

  const percentageItems = useMemo(() => {
    const inputs = layout.stacks.map((stack) => {
      let priority = 0;
      if (dragPreview?.active && stack.slugs.includes(dragPreview.slug)) priority = 4;
      else if (hoveredSlug != null && stack.slugs.includes(hoveredSlug)) priority = 3;
      else if (selectedSlug != null && stack.slugs.includes(selectedSlug)) priority = 2;
      else if (effectiveState.anchorSlug != null && stack.slugs.includes(effectiveState.anchorSlug)) priority = 1;
      return {
        key: stack.key,
        x: stack.x,
        label: formatConvertedPercent(stack.score, liveEffectiveBaselineMax),
        priority,
      };
    });
    return layoutStackPercentages(inputs, {
      minX: 16,
      maxX: plotWidth - 16,
      minGap: 6,
    });
  }, [dragPreview, effectiveState.anchorSlug, hoveredSlug, layout.stacks, liveEffectiveBaselineMax, plotWidth, selectedSlug]);

  const stackByKey = useMemo(() => {
    const map = new Map<number, (typeof layout.stacks)[number]>();
    for (const stack of layout.stacks) map.set(stack.key, stack);
    return map;
  }, [layout.stacks]);

  const skipMedianRaw = useMemo(
    () => computeSkipMedianRawScore(skipMedian, effectiveBaselineMax),
    [effectiveBaselineMax, skipMedian],
  );

  const laneRows = Math.max(2, layout.laneCount);
  const axisY = TOP_MARGIN + laneRows * LANE_HEIGHT + STEM_BASE_GAP;
  const rulerY = axisY + RULER_OFFSET;
  const totalHeight = rulerY + RULER_HEIGHT;
  const tagTopForLane = (lane: number) => axisY - STEM_BASE_GAP - (lane + 1) * LANE_HEIGHT + 6;

  const calloutItem = activeCalloutSlug ? layout.items.find((item) => item.slug === activeCalloutSlug) ?? null : null;
  const calloutModel = calloutItem ? modelBySlug[calloutItem.slug] ?? null : null;
  const calloutBox = calloutItem
    ? computeChipCalloutBox({
        itemLeft: calloutItem.left,
        itemWidth: calloutItem.width,
        chipTop: tagTopForLane(calloutItem.lane),
        tagHeight: TAG_HEIGHT,
        totalHeight,
        plotWidth,
        scrollLeft: scrollViewport.left,
        viewportWidth: scrollViewport.width,
        minTopForAbove: 72,
      })
    : null;

  const clampHudCenterX = (rawX: number) => {
    const visibleLeft = scrollViewport.left;
    const visibleRight = scrollViewport.width > 0 ? scrollViewport.left + scrollViewport.width : plotWidth;
    const safeMinX = Math.max(8, visibleLeft + 8);
    const safeMaxX = Math.max(safeMinX + 160, Math.min(plotWidth - 8, visibleRight - 8));
    const halfPad = Math.min(120, Math.floor((safeMaxX - safeMinX) * 0.36));
    return Math.max(safeMinX + halfPad, Math.min(safeMaxX - halfPad, rawX));
  };

  // Global mouse/pointer tracking for continuous horizontal node drag.
  useEffect(() => {
    if (!dragPreview) return;
    const onMove = (event: PointerEvent) => {
      const curr = dragRef.current;
      if (!curr || !stageRef.current) return;
      const dist = Math.hypot(event.clientX - curr.startX, event.clientY - curr.startY);
      const active = curr.active || dist >= DRAG_THRESHOLD_PX;
      if (!active) return;

      const rect = stageRef.current.getBoundingClientRect();
      const localX = Math.max(PAD_X, Math.min(rect.width - PAD_X, event.clientX - rect.left));
      const rawScore = pixelXToScore(localX, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
      const snapped = snapAxisScore(rawScore, event.shiftKey, axisState.scores, curr.slug);

      let nextState: AxisState;
      let floorWarning: string | null = null;
      let finalScore = snapped.score;

      if (axisState.anchorSlug === curr.slug) {
        const res = updateNodeScore(axisState, curr.slug, snapped.score, modelMeta);
        if (res.ok) {
          nextState = res.state;
        } else if (res.minAllowed != null) {
          const floored = updateNodeScore(axisState, curr.slug, res.minAllowed, modelMeta);
          nextState = floored.ok ? floored.state : axisState;
          finalScore = res.minAllowed;
          floorWarning = "触及 0.0 下限";
        } else {
          nextState = axisState;
        }
      } else {
        nextState = placeModelAtScore(axisState, curr.slug, snapped.score, modelMeta);
      }

      const next: DragPreview = {
        ...curr,
        active: true,
        shiftKey: event.shiftKey,
        snappedScore: finalScore,
        tiedSlugs: snapped.tiedSlugs,
        state: nextState,
        floorWarning,
      };
      dragRef.current = next;
      setDragPreview(next);
    };

    const onUp = () => {
      const curr = dragRef.current;
      dragRef.current = null;
      setDragPreview(null);
      if (!curr) return;
      if (!curr.active) {
        onSelectSlug(selectedSlug === curr.slug ? null : curr.slug);
        return;
      }
      onSelectSlug(curr.slug);
      onCommitAxis(curr.state);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [
    axisState,
    dragPreview != null,
    modelMeta,
    onCommitAxis,
    onSelectSlug,
    plotWidth,
    selectedSlug,
    viewDomain.max,
    viewDomain.min,
  ]);

  // Global mouse tracking for ruler brush-select zoom.
  useEffect(() => {
    if (!brush) return;
    const onMove = (event: PointerEvent) => {
      const curr = brushRef.current;
      if (!curr || !stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      const localX = Math.max(PAD_X, Math.min(rect.width - PAD_X, event.clientX - rect.left));
      const active = curr.active || Math.abs(localX - curr.startX) >= 6;
      const next = { ...curr, endX: localX, active };
      brushRef.current = next;
      setBrush(next);
    };
    const onUp = () => {
      const curr = brushRef.current;
      brushRef.current = null;
      setBrush(null);
      if (!curr || !curr.active) return;
      const leftX = Math.min(curr.startX, curr.endX);
      const rightX = Math.max(curr.startX, curr.endX);
      const sMin = pixelXToScore(leftX, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
      const sMax = pixelXToScore(rightX, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
      if (sMax - sMin >= 0.4) {
        setCustomDomain(clampViewDomain(sMin, sMax));
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [brush != null, plotWidth, viewDomain.max, viewDomain.min]);

  const zoomBy = (factor: number) => {
    const center = (viewDomain.min + viewDomain.max) / 2;
    const nextSpan = Math.max(0.5, Math.min(Math.max(fullSpan * 1.4, 10), viewSpan * factor));
    const nextMin = Math.max(0, center - nextSpan / 2);
    const nextMax = nextMin + nextSpan;
    setCustomDomain(clampViewDomain(nextMin, nextMax));
  };

  const baselineX =
    liveEffectiveBaselineMax != null &&
    liveEffectiveBaselineMax >= viewDomain.min - 1e-9 &&
    liveEffectiveBaselineMax <= viewDomain.max + 1e-9
      ? scoreToPixelX(liveEffectiveBaselineMax, viewDomain.min, viewDomain.max, plotWidth, PAD_X)
      : null;

  const skipMedianX =
    skipMedianRaw != null &&
    skipMedianRaw >= viewDomain.min - 1e-9 &&
    skipMedianRaw <= viewDomain.max + 1e-9
      ? scoreToPixelX(skipMedianRaw, viewDomain.min, viewDomain.max, plotWidth, PAD_X)
      : null;

  const refLabelsClose = baselineX != null && skipMedianX != null && Math.abs(baselineX - skipMedianX) < 120;
  const skipOnLeft = skipMedianX != null && baselineX != null && skipMedianX <= baselineX;
  const skipLabelAnchor = !refLabelsClose
    ? "middle"
    : skipOnLeft
      ? skipMedianX! < 110
        ? "start"
        : "end"
      : "start";
  const skipLabelX =
    skipMedianX == null
      ? 0
      : !refLabelsClose
        ? skipMedianX
        : skipLabelAnchor === "end"
          ? skipMedianX - 6
          : skipMedianX + 6;
  const skipLabelY =
    refLabelsClose && skipOnLeft && skipMedianX! < 110
      ? 28
      : 14;
  const baseLabelAnchor = !refLabelsClose ? "middle" : skipOnLeft ? "start" : "end";
  const baseLabelX =
    baselineX == null
      ? 0
      : !refLabelsClose
        ? baselineX
        : baseLabelAnchor === "start"
          ? baselineX + 6
          : baselineX - 6;

  const dragHudDeltas =
    dragPreview?.active ? computeNeighborDeltas(dragPreview.state, dragPreview.slug) : null;

  const skipRefLabel = formatSkipRefLabel(imputation);
  const focusMatchesCluster =
    denseCluster != null &&
    customDomain != null &&
    Math.abs(customDomain.min - denseCluster.min) < 0.05 &&
    Math.abs(customDomain.max - denseCluster.max) < 0.05;

  return (
    <section className={styles.canvasWrap} aria-label="横向真比例标尺画布">
      <div className={styles.viewBar}>
        <div className={styles.viewMeta}>
          <span>
            区间 {viewDomain.min.toFixed(1)} – {viewDomain.max.toFixed(1)}
          </span>
          <span className={styles.zoomBadge}>{zoomRatio.toFixed(1)}×</span>
          {liveEffectiveBaselineMax != null ? (
            <span className={styles.refSummary}>基准 {formatDimension(liveEffectiveBaselineMax)}</span>
          ) : null}
          {skipMedianRaw != null ? (
            <span className={styles.refSummary}>
              {skipRefLabel} {formatDimension(skipMedianRaw)}
            </span>
          ) : null}
        </div>
        <div className={styles.viewActions}>
          <button
            type="button"
            className={styles.viewBtn}
            aria-label="缩小视野"
            title="缩小视野"
            disabled={customDomain == null && viewSpan >= fullSpan}
            onClick={() => zoomBy(1.5)}
          >
            <Icon name="zoomOut" size={14} />
          </button>
          <button
            type="button"
            className={styles.viewBtn}
            aria-label="放大视野"
            title="放大视野"
            disabled={viewSpan <= 0.55}
            onClick={() => zoomBy(0.6)}
          >
            <Icon name="zoomIn" size={14} />
          </button>
          {denseCluster ? (
            <button
              type="button"
              className={`${styles.viewBtn} ${focusMatchesCluster ? styles.viewBtnActive : ""}`}
              aria-label="聚焦密集区"
              title="聚焦密集区"
              onClick={() => setCustomDomain(denseCluster)}
            >
              <Icon name="focusCluster" size={14} />
            </button>
          ) : null}
          <button
            type="button"
            className={styles.viewBtn}
            aria-label="重置全览"
            title="重置全览"
            disabled={customDomain == null}
            onClick={() => setCustomDomain(null)}
          >
            <Icon name="resetView" size={14} />
          </button>
        </div>
      </div>

      <div className={styles.canvasShell}>
        <div
          ref={scrollRef}
          className={styles.canvasScroll}
          onScroll={(event) => {
            const el = event.currentTarget;
            setScrollViewport({
              left: Math.round(el.scrollLeft),
              width: Math.round(el.clientWidth),
            });
          }}
        >
          <div
            ref={stageRef}
            className={styles.plotStage}
            style={{ height: totalHeight }}
          >
            <svg
              className={styles.svgLayer}
              width={plotWidth}
              height={totalHeight}
              viewBox={`0 0 ${plotWidth} ${totalHeight}`}
              aria-hidden="true"
            >
              {/* Baseline & skip imputation vertical reference lines */}
              {skipMedianX != null && skipMedianRaw != null ? (
                <g>
                  <line
                    x1={skipMedianX}
                    y1={18}
                    x2={skipMedianX}
                    y2={axisY}
                    stroke="#6b665a"
                    strokeWidth="1.2"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={skipLabelX}
                    y={skipLabelY}
                    textAnchor={skipLabelAnchor}
                    fill="#6b665a"
                    fontSize="10"
                    fontFamily="var(--font-mono)"
                  >
                    {skipRefLabel} {formatDimension(skipMedianRaw)}
                  </text>
                </g>
              ) : null}

              {baselineX != null && liveEffectiveBaselineMax != null ? (
                <g>
                  <line
                    x1={baselineX}
                    y1={18}
                    x2={baselineX}
                    y2={axisY}
                    stroke="#14130f"
                    strokeWidth="1.2"
                    strokeDasharray="5 3"
                  />
                  <text
                    x={baseLabelX}
                    y={14}
                    textAnchor={baseLabelAnchor}
                    fill="#14130f"
                    fontSize="10"
                    fontFamily="var(--font-mono)"
                  >
                    基准 {formatDimension(liveEffectiveBaselineMax)}
                  </text>
                </g>
              ) : null}

              {/* Pure vertical stems (strictly x1 === x2) from stacks down to true score ticks */}
              {layout.stacks.map((stack) => {
                const topY = tagTopForLane(stack.topLane) + TAG_HEIGHT / 2;
                const hasActive =
                  activeFocusSlug != null && stack.slugs.includes(activeFocusSlug);
                const hasAnchor =
                  effectiveState.anchorSlug != null && stack.slugs.includes(effectiveState.anchorSlug);
                const dimmed = activeFocusSlug != null && !hasActive;
                const stroke = hasActive || hasAnchor ? "#b92a20" : "#6b665a";
                return (
                  <g key={stack.key} opacity={dimmed ? 0.25 : 1}>
                    <line
                      x1={stack.x}
                      y1={topY}
                      x2={stack.x}
                      y2={axisY}
                      stroke={stroke}
                      strokeWidth={hasActive ? 1.8 : 1.2}
                    />
                    {hasAnchor ? (
                      <polygon
                        points={`${stack.x},${axisY - 5} ${stack.x + 5},${axisY} ${stack.x},${axisY + 5} ${stack.x - 5},${axisY}`}
                        fill="#b92a20"
                      />
                    ) : (
                      <rect
                        x={stack.x - 3}
                        y={axisY - 3}
                        width={6}
                        height={6}
                        fill={hasActive ? "#b92a20" : "#14130f"}
                      />
                    )}
                  </g>
                );
              })}

              {/* Pool drag live drop line */}
              {poolHover ? (
                <line
                  x1={poolHover.x}
                  y1={16}
                  x2={poolHover.x}
                  y2={axisY}
                  stroke="#b92a20"
                  strokeWidth="1.6"
                  strokeDasharray="4 2"
                />
              ) : null}

              {/* Active drag live guide line */}
              {dragPreview?.active ? (
                <line
                  x1={scoreToPixelX(dragPreview.snappedScore, viewDomain.min, viewDomain.max, plotWidth, PAD_X)}
                  y1={16}
                  x2={scoreToPixelX(dragPreview.snappedScore, viewDomain.min, viewDomain.max, plotWidth, PAD_X)}
                  y2={axisY}
                  stroke="#b92a20"
                  strokeWidth="1.6"
                  strokeDasharray="3 2"
                />
              ) : null}

              {/* Node axis line + separated bottom ruler layer with adaptive ticks */}
              <line
                x1={PAD_X}
                y1={axisY}
                x2={plotWidth - PAD_X}
                y2={axisY}
                stroke="#d3ccbc"
                strokeWidth="1"
              />
              <line
                x1={PAD_X}
                y1={rulerY}
                x2={plotWidth - PAD_X}
                y2={rulerY}
                stroke="#14130f"
                strokeWidth="1.2"
              />
              {ticks.minor.map((value) => {
                const tx = scoreToPixelX(value, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
                return (
                  <line
                    key={`min-${value}`}
                    x1={tx}
                    y1={rulerY}
                    x2={tx}
                    y2={rulerY + 5}
                    stroke="#6b665a"
                    strokeWidth="1"
                  />
                );
              })}
              {ticks.major.map((value) => {
                const tx = scoreToPixelX(value, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
                return (
                  <g key={`maj-${value}`}>
                    <line
                      x1={tx}
                      y1={rulerY}
                      x2={tx}
                      y2={rulerY + 9}
                      stroke="#14130f"
                      strokeWidth="1.3"
                    />
                    <text
                      x={tx}
                      y={rulerY + 23}
                      textAnchor="middle"
                      fill="#3f3b33"
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                    >
                      {formatTick(value, ticks.step)}
                    </text>
                  </g>
                );
              })}
            </svg>

            {/* Percentage layer between node axis and ruler band */}
            <div className={styles.pctLayer} aria-hidden="true">
              {percentageItems.map((pctItem) => {
                if (!pctItem.visible) return null;
                const stack = stackByKey.get(pctItem.key);
                const hasActive = Boolean(activeFocusSlug && stack?.slugs.includes(activeFocusSlug));
                const hasAnchor = Boolean(
                  effectiveState.anchorSlug && stack?.slugs.includes(effectiveState.anchorSlug),
                );
                const dimmed = activeFocusSlug != null && !hasActive;
                return (
                  <span
                    key={pctItem.key}
                    className={[
                      styles.pctItem,
                      hasActive || hasAnchor ? styles.pctItemFocus : "",
                      dimmed ? styles.pctItemDimmed : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      left: pctItem.labelX,
                      top: axisY + PCT_BAND_TOP,
                    }}
                  >
                    {pctItem.label}
                  </span>
                );
              })}
            </div>

            {/* Mouse-only brush-select zoom strip over horizontal ruler */}
            <div
              className={styles.rulerOverlay}
              style={{ top: rulerY, height: RULER_HEIGHT }}
              onPointerDown={(event) => {
                if (event.pointerType !== "mouse" || event.button !== 0 || !stageRef.current) return;
                const rect = stageRef.current.getBoundingClientRect();
                const localX = Math.max(PAD_X, Math.min(rect.width - PAD_X, event.clientX - rect.left));
                const next: BrushState = { startX: localX, endX: localX, active: false };
                brushRef.current = next;
                setBrush(next);
              }}
            >
              {brush?.active ? (
                <div
                  className={styles.brushBox}
                  style={{
                    left: Math.min(brush.startX, brush.endX),
                    width: Math.max(2, Math.abs(brush.endX - brush.startX)),
                  }}
                >
                  <span className={styles.brushLabel}>
                    {pixelXToScore(Math.min(brush.startX, brush.endX), viewDomain.min, viewDomain.max, plotWidth, PAD_X).toFixed(1)}
                    {" – "}
                    {pixelXToScore(Math.max(brush.startX, brush.endX), viewDomain.min, viewDomain.max, plotWidth, PAD_X).toFixed(1)}
                  </span>
                </div>
              ) : null}
            </div>

            {/* Compact model node chips */}
            <div className={styles.nodeLayer}>
              {effectiveState.order.length === 0 && !poolHover ? (
                <div className={styles.emptyPrompt}>将左侧模型池条目拖入数轴或点击置入</div>
              ) : null}

              {layout.items.map((item) => {
                const model = modelBySlug[item.slug];
                const isSelected = selectedSlug === item.slug;
                const isHovered = hoveredSlug === item.slug;
                const isAnchored = effectiveState.anchorSlug === item.slug;
                const isDraggingThis = dragPreview?.active && dragPreview.slug === item.slug;
                const isAnchoredAffected =
                  dragPreview?.active &&
                  axisState.anchorSlug === dragPreview.slug &&
                  dragPreview.slug !== item.slug;
                const isHighlighted =
                  isDraggingThis ||
                  isAnchoredAffected ||
                  isHovered ||
                  isSelected;
                const isDimmed =
                  activeFocusSlug != null &&
                  activeFocusSlug !== item.slug &&
                  !isAnchoredAffected;

                return (
                  <button
                    key={item.slug}
                    type="button"
                    data-slug={item.slug}
                    aria-pressed={isSelected}
                    aria-label={`${model?.name ?? item.slug}，分值 ${formatDimension(item.score)}${isAnchored ? "，锚点" : ""}`}
                    className={[
                      styles.nodeChip,
                      isSelected ? styles.nodeSelected : "",
                      isAnchored ? styles.nodeAnchored : "",
                      isHighlighted ? styles.nodeHighlighted : "",
                      isDimmed ? styles.nodeDimmed : "",
                      isDraggingThis ? styles.nodeDragging : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{
                      left: item.left,
                      top: tagTopForLane(item.lane),
                      width: item.width,
                    }}
                    onMouseEnter={() => onHoverSlug(item.slug)}
                    onMouseLeave={() => onHoverSlug(hoveredSlug === item.slug ? null : hoveredSlug)}
                    onFocus={(event) => {
                      if (event.currentTarget.matches(":focus-visible")) {
                        setFocusedSlug(item.slug);
                      }
                    }}
                    onBlur={() => setFocusedSlug((curr) => (curr === item.slug ? null : curr))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelectSlug(selectedSlug === item.slug ? null : item.slug);
                      }
                    }}
                    onPointerDown={(event) => {
                      if (saving || event.button !== 0) return;
                      event.stopPropagation();
                      const initial: DragPreview = {
                        slug: item.slug,
                        startX: event.clientX,
                        startY: event.clientY,
                        active: false,
                        shiftKey: event.shiftKey,
                        snappedScore: item.score,
                        tiedSlugs: [],
                        state: axisState,
                        floorWarning: null,
                      };
                      dragRef.current = initial;
                      setDragPreview(initial);
                    }}
                  >
                    <span className={styles.nodeName}>
                      {truncatedBySlug[item.slug] ? (
                        (() => {
                          const parts = splitAxisChipName(model?.name ?? item.slug);
                          return parts.tail ? (
                            <>
                              <span className={styles.nodeNameHead}>{parts.head}</span>
                              <span className={styles.nodeNameTail}>{parts.tail}</span>
                            </>
                          ) : (
                            <span className={styles.nodeNameFull}>{model?.name ?? item.slug}</span>
                          );
                        })()
                      ) : (
                        <span className={styles.nodeNameFull}>{model?.name ?? item.slug}</span>
                      )}
                    </span>
                    {isAnchored ? (
                      <span className={styles.nodeTag} title="锚点">
                        锚
                      </span>
                    ) : model?.hidden ? (
                      <span className={styles.nodeTag}>隐</span>
                    ) : null}
                    <span className={styles.nodeScore}>{formatDimension(item.score)}</span>
                  </button>
                );
              })}

              {calloutItem && calloutBox ? (
                <div
                  className={`${styles.nodeCallout} ${selectedSlug === calloutItem.slug ? styles.nodeCalloutSelected : ""}`}
                  style={{
                    ...(calloutBox.anchorSide === "left"
                      ? { left: calloutBox.anchorX }
                      : { right: Math.max(8, plotWidth - calloutBox.anchorX) }),
                    top: calloutBox.anchorY,
                    transform: calloutBox.verticalSide === "above" ? "translateY(-100%)" : undefined,
                    maxWidth: calloutBox.maxWidth,
                  }}
                >
                  <span className={styles.nodeCalloutName}>{calloutModel?.name ?? calloutItem.slug}</span>
                  <span className={styles.nodeCalloutScore}>
                    {formatDimension(calloutItem.score)} · {formatConvertedPercent(calloutItem.score, liveEffectiveBaselineMax)}
                  </span>
                </div>
              ) : null}

              {/* Real-time drag HUD */}
              {dragPreview?.active && dragHudDeltas ? (
                <div
                  className={`${styles.dragHud} ${dragPreview.floorWarning ? styles.dragHudWarn : ""}`}
                  style={{
                    left: clampHudCenterX(
                      scoreToPixelX(dragPreview.snappedScore, viewDomain.min, viewDomain.max, plotWidth, PAD_X),
                    ),
                  }}
                >
                  <span>
                    {formatDimension(dragPreview.snappedScore)} ·{" "}
                    {formatConvertedPercent(dragPreview.snappedScore, liveEffectiveBaselineMax)}
                  </span>
                  {dragHudDeltas.leftDelta != null ? <span>← +{dragHudDeltas.leftDelta.toFixed(1)}</span> : null}
                  {dragHudDeltas.rightDelta != null ? <span>+{dragHudDeltas.rightDelta.toFixed(1)} →</span> : null}
                  {dragPreview.tiedSlugs.length > 0 ? <span>并列</span> : null}
                  {dragPreview.floorWarning ? <span>{dragPreview.floorWarning}</span> : null}
                </div>
              ) : null}

              {/* Real-time pool drop HUD */}
              {poolHover ? (
                <div
                  className={styles.dragHud}
                  style={{ left: clampHudCenterX(poolHover.x) }}
                >
                  <span>
                    落位 {formatDimension(poolHover.score)} ·{" "}
                    {formatConvertedPercent(poolHover.score, liveEffectiveBaselineMax)}
                  </span>
                  {poolHover.deltas.leftDelta != null ? (
                    <span>← +{poolHover.deltas.leftDelta.toFixed(1)}</span>
                  ) : null}
                  {poolHover.deltas.rightDelta != null ? (
                    <span>+{poolHover.deltas.rightDelta.toFixed(1)} →</span>
                  ) : null}
                  {poolHover.tiedCount > 0 ? <span>并列</span> : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* Offscreen indicators when zoomed in */}
        {layout.offscreenLeft.length > 0 || layout.offscreenRight.length > 0 ? (
          <div className={styles.edgePillRow}>
            <div>
              {layout.offscreenLeft.length > 0 ? (
                <button
                  type="button"
                  className={styles.edgePill}
                  onClick={() => setCustomDomain(null)}
                >
                  ← 左侧视野外 {layout.offscreenLeft.length} 项（最低 {layout.offscreenLeft[0].score.toFixed(1)}）
                </button>
              ) : null}
            </div>
            <div>
              {layout.offscreenRight.length > 0 ? (
                <button
                  type="button"
                  className={styles.edgePill}
                  onClick={() => setCustomDomain(null)}
                >
                  右侧视野外 {layout.offscreenRight.length} 项（最高{" "}
                  {layout.offscreenRight[layout.offscreenRight.length - 1].score.toFixed(1)}）→
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
