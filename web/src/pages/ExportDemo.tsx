import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../api/client";
import type { Rankings } from "../api/types";
import { Button } from "../components/Button";
import { EmptyState, PageLoading } from "../components/States";
import { useAsyncData } from "../hooks/useAsyncData";
import { renderAxisExportCanvas } from "../lib/exportAxisImage";
import { renderScorecardExportCanvas } from "../lib/exportScorecardImage";
import { renderExportCanvas } from "../lib/exportImage";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useDisplayPreferences } from "../preferences/DisplayPreferences";
import styles from "./ExportDemo.module.css";

export type ExportDemoKind = "board" | "axis" | "scorecard-project" | "scorecard-google";
type ZoomMode = "fit" | "1x" | "2x";
type DisplayModeKey = "actual" | "relative" | "share";

const FIXED_DATE = new Date("2026-12-19T00:00:00Z");

const KIND_TITLES: Record<ExportDemoKind, string> = {
  board: "原始全表图",
  axis: "单模型数轴图",
  "scorecard-project": "模型卡跑分 · 项目配色",
  "scorecard-google": "模型卡跑分 · Google 对照",
};

function defaultDisplayKey(percentage: boolean, maxShare: boolean): DisplayModeKey {
  if (!percentage) return "actual";
  return maxShare ? "share" : "relative";
}

function displayFlags(key: DisplayModeKey) {
  return {
    percentage: key !== "actual",
    maxShare: key === "share",
  };
}

function defaultAxisSlug(data: Rankings): string {
  const middle = data.models[Math.min(3, Math.max(0, Math.floor(data.models.length / 2)))];
  return middle?.slug ?? data.models[0]?.slug ?? "";
}

