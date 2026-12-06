import { useEffect, useState } from "react";
import type { RankingModel } from "../api/types";
import {
  computeNeighborDeltas,
  getRippleSide,
  parseAxisNumber,
  updateGapDelta,
  updateNodeScore,
  type AxisModelMeta,
  type AxisMutationResult,
  type AxisState,
} from "../domain/axisEdit";
import { formatConvertedPercent } from "../domain/axisLayout";
import { formatDimension } from "../domain/ranking";
import { Button, IconButton } from "./Button";
import { Icon } from "./Icons";
import styles from "./AxisInspector.module.css";

export interface AxisInspectorProps {
  axisState: AxisState;
  selectedSlug: string | null;
  axisRank: number | null;
  modelBySlug: Record<string, RankingModel>;
  modelMeta: AxisModelMeta;
  effectiveBaselineMax?: number | null;
  configuredBaselineMax?: number | null;
  saving: boolean;
  onApplyState: (next: AxisState) => void;
  onToggleAnchor: (slug: string) => void;
  onMarkSkip: (slug: string) => void;
  onRemoveFromAxis: (slug: string) => void;
  onClose: () => void;
}

function stepTenths(value: number, deltaTenths: number): number {
  return Math.max(0, Math.round(value * 10 + deltaTenths) / 10);
}

