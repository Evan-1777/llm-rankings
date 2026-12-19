import type { RankingDimension, Rankings } from "../api/types";
import {
  boardColumns,
  dimensionKey,
  formatDimension,
  groupKey,
  groupValue,
  snapshotBaselines,
  type DimensionGroup,
} from "../domain/ranking.ts";
import {
  barPercent,
  boardDisplays,
  displayScoreLabel,
  formatDisplayScore,
  scoreEmphasisTone,
  type ScoreDisplayMode,
  type ScoreRange,
  type ScoreTone,
} from "./scoreEmphasis.ts";
import {
  compactPolicyTags,
  createExportCanvas,
  downloadCanvasAsPng,
  drawDiamond,
  drawEditorialMeta,
  drawEmphasisLegend,
  drawMastheadEngraving,
  drawTrackedText,
  EXPORT_DENSITY,
  EXPORT_TOKENS,
  fillRoundedRect,
  formatExportDate,
  paintPaperGround,
  strokeHorizontalRule,
  toneFill,
  truncateText,
  wrapBalancedLines,
  type TextMeasurer,
} from "./exportCanvas.ts";

export { EXPORT_DENSITY, EXPORT_TOKENS, toneFill, downloadCanvasAsPng };

const PAD = 40;
const HEADER_HEIGHT = 152;
const FOOTER_HEIGHT = 54;
const COL_HEAD_LINE_H = 16;
const MODEL_LINE_H = 19;

/** Refined board value chip aligned with the warm-paper broadsheet. */
const VALUE_BOX = {
  fontSize: 13,
  height: 29,
  minWidth: 62,
  padX: 10,
  /** Distance from the chip's right edge to its text, shared with the column header anchor. */
  textInset: 9,
  radius: 3,
};

/** Display settings of the board the image is exported from. */
export interface ExportDisplay extends ScoreDisplayMode {
  /** Browser preference: low-saturation tone behind read-only dimension and group values. */
  emphasis: boolean;
}

interface ExportColumn {
  key: string;
  label: string;
  /** Left edge in CSS pixels. */
  x: number;
  width: number;
  kind: "rank" | "model" | "score" | "group" | "dimension";
  group?: DimensionGroup<RankingDimension>;
  dimension?: RankingDimension;
}

interface ExportLayout {
  width: number;
  columns: ExportColumn[];
  rowHeight: number;
  headerHeight: number;
}

/**
 * Column set and coordinates of the exported board. It always covers every
 * enabled column, independent of which columns the viewport hides.
 */
export function planExportLayout(dimensions: RankingDimension[], preferredWidth = 1280): ExportLayout {
  const { columns: orderedColumns } = boardColumns(dimensions);
  const plans: Omit<ExportColumn, "x">[] = [
    { key: "rank", label: "综合排名", width: 78, kind: "rank" },
    { key: "model", label: "模型", width: 280, kind: "model" },
    { key: "score", label: "综合分", width: 118, kind: "score" },
    ...orderedColumns.map((column): Omit<ExportColumn, "x"> =>
      column.kind === "group"
        ? { key: groupKey(column.group.name), label: column.group.name, width: 120, kind: "group", group: column.group }
        : {
            key: dimensionKey(column.dimension.id),
            label: column.dimension.name,
            width: 110,
            kind: "dimension",
            dimension: column.dimension,
          },
    ),
  ];

  // Stretch rating columns over surplus width so the matrix fills the broadsheet evenly.
  const flexible = plans.filter((column) => column.kind !== "rank" && column.kind !== "model" && column.kind !== "score");
  const minimum = plans.reduce((sum, column) => sum + column.width, 0);
  const surplus = preferredWidth - PAD * 2 - minimum;
  const extra = flexible.length > 0 && surplus > 0 ? Math.floor(surplus / flexible.length) : 0;
  for (const column of flexible) column.width += extra;

  const columns: ExportColumn[] = [];
  let x = PAD;
  for (const column of plans) {
    columns.push({ ...column, x });
    x += column.width;
  }
  return { width: Math.max(preferredWidth, x + PAD), columns, rowHeight: 58, headerHeight: HEADER_HEIGHT };
}

/**
 * Draws one read-only score right-aligned on the column anchor, inside a soft
 * muted tone pill and subtle bottom rule when score emphasis is active.
 */
