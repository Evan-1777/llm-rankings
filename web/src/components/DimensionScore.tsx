import { useMemo, type CSSProperties } from "react";
import type { ScoreRange } from "../lib/scoreEmphasis";
import { formatDisplayScore, scoreEmphasisTone } from "../lib/scoreEmphasis";
import { formatDimension } from "../domain/ranking";
import { useDisplayPreferences } from "../preferences/DisplayPreferences";
import styles from "./DimensionScore.module.css";

interface DimensionScoreProps {
  value: number | null | undefined;
  /** Display range for the tone and the percentage modes; null means none. */
  range?: ScoreRange | null;
  max?: number;
  /** Render the formatted value without low/high tinting when position or bars already encode rank. */
  plain?: boolean;
  className?: string;
}

/** One read-only dimension value with the shared score percentage format and optional tone background. */
export function DimensionScore({ value, range, max, plain = false, className }: DimensionScoreProps) {
  const { dimensionScoreEmphasis, scorePercentageMode, scorePercentageMaxMode } = useDisplayPreferences();
  const tone = !plain && dimensionScoreEmphasis ? scoreEmphasisTone(value, range) : null;
  const displayMode = useMemo(
    () => ({ percentage: scorePercentageMode, maxShare: scorePercentageMaxMode }),
    [scorePercentageMode, scorePercentageMaxMode],
  );
  const style: CSSProperties | undefined = useMemo(() => {
    if (tone == null) return undefined;
    const low = tone.direction === "low";
    return {
      "--tone-bg": low ? "var(--score-low)" : "var(--score-high)",
      "--tone-mix": `${Math.round(tone.strength * 100)}%`,
      "--tone-rule": low ? "var(--score-low-rule)" : "var(--score-high-rule)",
    } as CSSProperties;
  }, [tone?.direction, tone?.strength]);
  const display = formatDisplayScore(value, displayMode, range, max, formatDimension);
  return (
    <span className={[styles.score, tone ? styles.tone : "", className ?? ""].filter(Boolean).join(" ")} style={style}>
      {display}
    </span>
  );
}