export function AxisInspector({
  axisState,
  selectedSlug,
  axisRank,
  modelBySlug,
  modelMeta,
  effectiveBaselineMax = null,
  configuredBaselineMax = null,
  saving,
  onApplyState,
  onToggleAnchor,
  onMarkSkip,
  onRemoveFromAxis,
  onClose,
}: AxisInspectorProps) {
  const score = selectedSlug != null ? axisState.scores[selectedSlug] : undefined;
  const idx = selectedSlug != null ? axisState.order.indexOf(selectedSlug) : -1;

  const [scoreText, setScoreText] = useState("");
  const [scoreInvalid, setScoreInvalid] = useState(false);
  const [leftText, setLeftText] = useState("");
  const [leftInvalid, setLeftInvalid] = useState(false);
  const [rightText, setRightText] = useState("");
  const [rightInvalid, setRightInvalid] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const deltas = selectedSlug != null ? computeNeighborDeltas(axisState, selectedSlug) : null;

  useEffect(() => {
    if (selectedSlug == null || score == null || !deltas) return;
    setScoreText(formatDimension(score));
    setScoreInvalid(false);
    setLeftText(deltas.leftDelta != null ? formatDimension(deltas.leftDelta) : "");
    setLeftInvalid(false);
    setRightText(deltas.rightDelta != null ? formatDimension(deltas.rightDelta) : "");
    setRightInvalid(false);
    setErrorMsg("");
  }, [
    deltas?.leftDelta,
    deltas?.rightDelta,
    score,
    selectedSlug,
  ]);

  const applyMutation = (result: AxisMutationResult, source: "score" | "left" | "right"): boolean => {
    if (!result.ok) {
      setErrorMsg(result.error);
      if (source === "score") setScoreInvalid(true);
      if (source === "left") setLeftInvalid(true);
      if (source === "right") setRightInvalid(true);
      return false;
    }
    setErrorMsg("");
    setScoreInvalid(false);
    setLeftInvalid(false);
    setRightInvalid(false);
    onApplyState(result.state);
    return true;
  };

  // Page-level Left/Right arrow fine tuning when a node is selected and focus is outside inputs.
  useEffect(() => {
    if (selectedSlug == null || score == null || saving) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      const step = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 5 : 1);
      const nextScore = stepTenths(score, step);
      applyMutation(updateNodeScore(axisState, selectedSlug, nextScore, modelMeta), "score");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (selectedSlug == null || score == null || idx === -1 || !deltas) {
    return null;
  }

  const model = modelBySlug[selectedSlug];
  const isAnchored = axisState.anchorSlug === selectedSlug;
  const tiedNames = deltas.tiedWith.map((slug) => modelBySlug[slug]?.name ?? slug);

  const commitScore = (raw: string, revertOnInvalid: boolean) => {
    const parsed = parseAxisNumber(raw);
    if (parsed == null) {
      if (revertOnInvalid) {
        setScoreText(formatDimension(score));
        setScoreInvalid(false);
        setErrorMsg("");
      } else {
        setScoreInvalid(true);
        setErrorMsg("请输入大于或等于 0 的数字");
      }
      return;
    }
    const ok = applyMutation(updateNodeScore(axisState, selectedSlug, parsed, modelMeta), "score");
    if (!ok && revertOnInvalid) {
      setScoreText(formatDimension(score));
      setScoreInvalid(false);
    }
  };

  const commitLeftDelta = (raw: string, revertOnInvalid: boolean) => {
    if (deltas.leftSlug == null || deltas.leftDelta == null) return;
    const parsed = parseAxisNumber(raw);
    if (parsed == null) {
      if (revertOnInvalid) {
        setLeftText(formatDimension(deltas.leftDelta));
        setLeftInvalid(false);
        setErrorMsg("");
      } else {
        setLeftInvalid(true);
        setErrorMsg("请输入大于或等于 0 的数字");
      }
      return;
    }
    const ok = applyMutation(updateGapDelta(axisState, idx, parsed), "left");
    if (!ok && revertOnInvalid) {
      setLeftText(formatDimension(deltas.leftDelta));
      setLeftInvalid(false);
    }
  };

  const commitRightDelta = (raw: string, revertOnInvalid: boolean) => {
    if (deltas.rightSlug == null || deltas.rightDelta == null || idx - 1 < 0) return;
    const parsed = parseAxisNumber(raw);
    if (parsed == null) {
      if (revertOnInvalid) {
        setRightText(formatDimension(deltas.rightDelta));
        setRightInvalid(false);
        setErrorMsg("");
      } else {
        setRightInvalid(true);
        setErrorMsg("请输入大于或等于 0 的数字");
      }
      return;
    }
    const ok = applyMutation(updateGapDelta(axisState, idx - 1, parsed), "right");
    if (!ok && revertOnInvalid) {
      setRightText(formatDimension(deltas.rightDelta));
      setRightInvalid(false);
    }
  };

  const leftSide = deltas.leftSlug != null ? getRippleSide(axisState, idx) : null;
  const rightSide = deltas.rightSlug != null && idx - 1 >= 0 ? getRippleSide(axisState, idx - 1) : null;
  const parsedInput = parseAxisNumber(scoreText);
  const activeScore = parsedInput != null ? parsedInput : score;
  const liveBaseline =
    configuredBaselineMax != null && Number.isFinite(configuredBaselineMax) && configuredBaselineMax > 0
      ? configuredBaselineMax
      : Math.max(effectiveBaselineMax ?? 0, activeScore);
  const livePctLabel = formatConvertedPercent(activeScore, liveBaseline);

  return (
    <section className={styles.panel} aria-label={`${model?.name ?? selectedSlug} 精调面板`}>
      <div className={styles.header}>
        <div className={styles.identity}>
          <span className={styles.rank}>#{axisRank ?? idx + 1}</span>
          <h2 className={styles.name}>{model?.name ?? selectedSlug}</h2>
          {model?.vendor ? <span className={styles.vendor}>{model.vendor}</span> : null}
          {isAnchored ? <span className={`${styles.badge} ${styles.badgeAnchor}`}>锚点 · 整轴平移</span> : null}
          {model?.hidden ? <span className={styles.badge}>本期隐藏</span> : null}
          {tiedNames.length > 0 ? <span className={styles.badge}>并列：{tiedNames.join(" / ")}</span> : null}
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            aria-pressed={isAnchored}
            disabled={saving}
            className={`${styles.anchorBtn} ${isAnchored ? styles.anchorBtnActive : ""}`}
            onClick={() => onToggleAnchor(selectedSlug)}
          >
            {isAnchored ? "取消锚点" : "设为锚点"}
          </button>
          <Button compact disabled={saving} onClick={() => onMarkSkip(selectedSlug)}>
            <Icon name="skip" size={14} />
            标为跳过
          </Button>
          <Button compact disabled={saving} onClick={() => onRemoveFromAxis(selectedSlug)}>
            <Icon name="close" size={14} />
            移出数轴
          </Button>
          <IconButton label="收起精调面板" onClick={onClose}>
            <Icon name="close" size={14} />
          </IconButton>
        </div>
      </div>

      <div className={styles.controls}>
        {/* Exact Score */}
        <div className={styles.controlGroup}>
          <div className={styles.controlHead}>
            <span className={styles.controlTitle}>精确分值</span>
            <span className={styles.controlHeadMeta}>
              <span className={styles.pctBadge}>占比 {livePctLabel}</span>
              <span className={styles.controlHint}>
                {isAnchored ? "整轴同步平移" : "方向键 ←/→ 微调"}
              </span>
            </span>
          </div>
          <div className={styles.stepperRow}>
            <button
              type="button"
              className={styles.stepBtn}
              disabled={saving}
              aria-label="分值减 0.1"
              onClick={() => applyMutation(updateNodeScore(axisState, selectedSlug, stepTenths(score, -1), modelMeta), "score")}
            >
              −0.1
            </button>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              aria-label={`${model?.name ?? selectedSlug} 精确分值`}
              aria-invalid={scoreInvalid}
              disabled={saving}
              className={styles.numInput}
              value={scoreText}
              onChange={(event) => {
                setScoreText(event.target.value);
                setScoreInvalid(false);
                setErrorMsg("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitScore(scoreText, false);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setScoreText(formatDimension(score));
                  setScoreInvalid(false);
                  setErrorMsg("");
                  event.currentTarget.blur();
                } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  event.preventDefault();
                  const base = parseAxisNumber(scoreText) ?? score;
                  const delta = event.key === "ArrowUp" ? 1 : -1;
                  applyMutation(updateNodeScore(axisState, selectedSlug, stepTenths(base, delta), modelMeta), "score");
                }
              }}
              onBlur={() => {
                if (scoreText.trim() !== formatDimension(score) || scoreInvalid) {
                  commitScore(scoreText, true);
                }
              }}
            />
            <button
              type="button"
              className={styles.stepBtn}
              disabled={saving}
              aria-label="分值加 0.1"
              onClick={() => applyMutation(updateNodeScore(axisState, selectedSlug, stepTenths(score, 1), modelMeta), "score")}
            >
              +0.1
            </button>
          </div>
        </div>

        {/* Left Neighbor Delta */}
        <div className={styles.controlGroup}>
          <div className={styles.controlHead}>
            <span className={styles.controlTitle}>左邻分差 Δ</span>
            <span className={styles.controlHint}>
              {deltas.leftSlug ? `高于 ${modelBySlug[deltas.leftSlug]?.name ?? deltas.leftSlug}` : "已居最低"}
            </span>
          </div>
          {deltas.leftSlug != null && deltas.leftDelta != null ? (
            <>
              <div className={styles.stepperRow}>
                <button
                  type="button"
                  className={styles.stepBtn}
                  disabled={saving || deltas.leftDelta <= 0}
                  aria-label="减小左邻分差"
                  onClick={() => applyMutation(updateGapDelta(axisState, idx, stepTenths(deltas.leftDelta!, -1)), "left")}
                >
                  −0.1
                </button>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label="左邻分差 Δ"
                  aria-invalid={leftInvalid}
                  disabled={saving}
                  className={styles.numInput}
                  value={leftText}
                  onChange={(event) => {
                    setLeftText(event.target.value);
                    setLeftInvalid(false);
                    setErrorMsg("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitLeftDelta(leftText, false);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setLeftText(formatDimension(deltas.leftDelta!));
                      setLeftInvalid(false);
                      setErrorMsg("");
                      event.currentTarget.blur();
                    }
                  }}
                  onBlur={() => {
                    if (leftText.trim() !== formatDimension(deltas.leftDelta!) || leftInvalid) {
                      commitLeftDelta(leftText, true);
                    }
                  }}
                />
                <button
                  type="button"
                  className={styles.stepBtn}
                  disabled={saving}
                  aria-label="增大左邻分差"
                  onClick={() => applyMutation(updateGapDelta(axisState, idx, stepTenths(deltas.leftDelta!, 1)), "left")}
                >
                  +0.1
                </button>
              </div>
              <div className={styles.rippleNote}>
                {leftSide === "down" ? "← 低分段顺延" : "高分段顺延 →"}
              </div>
            </>
          ) : (
            <div className={styles.emptyDelta}>—</div>
          )}
        </div>

        {/* Right Neighbor Delta */}
        <div className={styles.controlGroup}>
          <div className={styles.controlHead}>
            <span className={styles.controlTitle}>右邻分差 Δ</span>
            <span className={styles.controlHint}>
              {deltas.rightSlug ? `低于 ${modelBySlug[deltas.rightSlug]?.name ?? deltas.rightSlug}` : "已居最高"}
            </span>
          </div>
          {deltas.rightSlug != null && deltas.rightDelta != null ? (
            <>
              <div className={styles.stepperRow}>
                <button
                  type="button"
                  className={styles.stepBtn}
                  disabled={saving || deltas.rightDelta <= 0}
                  aria-label="减小右邻分差"
                  onClick={() => applyMutation(updateGapDelta(axisState, idx - 1, stepTenths(deltas.rightDelta!, -1)), "right")}
                >
                  −0.1
                </button>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label="右邻分差 Δ"
                  aria-invalid={rightInvalid}
                  disabled={saving}
                  className={styles.numInput}
                  value={rightText}
                  onChange={(event) => {
                    setRightText(event.target.value);
                    setRightInvalid(false);
                    setErrorMsg("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRightDelta(rightText, false);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setRightText(formatDimension(deltas.rightDelta!));
                      setRightInvalid(false);
                      setErrorMsg("");
                      event.currentTarget.blur();
                    }
                  }}
                  onBlur={() => {
                    if (rightText.trim() !== formatDimension(deltas.rightDelta!) || rightInvalid) {
                      commitRightDelta(rightText, true);
                    }
                  }}
                />
                <button
                  type="button"
                  className={styles.stepBtn}
                  disabled={saving}
                  aria-label="增大右邻分差"
                  onClick={() => applyMutation(updateGapDelta(axisState, idx - 1, stepTenths(deltas.rightDelta!, 1)), "right")}
                >
                  +0.1
                </button>
              </div>
              <div className={styles.rippleNote}>
                {rightSide === "up" ? "高分段顺延 →" : "← 本项与低分段顺延"}
              </div>
            </>
          ) : (
            <div className={styles.emptyDelta}>—</div>
          )}
        </div>
      </div>

      {errorMsg ? (
        <div className={styles.errorBanner} role="alert">
          {errorMsg}
        </div>
      ) : null}
    </section>
  );
}