function drawValue(
  ctx: CanvasRenderingContext2D,
  column: ExportColumn,
  centerY: number,
  text: string,
  tone: ScoreTone | null,
): void {
  const font = `500 ${VALUE_BOX.fontSize}px ${EXPORT_TOKENS.num}`;
  ctx.font = font;
  const width = ctx.measureText(text).width;
  const rightEdge = column.x + column.width - VALUE_BOX.textInset;
  const left = rightEdge - width;
  const textY = centerY + 4;
  if (tone) {
    const boxWidth = Math.max(VALUE_BOX.minWidth, width + VALUE_BOX.padX * 2);
    const boxTop = centerY - VALUE_BOX.height / 2;
    fillRoundedRect(
      ctx,
      rightEdge + VALUE_BOX.padX - boxWidth,
      boxTop,
      boxWidth,
      VALUE_BOX.height,
      VALUE_BOX.radius,
      toneFill(tone.direction, tone.strength * 0.78),
    );
  }
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.fillText(text, left, textY);
}

/** Draws the rankings board onto the canvas at 2x density as a warm-paper broadsheet. */
export function renderExportCanvas(
  canvas: HTMLCanvasElement,
  rankings: Rankings,
  display: ExportDisplay,
  now = new Date(),
): void {
  const layout = planExportLayout(rankings.dimensions);
  const baselines = snapshotBaselines(rankings.dimensions);
  const displays = boardDisplays(rankings.dimensions, rankings.models);
  const rows = rankings.models;
  const toneOf = (value: number | null | undefined, range: ScoreRange | null) =>
    display.emphasis ? scoreEmphasisTone(value, range) : null;

  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器不支持画布导出");
  const measure: TextMeasurer = (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };

  // Pre-wrap column headers so long CJK dimension names never collide.
  const headFontFor = (column: ExportColumn) =>
    column.kind === "score"
      ? `600 11.5px ${EXPORT_TOKENS.sans}`
      : column.kind === "group" || column.kind === "dimension"
        ? `500 11.5px ${EXPORT_TOKENS.sans}`
        : `400 11.5px ${EXPORT_TOKENS.sans}`;

  const headerLines = layout.columns.map((column) => {
    const label = column.kind === "score" ? displayScoreLabel(display, column.label, "综合强度", "综合占比") : column.label;
    const maxW =
      column.kind === "rank" || column.kind === "model"
        ? column.width - 10
        : column.width - VALUE_BOX.textInset - 8;
    const lines = wrapBalancedLines(label, Math.max(44, maxW), headFontFor(column), measure).slice(0, 2);
    return lines;
  });
  const maxHeaderLines = Math.max(1, ...headerLines.map((lines) => lines.length));
  const tableHeadHeight = maxHeaderLines > 1 ? 56 : 44;

  // Pre-wrap long model names cleanly (max 2 lines) so they never encroach on the composite score.
  const modelFont = `600 14px ${EXPORT_TOKENS.sans}`;
  const rowPlans = rows.map((model) => {
    const modelCol = layout.columns[1];
    const maxNameW = Math.max(120, modelCol.width - 24);
    const wrapped = wrapBalancedLines(model.name, maxNameW, modelFont, measure);
    let lines = wrapped;
    if (wrapped.length > 2) {
      lines = [wrapped[0], truncateText(wrapped.slice(1).join(""), maxNameW, modelFont, measure)];
    }
    const rowHeight = lines.length > 1 ? 74 : model.vendor ? layout.rowHeight : 48;
    return { model, lines, rowHeight };
  });

  const bodyHeight = rowPlans.reduce((sum, item) => sum + item.rowHeight, 0);
  const headRuleY = layout.headerHeight;
  const bodyTopY = headRuleY + tableHeadHeight;
  const tableBottomY = bodyTopY + bodyHeight;
  const height = tableBottomY + 14 + FOOTER_HEIGHT;

  canvas.width = layout.width * EXPORT_DENSITY;
  canvas.height = height * EXPORT_DENSITY;
  canvas.style.width = `${layout.width}px`;
  canvas.style.height = `${height}px`;
  ctx.setTransform(EXPORT_DENSITY, 0, 0, EXPORT_DENSITY, 0, 0);

  paintPaperGround(ctx, layout.width, height);

  const tableLeft = PAD;
  const tableRight = layout.width - PAD;
  const showEngraving = layout.width >= 960;
  const engravingW = 286;
  const engravingH = 76;
  const titleMaxW = showEngraving ? layout.width - PAD * 2 - engravingW - 36 : layout.width - PAD * 2;

  if (showEngraving) {
    drawMastheadEngraving(ctx, tableRight, 26, engravingW, engravingH);
  }

  // Masthead eyebrow & brand wordmark
  drawDiamond(ctx, tableLeft + 4, 38, 3.5, EXPORT_TOKENS.vermilion);
  ctx.fillStyle = EXPORT_TOKENS.ink2;
  drawTrackedText(
    ctx,
    "LLM RANK",
    tableLeft + 14,
    42,
    1.8,
    measure,
    `600 11.5px ${EXPORT_TOKENS.sans}`,
  );

  // Editorial serif title aligned strictly to column 1.
  const editionTitle = rankings.edition?.name ?? "综合排行";
  let titleSize = 36;
  let titleFont = `600 ${titleSize}px ${EXPORT_TOKENS.serif}`;
  if (measure(editionTitle, titleFont) > titleMaxW) {
    titleSize = 30;
    titleFont = `600 ${titleSize}px ${EXPORT_TOKENS.serif}`;
  }
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.font = titleFont;
  ctx.fillText(truncateText(editionTitle, titleMaxW, titleFont, measure), tableLeft, 92);

  // Metadata row with vermilion `/` separators (omit default `exclude` boilerplate).
  const groupCount = layout.columns.filter((column) => column.kind === "group").length;
  const metaParts = [
    `${rows.length} 模型`,
    `${rankings.dimensions.length} 维度`,
    ...(groupCount > 0 ? [`${groupCount} 组`] : []),
    ...compactPolicyTags(rankings.edition),
  ];
  const metaFont = `12px ${EXPORT_TOKENS.sans}`;
  const legendReserved = display.emphasis ? 92 : 0;
  drawEditorialMeta(
    ctx,
    metaParts,
    tableLeft,
    126,
    metaFont,
    tableRight - tableLeft - legendReserved,
    measure,
  );

  if (display.emphasis) {
    drawEmphasisLegend(ctx, tableRight, 126, `11px ${EXPORT_TOKENS.sans}`, measure);
  }

  // Quiet single hairline rule under masthead (no heavy double black bar).
  strokeHorizontalRule(ctx, tableLeft, tableRight, headRuleY, EXPORT_TOKENS.ruleStrong, 1);

  const right = (column: ExportColumn) => column.x + column.width - VALUE_BOX.textInset;
  layout.columns.forEach((column, colIdx) => {
    const lines = headerLines[colIdx];
    const font = headFontFor(column);
    ctx.font = font;
    ctx.fillStyle =
      column.kind === "score"
        ? EXPORT_TOKENS.ink
        : column.kind === "group" || column.kind === "dimension"
          ? EXPORT_TOKENS.ink2
          : EXPORT_TOKENS.ink3;
    const totalH = lines.length * COL_HEAD_LINE_H;
    const startBaselineY = headRuleY + (tableHeadHeight - totalH) / 2 + 12;
    lines.forEach((line, lineIdx) => {
      const x = column.kind === "rank" || column.kind === "model" ? column.x : right(column) - measure(line, font);
      ctx.fillText(line, x, startBaselineY + lineIdx * COL_HEAD_LINE_H);
    });
  });

  strokeHorizontalRule(ctx, tableLeft, tableRight, bodyTopY, EXPORT_TOKENS.rule, 1);

  let rowTop = bodyTopY;
  rowPlans.forEach(({ model, lines, rowHeight }, index) => {
    const centerY = rowTop + rowHeight / 2;
    // The board marks rank 1, not the first row; an unranked board marks nothing.
    const top = model.rank === 1;
    if (top) {
      ctx.fillStyle = EXPORT_TOKENS.surface;
      ctx.fillRect(tableLeft, rowTop, tableRight - tableLeft, rowHeight);
    }

    for (const column of layout.columns) {
      if (column.kind === "rank") {
        const rankText = model.rank == null ? "—" : String(model.rank).padStart(2, "0");
        ctx.fillStyle = top ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink3;
        ctx.font = top
          ? `italic 600 18px ${EXPORT_TOKENS.serif}`
          : `italic 400 17px ${EXPORT_TOKENS.serif}`;
        ctx.fillText(rankText, column.x, centerY + 6);
        if (top) {
          drawDiamond(ctx, column.x + 28, centerY - 6, 3.2, EXPORT_TOKENS.vermilion);
        }
        continue;
      }

      if (column.kind === "model") {
        const hasVendor = Boolean(model.vendor);
        const nameBlockH = lines.length * MODEL_LINE_H + (hasVendor ? 15 : 0);
        const nameFirstY = centerY - nameBlockH / 2 + 13;
        ctx.fillStyle = EXPORT_TOKENS.ink;
        ctx.font = modelFont;
        lines.forEach((line, lineIdx) => {
          ctx.fillText(line, column.x, nameFirstY + lineIdx * MODEL_LINE_H);
        });
        if (hasVendor) {
          ctx.fillStyle = EXPORT_TOKENS.ink3;
          ctx.font = `400 11.5px ${EXPORT_TOKENS.sans}`;
          ctx.fillText(
            truncateText(model.vendor, Math.max(80, column.width - 24), ctx.font, measure),
            column.x,
            nameFirstY + lines.length * MODEL_LINE_H + 1,
          );
        }
        continue;
      }

      // Composite score pairs bold right-anchored numerals with a thin progress rule.
      if (column.kind === "score") {
        const scoreText = formatDisplayScore(model.score, display, displays.compositeRange, displays.compositeMax);
        const scoreFont = `600 18.5px ${EXPORT_TOKENS.num}`;
        ctx.font = scoreFont;
        const scoreW = measure(scoreText, scoreFont);
        const rightAnchor = right(column);
        ctx.fillStyle = model.score == null ? EXPORT_TOKENS.ink3 : EXPORT_TOKENS.ink;
        ctx.fillText(scoreText, rightAnchor - scoreW, model.score == null ? centerY + 5 : centerY + 2);
        if (model.score != null) {
          const trackW = 58;
          const trackX = rightAnchor - trackW;
          const trackY = centerY + 9;
          const pct = Math.max(
            0,
            Math.min(100, barPercent(model.score, display, displays.compositeRange, displays.compositeMax)),
          );
          ctx.fillStyle = EXPORT_TOKENS.rule;
          ctx.fillRect(trackX, trackY, trackW, 2);
          ctx.fillStyle = top ? EXPORT_TOKENS.vermilion : EXPORT_TOKENS.ink;
          ctx.fillRect(trackX, trackY, (trackW * pct) / 100, 2);
        }
        continue;
      }

      if (column.kind === "group" && column.group) {
        const cell = displays.groups.get(column.group.name);
        const value = groupValue(column.group, model.scores, baselines, model.skips, rankings.dimensions);
        drawValue(
          ctx,
          column,
          centerY,
          formatDisplayScore(value, display, cell?.range, cell?.max, formatDimension),
          toneOf(value, cell?.range ?? null),
        );
        continue;
      }

      if (column.kind === "dimension" && column.dimension) {
        if (model.skips.includes(column.dimension.id)) {
          const skipFont = `500 11.5px ${EXPORT_TOKENS.sans}`;
          ctx.font = skipFont;
          ctx.fillStyle = EXPORT_TOKENS.ink3;
          ctx.fillText("Skip", right(column) - measure("Skip", skipFont), centerY + 4);
          continue;
        }
        const cell = displays.dimensions.get(column.dimension.id);
        const value = model.scores[String(column.dimension.id)];
        drawValue(
          ctx,
          column,
          centerY,
          formatDisplayScore(value, display, cell?.range, cell?.max, formatDimension),
          toneOf(value, cell?.range ?? null),
        );
      }
    }

    rowTop += rowHeight;
    if (index < rowPlans.length - 1) {
      strokeHorizontalRule(ctx, tableLeft, tableRight, rowTop, EXPORT_TOKENS.rule, 1);
    }
  });

  // Quiet closing hairline rule & minimal footer.
  const footerRuleY = height - FOOTER_HEIGHT;
  strokeHorizontalRule(ctx, tableLeft, tableRight, footerRuleY, EXPORT_TOKENS.rule, 1);
  const footFont = `11px ${EXPORT_TOKENS.sans}`;
  drawEditorialMeta(
    ctx,
    [
      formatExportDate(now),
      displayScoreLabel(display, "加权平均", "相对强度", "最高分占比"),
    ],
    tableLeft,
    height - 23,
    footFont,
    tableRight - tableLeft,
    measure,
  );
}

/** Renders the board and hands the PNG to the browser as a download. */
export async function downloadRankingsImage(rankings: Rankings, display: ExportDisplay, now = new Date()): Promise<void> {
  const canvas = createExportCanvas();
  renderExportCanvas(canvas, rankings, display, now);
  await downloadCanvasAsPng(
    canvas,
    `llm-rank-${rankings.edition?.slug ?? "board"}-${formatExportDate(now)}.png`,
  );
}