export function ExportDemo({ kind }: { kind: ExportDemoKind }) {
  const title = KIND_TITLES[kind];
  useDocumentTitle(`${title} · 导出预览`);

  const prefs = useDisplayPreferences();
  const { data, loading, error, reload } = useAsyncData((signal) => api.rankings(false, signal), []);

  const [zoom, setZoom] = useState<ZoomMode>("fit");
  const [emphasisOverride, setEmphasisOverride] = useState<boolean | null>(null);
  const [displayOverride, setDisplayOverride] = useState<DisplayModeKey | null>(null);
  const [targetSlugOverride, setTargetSlugOverride] = useState<string>("");
  const [scorecardCount, setScorecardCount] = useState<1 | 5>(5);
  const [focusMode, setFocusMode] = useState<"focus" | "none">("focus");
  const [focusSlugOverride, setFocusSlugOverride] = useState<string>("");
  const [renderError, setRenderError] = useState<string | null>(null);
  const [canvasMeta, setCanvasMeta] = useState<{
    logicalW: number;
    logicalH: number;
    pixelW: number;
    pixelH: number;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const emphasis = emphasisOverride ?? prefs.dimensionScoreEmphasis;
  const activeDisplayKey = displayOverride ?? defaultDisplayKey(prefs.scorePercentageMode, prefs.scorePercentageMaxMode);
  const displayMode = useMemo(() => displayFlags(activeDisplayKey), [activeDisplayKey]);

  const models = data?.models ?? [];
  const validAxisSlug = useMemo(() => {
    if (!data || models.length === 0) return "";
    if (targetSlugOverride && models.some((m) => m.slug === targetSlugOverride)) return targetSlugOverride;
    return defaultAxisSlug(data);
  }, [data, models, targetSlugOverride]);

  const scorecardSlugs = useMemo(() => {
    if (models.length === 0) return [];
    return models.slice(0, Math.min(scorecardCount, models.length)).map((m) => m.slug);
  }, [models, scorecardCount]);

  const activeScorecardFocus = useMemo(() => {
    if (focusMode === "none" || scorecardSlugs.length === 0) return null;
    if (focusSlugOverride && scorecardSlugs.includes(focusSlugOverride)) return focusSlugOverride;
    return scorecardSlugs[Math.min(1, scorecardSlugs.length - 1)] ?? scorecardSlugs[0];
  }, [focusMode, focusSlugOverride, scorecardSlugs]);

  const hasValidBoard = Boolean(data && data.edition && data.models.length > 0 && data.dimensions.length > 0);
  const isScorecard = kind === "scorecard-project" || kind === "scorecard-google";
  const isGoogle = kind === "scorecard-google";

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasValidBoard || !data) {
      setCanvasMeta(null);
      setRenderError(null);
      return;
    }

    try {
      setRenderError(null);
      if (kind === "board") {
        renderExportCanvas(canvas, data, { ...displayMode, emphasis }, FIXED_DATE);
      } else if (kind === "axis") {
        if (!validAxisSlug) return;
        renderAxisExportCanvas(canvas, data, validAxisSlug, { ...displayMode, emphasis }, FIXED_DATE);
      } else {
        renderScorecardExportCanvas(
          canvas,
          data,
          {
            selectedSlugs: scorecardSlugs,
            focusSlug: activeScorecardFocus,
            palette: kind === "scorecard-google" ? "google" : "project",
            display: displayMode,
          },
          FIXED_DATE,
        );
      }
      const logicalW = Number.parseFloat(canvas.style.width) || canvas.width / 2;
      const logicalH = Number.parseFloat(canvas.style.height) || canvas.height / 2;
      setCanvasMeta({ logicalW, logicalH, pixelW: canvas.width, pixelH: canvas.height });
    } catch (caught) {
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      setCanvasMeta(null);
      setRenderError(errorMessage(caught) || "画布绘制失败");
    }
  }, [activeScorecardFocus, data, displayMode, emphasis, hasValidBoard, kind, scorecardSlugs, validAxisSlug]);

  const canvasStyle = useMemo(() => {
    if (!canvasMeta || zoom === "fit") return undefined;
    const scale = zoom === "2x" ? 2 : 1;
    return {
      width: `${canvasMeta.logicalW * scale}px`,
      height: `${canvasMeta.logicalH * scale}px`,
      maxWidth: "none",
    };
  }, [canvasMeta, zoom]);

  const specText = canvasMeta
    ? `${Math.round(canvasMeta.logicalW)}×${Math.round(canvasMeta.logicalH)} · 2× ${canvasMeta.pixelW}×${canvasMeta.pixelH}px`
    : "";

  return (
    <div
      className={`shell page-enter ${styles.page}`}
      data-export-kind={kind}
      data-export-ready={hasValidBoard && canvasMeta && !renderError ? "true" : "false"}
      data-export-pixels={canvasMeta ? `${canvasMeta.pixelW}x${canvasMeta.pixelH}` : ""}
    >
      <div className={styles.toolbar}>
        <div className={styles.heading}>
          <h1 className={styles.title}>{title}</h1>
          {specText ? <span className={styles.spec}>{specText}</span> : null}
        </div>

        <div className={styles.controls}>
          <div className={styles.group} role="group" aria-label="显示口径">
            {(
              [
                ["actual", "实际分"],
                ["relative", "相对强度"],
                ["share", "最高分占比"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={styles.segBtn}
                data-ctrl={`display-${key}`}
                aria-pressed={activeDisplayKey === key}
                disabled={!hasValidBoard}
                onClick={() => setDisplayOverride(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {kind === "board" ? (
            <button
              type="button"
              className={styles.toggleBtn}
              data-ctrl="toggle-emphasis"
              aria-pressed={emphasis}
              disabled={!hasValidBoard}
              onClick={() => setEmphasisOverride(!emphasis)}
            >
              分值强调：{emphasis ? "开" : "关"}
            </button>
          ) : null}

          {kind === "axis" ? (
            <label className={styles.selectLabel}>
              模型
              <select
                className={styles.select}
                aria-label="目标模型"
                disabled={!hasValidBoard}
                value={validAxisSlug}
                onChange={(event) => setTargetSlugOverride(event.target.value)}
              >
                {models.map((model) => (
                  <option key={model.slug} value={model.slug}>
                    {model.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {isScorecard ? (
            <>
              <div className={styles.group} role="group" aria-label="对比数量">
                {([5, 1] as const).map((count) => (
                  <button
                    key={count}
                    type="button"
                    className={styles.segBtn}
                    data-ctrl={`scorecard-count-${count}`}
                    aria-pressed={scorecardCount === count}
                    disabled={!hasValidBoard || models.length === 0}
                    onClick={() => setScorecardCount(count)}
                  >
                    {count} 模型
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={styles.toggleBtn}
                data-ctrl="toggle-focus"
                aria-pressed={focusMode === "focus"}
                disabled={!hasValidBoard || scorecardSlugs.length === 0}
                onClick={() => setFocusMode((cur) => (cur === "focus" ? "none" : "focus"))}
              >
                焦点：{focusMode === "focus" ? "开" : "无"}
              </button>
              {focusMode === "focus" && scorecardSlugs.length > 1 ? (
                <label className={styles.selectLabel}>
                  焦点列
                  <select
                    className={styles.select}
                    aria-label="焦点模型"
                    disabled={!hasValidBoard}
                    value={activeScorecardFocus ?? ""}
                    onChange={(event) => setFocusSlugOverride(event.target.value)}
                  >
                    {models
                      .filter((m) => scorecardSlugs.includes(m.slug))
                      .map((m) => (
                        <option key={m.slug} value={m.slug}>
                          {m.name}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}

          <div className={styles.group} role="group" aria-label="画布缩放">
            {(
              [
                ["fit", "适应"],
                ["1x", "1×"],
                ["2x", "2×"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={styles.segBtn}
                data-ctrl={`zoom-${key}`}
                aria-pressed={zoom === key}
                disabled={!hasValidBoard}
                onClick={() => setZoom(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading && !data ? (
        <PageLoading label="正在加载导出数据" />
      ) : error ? (
        <EmptyState title="加载失败" text={errorMessage(error) || "无法获取榜单数据"}>
          <Button variant="primary" onClick={reload}>
            重试
          </Button>
        </EmptyState>
      ) : !hasValidBoard ? (
        <EmptyState title="暂无可导出的榜单数据" text="当前期次没有启用维度或参评模型。">
          <Button onClick={reload}>刷新</Button>
        </EmptyState>
      ) : renderError ? (
        <EmptyState title="画布绘制失败" text={renderError}>
          <Button variant="primary" onClick={reload}>
            重试
          </Button>
        </EmptyState>
      ) : (
        <div
          className={`${styles.canvasViewport} ${isGoogle ? styles.canvasViewportGoogle : ""}`}
          data-export-viewport="true"
        >
          <div
            className={`${styles.canvasFrame} ${zoom === "fit" ? styles.canvasFrameFit : ""} ${
              isGoogle ? styles.canvasFrameGoogle : ""
            }`}
          >
            <canvas
              ref={canvasRef}
              className={`${styles.canvas} ${zoom === "fit" ? styles.canvasFit : ""}`}
              style={canvasStyle}
              aria-label={title}
            />
          </div>
        </div>
      )}
    </div>
  );
}
