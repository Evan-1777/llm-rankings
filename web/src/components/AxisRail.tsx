import { useMemo } from "react";
import styles from "./AxisRail.module.css";

export interface AxisRailProps {
  order: string[];
  scores: Record<string, number>;
  anchorSlug: string | null;
  nodeCenters: Record<string, number>;
  containerHeight: number;
  highlightedSlugs: Set<string>;
  hoveredSlug: string | null;
}

const RAIL_WIDTH = 164;
const SPINE_X = 68;
const PAD_Y = 20;

function pickTickStep(span: number): number {
  const rough = Math.max(span / 8, 0.5);
  const exp = Math.floor(Math.log10(rough));
  const pow = 10 ** exp;
  const frac = rough / pow;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return Math.max(0.5, nice * pow);
}

function formatTickLabel(value: number, step: number): string {
  const rounded = Math.round(value * 10) / 10;
  return step % 1 !== 0 ? rounded.toFixed(1) : String(Math.round(rounded));
}

export function AxisRail({
  order,
  scores,
  anchorSlug,
  nodeCenters,
  containerHeight,
  highlightedSlugs,
  hoveredSlug,
}: AxisRailProps) {
  const height = Math.max(220, Math.round(containerHeight));
  const usableHeight = Math.max(120, height - PAD_Y * 2);

  const scale = useMemo(() => {
    const values = order.map((slug) => scores[slug]).filter((v) => v != null && Number.isFinite(v));
    if (values.length === 0) {
      return { min: 0, max: 10, step: 2, ticks: [0, 2, 4, 6, 8, 10] };
    }
    const maxVal = Math.max(...values);
    const minVal = Math.min(...values);
    const rawSpan = maxVal - minVal;

    let paddedMin: number;
    let paddedMax: number;
    if (rawSpan < 1) {
      const center = (maxVal + minVal) / 2;
      paddedMin = Math.max(0, center - 2);
      paddedMax = paddedMin + 4;
    } else {
      const pad = rawSpan * 0.12;
      paddedMin = Math.max(0, minVal - pad);
      paddedMax = maxVal + pad;
    }

    const step = pickTickStep(paddedMax - paddedMin);
    const stepTenths = Math.round(step * 10);
    const minTenths = Math.max(0, Math.floor((paddedMin * 10) / stepTenths) * stepTenths);
    let maxTenths = Math.ceil((paddedMax * 10) / stepTenths) * stepTenths;
    if (maxTenths <= minTenths) maxTenths = minTenths + stepTenths;

    const ticks: number[] = [];
    for (let t = minTenths; t <= maxTenths; t += stepTenths) {
      ticks.push(t / 10);
    }

    return {
      min: minTenths / 10,
      max: maxTenths / 10,
      step,
      ticks,
    };
  }, [order, scores]);

  const yScale = (score: number): number => {
    const ratio = (scale.max - score) / (scale.max - scale.min);
    return PAD_Y + Math.max(0, Math.min(1, ratio)) * usableHeight;
  };

  // Layer passive leaders first, highlighted mid, hovered/anchor on top.
  const orderedLines = useMemo(() => {
    const passive: string[] = [];
    const highlighted: string[] = [];
    const primary: string[] = [];
    for (const slug of order) {
      if (slug === anchorSlug || slug === hoveredSlug) primary.push(slug);
      else if (highlightedSlugs.has(slug)) highlighted.push(slug);
      else passive.push(slug);
    }
    return [...passive, ...highlighted, ...primary];
  }, [order, anchorSlug, hoveredSlug, highlightedSlugs]);

  const anchorScore = anchorSlug != null ? scores[anchorSlug] : undefined;
  const anchorY = anchorScore != null ? yScale(anchorScore) : null;

  return (
    <div className={styles.railWrap} style={{ height }} aria-hidden="true">
      <svg
        className={styles.svg}
        width={RAIL_WIDTH}
        height={height}
        viewBox={`0 0 ${RAIL_WIDTH} ${height}`}
      >
        {/* Main precision vertical ruler line */}
        <line
          x1={SPINE_X}
          y1={PAD_Y - 6}
          x2={SPINE_X}
          y2={height - PAD_Y + 6}
          className={styles.axisLine}
        />

        {/* Adaptive 1/2/5×10^k major ticks and half-step minor ticks */}
        {scale.ticks.map((tick, index) => {
          const y = yScale(tick);
          const halfTick = index < scale.ticks.length - 1 ? tick + scale.step / 2 : null;
          const halfY = halfTick != null ? yScale(halfTick) : null;
          return (
            <g key={tick}>
              <line x1={SPINE_X - 8} y1={y} x2={SPINE_X} y2={y} className={styles.majorTick} />
              <text x={SPINE_X - 12} y={y + 3} textAnchor="end" className={styles.tickLabel}>
                {formatTickLabel(tick, scale.step)}
              </text>
              {halfY != null ? (
                <line x1={SPINE_X - 4} y1={halfY} x2={SPINE_X} y2={halfY} className={styles.minorTick} />
              ) : null}
            </g>
          );
        })}

        {/* Anchored horizontal baseline through the rail */}
        {anchorY != null ? (
          <line
            x1={SPINE_X - 12}
            y1={anchorY}
            x2={RAIL_WIDTH}
            y2={anchorY}
            className={styles.anchorBaseline}
          />
        ) : null}

        {/* Leader polylines linking true proportional positions to node row centers */}
        {orderedLines.map((slug) => {
          const score = scores[slug];
          const centerY = nodeCenters[slug];
          if (score == null || centerY == null || !Number.isFinite(centerY)) return null;
          const trueY = yScale(score);
          const isAnchor = slug === anchorSlug;
          const isHovered = slug === hoveredSlug;
          const isAffected = highlightedSlugs.has(slug);
          const toneClass =
            isAnchor || isHovered
              ? styles.leaderSignal
              : isAffected
                ? styles.leaderInk
                : styles.leaderMuted;
          const d = `M ${SPINE_X} ${trueY.toFixed(1)} L 88 ${trueY.toFixed(1)} L 136 ${centerY.toFixed(1)} L ${RAIL_WIDTH} ${centerY.toFixed(1)}`;
          return <path key={slug} d={d} className={toneClass} />;
        })}

        {/* True position markers on the spine */}
        {order.map((slug) => {
          const score = scores[slug];
          if (score == null) return null;
          const y = yScale(score);
          const isAnchor = slug === anchorSlug;
          const isHovered = slug === hoveredSlug;
          const isAffected = highlightedSlugs.has(slug);
          if (isAnchor) {
            return (
              <polygon
                key={slug}
                points={`${SPINE_X},${y - 4.5} ${SPINE_X + 4.5},${y} ${SPINE_X},${y + 4.5} ${SPINE_X - 4.5},${y}`}
                className={styles.markerAnchor}
              />
            );
          }
          return (
            <rect
              key={slug}
              x={SPINE_X - 2.5}
              y={y - 2.5}
              width={5}
              height={5}
              className={
                isHovered
                  ? styles.markerSignal
                  : isAffected
                    ? styles.markerInk
                    : styles.markerDefault
              }
            />
          );
        })}
      </svg>
    </div>
  );
}
