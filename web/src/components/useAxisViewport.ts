import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type UIEvent } from "react";
import { computeAutoDomain, computeDenseClusterRange, pixelXToScore, type AxisDomain } from "../domain/axisLayout";

export interface BrushState {
  startX: number;
  endX: number;
  active: boolean;
}

export function clampAxisDomain(min: number, max: number, maxCap?: number, precision = 10): AxisDomain {
  const safeMin = Math.max(0, Math.round(min * precision) / precision);
  let safeMax = Math.max(safeMin + 0.5, Math.round(max * precision) / precision);
  if (maxCap != null && Number.isFinite(maxCap) && safeMax > maxCap) {
    safeMax = maxCap;
  }
  return { min: Math.min(safeMin, Math.max(0, safeMax - 0.5)), max: safeMax };
}

export function formatAxisTick(value: number, step: number, isPercentage = false): string {
  const rounded = Math.round(value * 10) / 10;
  const text = step < 1 || rounded % 1 !== 0 ? rounded.toFixed(1) : String(Math.round(rounded));
  return isPercentage ? `${text}%` : text;
}

interface UseAxisViewportOptions {
  initialWidth: number;
  scoresList: number[];
  effectiveBaselineMax: number | null;
  maxCap?: number;
  padX: number;
  minBrushSpan: number;
  clampPrecision: number;
}

/** Shared viewport measurement, auto-domain clamping, zoom controls, and mouse brush-zoom state for horizontal axes. */
export function useAxisViewport({
  initialWidth,
  scoresList,
  effectiveBaselineMax,
  maxCap,
  padX,
  minBrushSpan,
  clampPrecision,
}: UseAxisViewportOptions) {
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const brushRef = useRef<BrushState | null>(null);
  const [plotWidth, setPlotWidth] = useState(initialWidth);
  const [scrollViewport, setScrollViewport] = useState({ left: 0, width: initialWidth });
  const [customDomain, setCustomDomain] = useState<AxisDomain | null>(null);
  const [brush, setBrush] = useState<BrushState | null>(null);

  const autoDomain = useMemo(
    () => computeAutoDomain(scoresList, effectiveBaselineMax, maxCap),
    [effectiveBaselineMax, maxCap, scoresList],
  );
  const denseCluster = useMemo(() => computeDenseClusterRange(scoresList), [scoresList]);

  const viewDomain = customDomain ?? autoDomain;
  const fullSpan = Math.max(0.5, autoDomain.max - autoDomain.min);
  const viewSpan = Math.max(0.5, viewDomain.max - viewDomain.min);
  const zoomRatio = Math.max(0.1, fullSpan / viewSpan);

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

  useEffect(() => {
    if (!brush) return;
    const onMove = (event: PointerEvent) => {
      const curr = brushRef.current;
      if (!curr || !stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      const localX = Math.max(padX, Math.min(rect.width - padX, event.clientX - rect.left));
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
      const sMin = pixelXToScore(leftX, viewDomain.min, viewDomain.max, plotWidth, padX);
      const sMax = pixelXToScore(rightX, viewDomain.min, viewDomain.max, plotWidth, padX);
      if (sMax - sMin >= minBrushSpan) {
        setCustomDomain(clampAxisDomain(sMin, sMax, maxCap, clampPrecision));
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
  }, [brush != null, clampPrecision, maxCap, minBrushSpan, padX, plotWidth, viewDomain.max, viewDomain.min]);

  const startBrush = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const localX = Math.max(padX, Math.min(rect.width - padX, event.clientX - rect.left));
    const next: BrushState = { startX: localX, endX: localX, active: false };
    brushRef.current = next;
    setBrush(next);
  };

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    setScrollViewport({
      left: Math.round(el.scrollLeft),
      width: Math.round(el.clientWidth),
    });
  };

  const zoomBy = (factor: number) => {
    const center = (viewDomain.min + viewDomain.max) / 2;
    const maxAllowedSpan = maxCap != null ? maxCap : Math.max(fullSpan * 1.4, 10);
    const nextSpan = Math.max(0.5, Math.min(maxAllowedSpan, viewSpan * factor));
    const nextMin = Math.max(0, center - nextSpan / 2);
    const nextMax = nextMin + nextSpan;
    setCustomDomain(clampAxisDomain(nextMin, nextMax, maxCap, clampPrecision));
  };

  return {
    stageRef,
    scrollRef,
    plotWidth,
    scrollViewport,
    customDomain,
    setCustomDomain,
    autoDomain,
    denseCluster,
    viewDomain,
    fullSpan,
    viewSpan,
    zoomRatio,
    brush,
    startBrush,
    zoomBy,
    handleScroll,
  };
}
