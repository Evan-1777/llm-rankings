import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { RankingDimension, RankingModel } from "../api/types";
import {
  computeChipCalloutBox,
  layoutHorizontalAxis,
  measureAxisChipWidth,
  pickAxisTicks,
  pixelXToScore,
  scoreToPixelX,
  splitAxisChipName,
} from "../domain/axisLayout";
import { buildRankingsAxes, type RankingsAxisSpec } from "../domain/rankingsAxis";
import { formatScore } from "../domain/ranking";
import { rankLabel } from "../lib/format";
import { formatDisplayScore, type BoardDisplays, type ScoreDisplayMode } from "../lib/scoreEmphasis";
import axisStyles from "./AxisPlot.module.css";
import type { DetailTarget } from "./DetailDrawer";
import { Icon } from "./Icons";
import styles from "./RankingsAxisView.module.css";
import { clampAxisDomain, formatAxisTick as formatTick, useAxisViewport } from "./useAxisViewport";

interface RankingsAxisViewProps {
  dimensions: RankingDimension[];
  models: RankingModel[];
  totalWeight: number;
  editionSlug?: string;
  displayMode: ScoreDisplayMode;
  displays: BoardDisplays;
  emphasis: boolean;
  authenticated: boolean;
  compareSlugs: string[];
  focusedAxisKey: string | null;
  lockedSlug: string | null;
  exporting?: boolean;
  onLockedSlugChange: (slug: string | null) => void;
  onFocusAxisChange: (axisKey: string | null) => void;
  onToggleCompare: (slug: string) => void;
  onOpenDetail: (target: DetailTarget) => void;
  onOpenScore?: (model: RankingModel) => void;
  onExportModel?: (slug: string) => void;
}

const MIN_GAP_X = 8;
const PAD_X = 72;
const TAG_HEIGHT = 27;
const RULER_HEIGHT = 40;
const LEADER_EPSILON = 1e-9;

interface AxisDistribution {
  min: number;
  max: number;
  span: number;
  hasSpread: boolean;
}

function computeAxisDistribution(values: number[]): AxisDistribution | null {
  if (values.length === 0) return null;
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i++) {
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = max - min;
  return {
    min,
    max,
    span,
    hasSpread: span > LEADER_EPSILON,
  };
}

function computeMicroTicks(
  min: number,
  max: number,
  step: number,
  major: number[],
  minor: number[],
): number[] {
  if (!Number.isFinite(step) || step <= 0) return [];
  const subStep = step >= 10 ? step / 10 : step >= 2 ? step / 4 : step / 5;
  if (!Number.isFinite(subStep) || subStep <= 0) return [];
  const countEstimate = (max - min) / subStep;
  if (countEstimate > 120) return [];
  const existing = [...major, ...minor];
  const isDuplicate = (value: number) => existing.some((tick) => Math.abs(tick - value) < subStep * 0.2);
  const start = Math.ceil(min / subStep) * subStep;
  const result: number[] = [];
  for (let v = start; v <= max + subStep * 1e-4; v += subStep) {
    if (v >= min - 1e-6 && v <= max + 1e-6 && !isDuplicate(v)) {
      result.push(Number(v.toFixed(4)));
    }
  }
  return result;
}

function formatRangeNum(value: number, isPercentage: boolean): string {
  const text = value.toFixed(1);
  return isPercentage ? `${text}%` : text;
}

function formatSpanNum(value: number, isPercentage: boolean, precision = 10): string {
  const digits = precision >= 100 && !isPercentage ? 2 : 1;
  const text = value.toFixed(digits);
  return isPercentage ? `${text}%` : text;
}

function formatChapterIndex(index: number): string {
  return String(index).padStart(2, "0");
}

function axisValueLabel(value: number, isPercentage: boolean, precision: number): string {
  const digits = precision >= 100 && !isPercentage ? 2 : 1;
  const text = value.toFixed(digits);
  return isPercentage ? `${text}%` : text;
}

interface AxisCardProps {
  axis: RankingsAxisSpec;
  sectionIndex: number | null;
  displayMode: ScoreDisplayMode;
  isFocused: boolean;
  hoveredSlug: string | null;
  lockedSlug: string | null;
  onHoverSlug: (slug: string | null) => void;
  onToggleLock: (slug: string) => void;
  onToggleFocus: (axisKey: string | null) => void;
  onSelectSubDimension: (groupName: string, subId: number | null) => void;
  onOpenDetail: (axis: RankingsAxisSpec) => void;
}

function RankingsAxisCard({
  axis,
  sectionIndex,
  displayMode,
  isFocused,
  hoveredSlug,
  lockedSlug,
  onHoverSlug,
  onToggleLock,
  onToggleFocus,
  onSelectSubDimension,
  onOpenDetail,
}: AxisCardProps) {
  const [focusedSlug, setFocusedSlug] = useState<string | null>(null);
  const isPrimary = axis.kind === "composite" || isFocused;
  const topMargin = isPrimary ? 34 : 30;
  const laneHeight = isPrimary ? 38 : 36;
  const stemBaseGap = isPrimary ? 22 : 18;

  const coordsList = useMemo(
    () =>
      axis.order
        .map((slug) => axis.coordsBySlug[slug])
        .filter((value) => value != null && Number.isFinite(value)),
    [axis.coordsBySlug, axis.order],
  );

  const distribution = useMemo(() => computeAxisDistribution(coordsList), [coordsList]);

  const leaderSlugs = useMemo(() => {
    const set = new Set<string>();
    if (!distribution || !distribution.hasSpread) return set;
    for (const slug of axis.order) {
      const coord = axis.coordsBySlug[slug];
      if (coord != null && Math.abs(coord - distribution.max) <= LEADER_EPSILON) {
        set.add(slug);
      }
    }
    return set;
  }, [axis.coordsBySlug, axis.order, distribution]);

  const {
    stageRef,
    scrollRef,
    plotWidth,
    scrollViewport,
    customDomain,
    setCustomDomain,
    denseCluster,
    viewDomain,
    fullSpan,
    viewSpan,
    zoomRatio,
    brush,
    startBrush,
    zoomBy,
    handleScroll,
  } = useAxisViewport({
    initialWidth: 960,
    scoresList: coordsList,
    effectiveBaselineMax: null,
    maxCap: axis.maxCap,
    padX: PAD_X,
    minBrushSpan: 0.35,
    clampPrecision: 100,
  });

  // Reset per-card zoom when switching percentage scales or group sub-dimension metrics.
  useEffect(() => {
    setCustomDomain(null);
  }, [axis.isPercentage, displayMode.maxShare, axis.activeSubDimensionId, setCustomDomain]);

  const { widthsBySlug, truncatedBySlug } = useMemo(() => {
    const widths: Record<string, number> = {};
    const truncated: Record<string, boolean> = {};
    for (const slug of axis.order) {
      const point = axis.pointsBySlug[slug];
      if (!point) continue;
      const measured = measureAxisChipWidth({
        name: point.name,
        scoreText: point.displayLabel,
        scorePad: 12,
      });
      widths[slug] = measured.width;
      truncated[slug] = measured.truncated;
    }
    return { widthsBySlug: widths, truncatedBySlug: truncated };
  }, [axis.order, axis.pointsBySlug]);

  const layout = useMemo(
    () =>
      layoutHorizontalAxis({
        order: axis.order,
        scores: axis.coordsBySlug,
        viewMin: viewDomain.min,
        viewMax: viewDomain.max,
        plotWidth,
        widthsBySlug,
        minGapX: MIN_GAP_X,
        padX: PAD_X,
        edgePad: 8,
        precision: axis.precision,
      }),
    [axis.coordsBySlug, axis.order, axis.precision, plotWidth, viewDomain.max, viewDomain.min, widthsBySlug],
  );

  const ticks = useMemo(() => pickAxisTicks(viewDomain.min, viewDomain.max, 9), [viewDomain.max, viewDomain.min]);
  const microTicks = useMemo(
    () => computeMicroTicks(viewDomain.min, viewDomain.max, ticks.step, ticks.major, ticks.minor),
    [ticks.major, ticks.minor, ticks.step, viewDomain.max, viewDomain.min],
  );

  const laneRows = Math.max(isPrimary ? 3 : 2, layout.laneCount);
  const axisY = topMargin + laneRows * laneHeight + stemBaseGap;
  const totalHeight = axisY + RULER_HEIGHT;
  const tagTopForLane = (lane: number) => axisY - stemBaseGap - (lane + 1) * laneHeight + 7;

  const activeCalloutSlug =
    hoveredSlug ?? focusedSlug ?? (lockedSlug != null && truncatedBySlug[lockedSlug] ? lockedSlug : null);
  const calloutLayoutItem = activeCalloutSlug
    ? layout.items.find((item) => item.slug === activeCalloutSlug) ?? null
    : null;
  const calloutPoint = calloutLayoutItem ? axis.pointsBySlug[calloutLayoutItem.slug] ?? null : null;
  const calloutBox = calloutLayoutItem
    ? computeChipCalloutBox({
        itemLeft: calloutLayoutItem.left,
        itemWidth: calloutLayoutItem.width,
        chipTop: tagTopForLane(calloutLayoutItem.lane),
        tagHeight: TAG_HEIGHT,
        totalHeight,
        plotWidth,
        scrollLeft: scrollViewport.left,
        viewportWidth: scrollViewport.width,
        minTopForAbove: 64,
      })
    : null;

  const activeCursorSlug = hoveredSlug ?? focusedSlug ?? lockedSlug;
  const cursorItem = activeCursorSlug ? layout.items.find((item) => item.slug === activeCursorSlug) ?? null : null;
  const cursorPoint = cursorItem ? axis.pointsBySlug[cursorItem.slug] ?? null : null;
  const cursorX =
    cursorPoint != null
      ? scoreToPixelX(cursorPoint.coord, viewDomain.min, viewDomain.max, plotWidth, PAD_X)
      : null;

  const focusMatchesCluster =
    denseCluster != null &&
    customDomain != null &&
    Math.abs(customDomain.min - denseCluster.min) < 0.05 &&
    Math.abs(customDomain.max - denseCluster.max) < 0.05;

  const hasAnyFocus = lockedSlug != null || hoveredSlug != null;

  const spanBounds = useMemo(() => {
    if (!distribution || !distribution.hasSpread) return null;
    if (distribution.max < viewDomain.min || distribution.min > viewDomain.max) return null;
    const clampX = (value: number) =>
      Math.max(PAD_X, Math.min(plotWidth - PAD_X, scoreToPixelX(value, viewDomain.min, viewDomain.max, plotWidth, PAD_X)));
    return { x1: clampX(distribution.min), x2: clampX(distribution.max) };
  }, [distribution, plotWidth, viewDomain.max, viewDomain.min]);

  const { normalStacks, activeStacks } = useMemo(() => {
    const normal: typeof layout.stacks = [];
    const active: typeof layout.stacks = [];
    for (const stack of layout.stacks) {
      const isFocusedStack =
        (lockedSlug != null && stack.slugs.includes(lockedSlug)) ||
        (hoveredSlug != null && stack.slugs.includes(hoveredSlug));
      if (isFocusedStack) {
        active.push(stack);
      } else {
        normal.push(stack);
      }
    }
    return { normalStacks: normal, activeStacks: active };
  }, [hoveredSlug, layout.stacks, lockedSlug]);

  const canScrollLeft = scrollViewport.left > 2;
  const canScrollRight = scrollViewport.width > 0 && scrollViewport.left + scrollViewport.width < plotWidth - 2;

  const renderStack = (stack: (typeof layout.stacks)[number], isFocusedStack: boolean) => {
    const topY = tagTopForLane(stack.topLane) + TAG_HEIGHT / 2;
    const isLeaderStack = stack.slugs.some((slug) => leaderSlugs.has(slug));
    const isMultiStack = stack.slugs.length >= 2;
    const dimmed = hasAnyFocus && !isFocusedStack;
    const strokeColor = isFocusedStack
      ? "var(--signal)"
      : isLeaderStack
        ? "var(--vermilion)"
        : "var(--ink-3)";
    const strokeOpacity = isFocusedStack ? 1 : isLeaderStack ? 0.8 : isMultiStack ? 0.65 : 0.45;
    const strokeWidth = isFocusedStack ? 1.6 : isLeaderStack ? 1.3 : 1;
    const diamondRadius = isFocusedStack ? 5.6 : isLeaderStack ? 5 : 4.2;
    const diamondFill = isFocusedStack
      ? "var(--signal)"
      : isLeaderStack
        ? "var(--vermilion)"
        : "var(--ink)";

    return (
      <g key={stack.key} opacity={dimmed ? 0.18 : 1}>
        <line
          x1={stack.x}
          y1={topY}
          x2={stack.x}
          y2={axisY}
          stroke={strokeColor}
          strokeOpacity={strokeOpacity}
          strokeWidth={strokeWidth}
        />
        <path
          d={`M ${stack.x} ${axisY - diamondRadius} l ${diamondRadius} ${diamondRadius} -${diamondRadius} ${diamondRadius} -${diamondRadius} -${diamondRadius} Z`}
          fill={diamondFill}
          stroke={isPrimary ? "var(--surface)" : "var(--paper)"}
          strokeWidth="1.8"
        />
      </g>
    );
  };

  return (
    <article
      className={[
        styles.axisCard,
        isPrimary ? styles.axisCardPrimary : styles.axisCardSecondary,
        isFocused ? styles.axisCardFocused : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={`${axis.title} 水平数轴`}
    >
      <header className={styles.cardHead}>
        <div className={styles.cardTitleGroup}>
          <div className={styles.cardIdentity}>
            {isPrimary ? (
              <span className={styles.primaryDiamond} aria-hidden="true" />
            ) : sectionIndex != null ? (
              <span className={styles.sectionIndex} aria-hidden="true">
                {formatChapterIndex(sectionIndex)}
              </span>
            ) : null}
            {axis.groupColor ? (
              <span
                className={styles.groupSwatch}
                style={{ background: axis.groupColor }}
                aria-hidden="true"
              />
            ) : null}
            <h3 className={`${styles.cardTitle} ${isPrimary ? styles.cardTitlePrimary : ""}`}>{axis.title}</h3>
            {axis.weightZero ? <span className={styles.zeroBadge}>不计分</span> : null}
          </div>

          {distribution && distribution.hasSpread ? (
            <div className={styles.cardSummary}>
              {isPrimary ? (
                <>
                  <span>最高 {axisValueLabel(distribution.max, axis.isPercentage, axis.precision)}</span>
                  <span>最低 {axisValueLabel(distribution.min, axis.isPercentage, axis.precision)}</span>
                  <span>跨度 {formatSpanNum(distribution.span, axis.isPercentage, axis.precision)}</span>
                </>
              ) : (
                <span>跨度 {formatSpanNum(distribution.span, axis.isPercentage, axis.precision)}</span>
              )}
            </div>
          ) : null}
        </div>

        {axis.kind === "group" && axis.groupName && axis.subDimensions.length > 0 ? (
          <div className={styles.subSwitcher} role="group" aria-label={`${axis.title} 子维度切换`}>
            <button
              type="button"
              className={`${styles.subBtn} ${axis.activeSubDimensionId == null ? styles.subBtnActive : ""}`}
              aria-pressed={axis.activeSubDimensionId == null}
              onClick={() => {
                setCustomDomain(null);
                onSelectSubDimension(axis.groupName!, null);
              }}
            >
              组综合
            </button>
            {axis.subDimensions.map((sub) => (
              <button
                key={sub.id}
                type="button"
                className={`${styles.subBtn} ${axis.activeSubDimensionId === sub.id ? styles.subBtnActive : ""}`}
                aria-pressed={axis.activeSubDimensionId === sub.id}
                onClick={() => {
                  setCustomDomain(null);
                  onSelectSubDimension(axis.groupName!, sub.id);
                }}
              >
                {sub.name}
              </button>
            ))}
          </div>
        ) : null}

        <div className={styles.cardControls}>
          <span className={styles.rangeBadge}>
            {formatRangeNum(viewDomain.min, axis.isPercentage)} – {formatRangeNum(viewDomain.max, axis.isPercentage)}
            {zoomRatio > 1.05 ? <span className={styles.zoomText}> · {zoomRatio.toFixed(1)}×</span> : null}
          </span>
          <span className={styles.controlDivider} aria-hidden="true" />
          <div className={styles.iconGroup}>
            <button
              type="button"
              className={styles.toolBtn}
              aria-label={`缩小 ${axis.title} 视野`}
              title="缩小视野"
              disabled={customDomain == null && viewSpan >= fullSpan}
              onClick={() => zoomBy(1.5)}
            >
              <Icon name="zoomOut" size={14} />
            </button>
            <button
              type="button"
              className={styles.toolBtn}
              aria-label={`放大 ${axis.title} 视野`}
              title="放大视野"
              disabled={viewSpan <= 0.55}
              onClick={() => zoomBy(0.6)}
            >
              <Icon name="zoomIn" size={14} />
            </button>
            {denseCluster ? (
              <button
                type="button"
                className={`${styles.toolBtn} ${focusMatchesCluster ? styles.toolBtnActive : ""}`}
                aria-label={`聚焦 ${axis.title} 密集区`}
                aria-pressed={focusMatchesCluster}
                title="聚焦密集区"
                onClick={() => setCustomDomain(clampAxisDomain(denseCluster.min, denseCluster.max, axis.maxCap, 100))}
              >
                <Icon name="focusCluster" size={14} />
              </button>
            ) : null}
            <button
              type="button"
              className={styles.toolBtn}
              aria-label={`重置 ${axis.title} 全览`}
              title="重置全览"
              disabled={customDomain == null}
              onClick={() => setCustomDomain(null)}
            >
              <Icon name="resetView" size={14} />
            </button>
            <button
              type="button"
              className={styles.toolBtn}
              aria-label={isFocused ? "返回全轴纵览" : `聚焦查看 ${axis.title}`}
              title={isFocused ? "返回纵览" : "单轴聚焦"}
              onClick={() => onToggleFocus(isFocused ? null : axis.key)}
            >
              <Icon name={isFocused ? "collapse" : "expand"} size={14} />
            </button>
            {axis.kind !== "composite" ? (
              <button
                type="button"
                className={styles.toolBtn}
                aria-label={`查看 ${axis.detailTitle} 明细`}
                title="维度明细"
                onClick={() => onOpenDetail(axis)}
              >
                <Icon name="chevron" size={14} />
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <div className={styles.canvasShell}>
        {canScrollLeft ? (
          <span
            className={`${styles.scrollEdge} ${styles.scrollEdgeLeft}`}
            style={{ top: Math.max(12, axisY - 14) }}
            aria-hidden="true"
          >
            <Icon name="arrowLeft" size={12} />
          </span>
        ) : null}
        {canScrollRight ? (
          <span
            className={`${styles.scrollEdge} ${styles.scrollEdgeRight}`}
            style={{ top: Math.max(12, axisY - 14) }}
            aria-hidden="true"
          >
            <Icon name="arrowRight" size={12} />
          </span>
        ) : null}
        <div
          ref={scrollRef}
          className={`${axisStyles.canvasScroll} ${styles.axisScroll}`}
          onScroll={handleScroll}
        >
          <div ref={stageRef} className={axisStyles.plotStage} style={{ height: totalHeight }}>
            <svg
              className={axisStyles.svgLayer}
              width={plotWidth}
              height={totalHeight}
              viewBox={`0 0 ${plotWidth} ${totalHeight}`}
              aria-hidden="true"
            >
              {/* Restrained major vertical guide rules */}
              {ticks.major.map((value) => {
                const tx = scoreToPixelX(value, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
                return (
                  <line
                    key={`grid-${value}`}
                    x1={tx}
                    y1={isPrimary ? 10 : 12}
                    x2={tx}
                    y2={axisY}
                    stroke="var(--rule)"
                    strokeOpacity={isPrimary ? 0.52 : 0.36}
                    strokeWidth="1"
                  />
                );
              })}

              {/* Ruler base track & sample distribution overlay */}
              <line
                x1={PAD_X}
                y1={axisY}
                x2={plotWidth - PAD_X}
                y2={axisY}
                stroke="var(--rule)"
                strokeWidth="1.2"
              />
              {spanBounds && spanBounds.x2 > spanBounds.x1 ? (
                <line
                  x1={spanBounds.x1}
                  y1={axisY}
                  x2={spanBounds.x2}
                  y2={axisY}
                  stroke="var(--ink)"
                  strokeWidth={isPrimary ? 2 : 1.6}
                />
              ) : null}

              {/* Caliper ticks: micro, minor, and major */}
              {microTicks.map((value) => {
                const tx = scoreToPixelX(value, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
                return (
                  <line
                    key={`mic-${value}`}
                    x1={tx}
                    y1={axisY}
                    x2={tx}
                    y2={axisY + 3.5}
                    stroke="var(--rule)"
                    strokeWidth="1"
                  />
                );
              })}
              {ticks.minor.map((value) => {
                const tx = scoreToPixelX(value, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
                return (
                  <line
                    key={`min-${value}`}
                    x1={tx}
                    y1={axisY}
                    x2={tx}
                    y2={axisY + 6}
                    stroke="var(--ink-3)"
                    strokeOpacity="0.72"
                    strokeWidth="1"
                  />
                );
              })}
              {ticks.major.map((value) => {
                const tx = scoreToPixelX(value, viewDomain.min, viewDomain.max, plotWidth, PAD_X);
                return (
                  <g key={`maj-${value}`}>
                    <line x1={tx} y1={axisY} x2={tx} y2={axisY + 10} stroke="var(--ink)" strokeWidth="1.2" />
                    <text
                      x={tx}
                      y={axisY + 25}
                      textAnchor="middle"
                      fill="var(--ink-2)"
                      fontSize="11"
                      fontFamily="var(--font-mono)"
                    >
                      {formatTick(value, ticks.step, axis.isPercentage)}
                    </text>
                  </g>
                );
              })}

              {/* Pure vertical stems: normal first, focused on top */}
              {normalStacks.map((stack) => renderStack(stack, false))}
              {activeStacks.map((stack) => renderStack(stack, true))}
            </svg>

            {/* Mouse brush-select zoom overlay on ruler */}
            <div className={styles.rulerOverlay} onPointerDown={startBrush}>
              {brush?.active ? (
                <div
                  className={axisStyles.brushBox}
                  style={{
                    left: Math.min(brush.startX, brush.endX),
                    width: Math.max(2, Math.abs(brush.endX - brush.startX)),
                  }}
                >
                  <span className={axisStyles.brushLabel}>
                    {formatRangeNum(
                      pixelXToScore(Math.min(brush.startX, brush.endX), viewDomain.min, viewDomain.max, plotWidth, PAD_X),
                      axis.isPercentage,
                    )}
                    {" – "}
                    {formatRangeNum(
                      pixelXToScore(Math.max(brush.startX, brush.endX), viewDomain.min, viewDomain.max, plotWidth, PAD_X),
                      axis.isPercentage,
                    )}
                  </span>
                </div>
              ) : null}
            </div>

            {/* Active vernier cursor readout on ruler */}
            {cursorPoint && cursorX != null ? (
              <div
                className={styles.cursorReadout}
                style={{
                  left: Math.max(PAD_X - 24, Math.min(plotWidth - PAD_X + 24, cursorX)),
                  top: axisY + 9,
                }}
                aria-hidden="true"
              >
                {cursorPoint.displayLabel}
              </div>
            ) : null}

            {/* Model node chips */}
            <div className={axisStyles.nodeLayer}>
              {layout.items.length === 0 ? (
                <div className={styles.emptyAxis}>该坐标范围内暂无已评分模型</div>
              ) : null}

              {layout.items.map((item) => {
                const point = axis.pointsBySlug[item.slug];
                if (!point) return null;
                const isLocked = lockedSlug === item.slug;
                const isHovered = hoveredSlug === item.slug;
                const isLeader = leaderSlugs.has(item.slug);
                const isHighlighted = isLocked || isHovered;
                const isDimmed = hasAnyFocus && !isHighlighted;

                return (
                  <button
                    key={item.slug}
                    type="button"
                    data-axis-slug={item.slug}
                    aria-pressed={isLocked}
                    aria-label={`${point.name}，${axis.title} ${point.displayLabel}`}
                    className={[
                      styles.nodeChip,
                      isPrimary ? styles.nodeChipPrimary : "",
                      isLeader ? styles.nodeLeader : "",
                      isLocked ? styles.nodeLocked : "",
                      isHovered && !isLocked ? styles.nodeHovered : "",
                      isDimmed ? axisStyles.nodeDimmed : "",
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
                    onClick={() => onToggleLock(item.slug)}
                  >
                    <span className={axisStyles.nodeName}>
                      {truncatedBySlug[item.slug] ? (
                        (() => {
                          const parts = splitAxisChipName(point.name);
                          return parts.tail ? (
                            <>
                              <span className={axisStyles.nodeNameHead}>{parts.head}</span>
                              <span className={axisStyles.nodeNameTail}>{parts.tail}</span>
                            </>
                          ) : (
                            <span className={axisStyles.nodeNameFull}>{point.name}</span>
                          );
                        })()
                      ) : (
                        <span className={axisStyles.nodeNameFull}>{point.name}</span>
                      )}
                    </span>
                    <span
                      className={[
                        styles.nodeScore,
                        isLeader && !isLocked ? styles.nodeScoreLeader : styles.nodeScoreNeutral,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      {point.displayLabel}
                    </span>
                  </button>
                );
              })}

              {calloutLayoutItem && calloutPoint && calloutBox ? (
                <div
                  className={`${axisStyles.nodeCallout} ${lockedSlug === calloutLayoutItem.slug ? styles.nodeCalloutLocked : ""}`}
                  style={{
                    ...(calloutBox.anchorSide === "left"
                      ? { left: calloutBox.anchorX }
                      : { right: Math.max(8, plotWidth - calloutBox.anchorX) }),
                    top: calloutBox.anchorY,
                    transform: calloutBox.verticalSide === "above" ? "translateY(-100%)" : undefined,
                    maxWidth: calloutBox.maxWidth,
                  }}
                >
                  <span className={axisStyles.nodeCalloutName}>{calloutPoint.name}</span>
                  <span className={axisStyles.nodeCalloutScore}>{calloutPoint.displayLabel}</span>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {layout.offscreenLeft.length > 0 || layout.offscreenRight.length > 0 ? (
        <div className={`${axisStyles.edgePillRow} ${styles.edgeRow}`}>
          <div>
            {layout.offscreenLeft.length > 0 ? (
              <button type="button" className={styles.edgePill} onClick={() => setCustomDomain(null)}>
                ← 左侧视野外 {layout.offscreenLeft.length} 项（最低{" "}
                {formatRangeNum(layout.offscreenLeft[0].score, axis.isPercentage)}）
              </button>
            ) : null}
          </div>
          <div>
            {layout.offscreenRight.length > 0 ? (
              <button type="button" className={styles.edgePill} onClick={() => setCustomDomain(null)}>
                右侧视野外 {layout.offscreenRight.length} 项（最高{" "}
                {formatRangeNum(layout.offscreenRight[layout.offscreenRight.length - 1].score, axis.isPercentage)}）→
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {axis.skippedModels.length > 0 || axis.unratedModels.length > 0 ? (
        <footer className={styles.offAxisStrip}>
          {axis.skippedModels.length > 0 ? (
            <div className={styles.offAxisGroup}>
              <span className={styles.offAxisLabel}>Skip {axis.skippedModels.length}</span>
              <div className={styles.offAxisPills}>
                {axis.skippedModels.map((model) => {
                  const isLocked = lockedSlug === model.slug;
                  const isHovered = hoveredSlug === model.slug;
                  const isDimmed = hasAnyFocus && !isLocked && !isHovered;
                  return (
                    <button
                      key={model.slug}
                      type="button"
                      data-offaxis-slug={model.slug}
                      className={`${styles.offPill} ${isLocked ? styles.offPillLocked : ""} ${
                        isHovered && !isLocked ? styles.offPillHovered : ""
                      } ${isDimmed ? axisStyles.nodeDimmed : ""}`}
                      onMouseEnter={() => onHoverSlug(model.slug)}
                      onMouseLeave={() => onHoverSlug(hoveredSlug === model.slug ? null : hoveredSlug)}
                      onClick={() => onToggleLock(model.slug)}
                    >
                      {model.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {axis.unratedModels.length > 0 ? (
            <div className={styles.offAxisGroup}>
              <span className={styles.offAxisLabel}>未评分 {axis.unratedModels.length}</span>
              <div className={styles.offAxisPills}>
                {axis.unratedModels.map((model) => {
                  const isLocked = lockedSlug === model.slug;
                  const isHovered = hoveredSlug === model.slug;
                  const isDimmed = hasAnyFocus && !isLocked && !isHovered;
                  return (
                    <button
                      key={model.slug}
                      type="button"
                      data-offaxis-slug={model.slug}
                      className={`${styles.offPill} ${isLocked ? styles.offPillLocked : ""} ${
                        isHovered && !isLocked ? styles.offPillHovered : ""
                      } ${isDimmed ? axisStyles.nodeDimmed : ""}`}
                      onMouseEnter={() => onHoverSlug(model.slug)}
                      onMouseLeave={() => onHoverSlug(hoveredSlug === model.slug ? null : hoveredSlug)}
                      onClick={() => onToggleLock(model.slug)}
                    >
                      {model.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </footer>
      ) : null}
    </article>
  );
}

export function RankingsAxisView({
  dimensions,
  models,
  totalWeight,
  editionSlug,
  displayMode,
  displays,
  emphasis,
  authenticated,
  compareSlugs,
  focusedAxisKey,
  lockedSlug,
  exporting = false,
  onLockedSlugChange,
  onFocusAxisChange,
  onToggleCompare,
  onOpenDetail,
  onOpenScore,
  onExportModel,
}: RankingsAxisViewProps) {
  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const [activeGroupDims, setActiveGroupDims] = useState<Record<string, number | null>>({});

  useEffect(() => {
    if (!lockedSlug) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onLockedSlugChange(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lockedSlug, onLockedSlugChange]);

  const axes = useMemo(
    () => buildRankingsAxes(dimensions, models, displayMode, displays, activeGroupDims, emphasis, totalWeight),
    [activeGroupDims, dimensions, displayMode, displays, emphasis, models, totalWeight],
  );

  const focusedAxis = useMemo(
    () => (focusedAxisKey ? axes.find((axis) => axis.key === focusedAxisKey) ?? null : null),
    [axes, focusedAxisKey],
  );

  const lockedModel = useMemo(
    () => (lockedSlug ? models.find((model) => model.slug === lockedSlug) ?? null : null),
    [lockedSlug, models],
  );

  const toggleLock = (slug: string) => {
    onLockedSlugChange(lockedSlug === slug ? null : slug);
  };

  const handleOpenDetail = (axis: RankingsAxisSpec) => {
    onOpenDetail({
      kicker: axis.detailKicker,
      title: axis.detailTitle,
      color: axis.activeSubDimensionId == null ? axis.groupColor : null,
      meta: axis.detailMeta,
      dimensions: axis.detailDimensions,
    });
  };

  const editionQuery = editionSlug ? `?edition=${encodeURIComponent(editionSlug)}` : "";
  const visibleAxes = focusedAxis ? [focusedAxis] : axes;

  return (
    <section className={styles.wrap} aria-label="横向排行数轴视图">
      {focusedAxis ? (
        <div className={styles.focusNav}>
          <button type="button" className={styles.backBtn} onClick={() => onFocusAxisChange(null)}>
            <Icon name="arrowLeft" size={13} />
            <span>全轴纵览</span>
          </button>
          <div className={styles.axisStrip} role="tablist" aria-label="快速切换维度数轴">
            {axes.map((axis) => (
              <button
                key={axis.key}
                type="button"
                role="tab"
                aria-selected={axis.key === focusedAxis.key}
                className={`${styles.axisTab} ${axis.key === focusedAxis.key ? styles.axisTabActive : ""}`}
                onClick={() => onFocusAxisChange(axis.key)}
              >
                {axis.groupColor ? (
                  <span className={styles.groupSwatch} style={{ background: axis.groupColor }} aria-hidden="true" />
                ) : null}
                <span>{axis.title}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {lockedModel ? (
        <div className={styles.contextBar} role="region" aria-label="当前锁定模型">
          <div className={styles.contextIdentity}>
            <span className={`${styles.contextRank} ${lockedModel.rank === 1 ? styles.contextRankTop : ""}`}>
              {rankLabel(lockedModel.rank)}
            </span>
            <Link to={`/models/${lockedModel.slug}${editionQuery}`} className={styles.contextName}>
              {lockedModel.name}
            </Link>
            <span className={styles.contextVendor}>{lockedModel.vendor || "—"}</span>
            <span className={styles.contextScore}>
              {formatDisplayScore(
                lockedModel.score,
                displayMode,
                displays.compositeRange,
                displays.compositeMax,
                formatScore,
              )}
            </span>
          </div>
          <div className={styles.contextActions}>
            <Link to={`/models/${lockedModel.slug}${editionQuery}`} className={styles.contextActionLink}>
              <span>详情</span>
              <Icon name="arrowRight" size={12} />
            </Link>
            <button
              type="button"
              className={`${styles.contextActionBtn} ${
                compareSlugs.includes(lockedModel.slug) ? styles.contextActionActive : ""
              }`}
              onClick={() => onToggleCompare(lockedModel.slug)}
            >
              <Icon name="compare" size={13} />
              <span>{compareSlugs.includes(lockedModel.slug) ? "已选对比" : "加入对比"}</span>
            </button>
            {authenticated && onOpenScore ? (
              <button
                type="button"
                className={styles.contextActionBtn}
                onClick={() => onOpenScore(lockedModel)}
              >
                <Icon name="edit" size={13} />
                <span>评分</span>
              </button>
            ) : null}
            {onExportModel ? (
              <button
                type="button"
                className={styles.contextActionBtn}
                disabled={exporting}
                onClick={() => onExportModel(lockedModel.slug)}
              >
                <Icon name="download" size={13} />
                <span>{exporting ? "导出中…" : "导出视角图"}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={styles.contextUnlockBtn}
              aria-label="解除锁定"
              title="解除锁定 (Esc)"
              onClick={() => onLockedSlugChange(null)}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        </div>
      ) : null}

      <div className={styles.cards}>
        {visibleAxes.map((axis, idx) => (
          <RankingsAxisCard
            key={axis.key}
            axis={axis}
            sectionIndex={axis.kind === "composite" ? null : focusedAxis ? axes.findIndex((a) => a.key === axis.key) : idx}
            displayMode={displayMode}
            isFocused={focusedAxis?.key === axis.key}
            hoveredSlug={hoveredSlug}
            lockedSlug={lockedSlug}
            onHoverSlug={setHoveredSlug}
            onToggleLock={toggleLock}
            onToggleFocus={onFocusAxisChange}
            onSelectSubDimension={(groupName, subId) =>
              setActiveGroupDims((prev) => ({ ...prev, [groupName]: subId }))
            }
            onOpenDetail={handleOpenDetail}
          />
        ))}
      </div>
    </section>
  );
}
