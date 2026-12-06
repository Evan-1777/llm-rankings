import type { Rankings } from "../api/types";
import {
  layoutHorizontalAxis,
  pickAxisTicks,
  scoreToPixelX,
  splitAxisChipName,
  type HorizontalAxisLayout,
} from "../domain/axisLayout.ts";
import {
  buildAxisModelExportData,
  type AxisModelExportData,
  type AxisModelSlice,
} from "../domain/rankingsAxis.ts";
import { formatDimension, formatEditionPolicySummary } from "../domain/ranking.ts";
import {
  downloadCanvasAsPng,
  EXPORT_DENSITY,
  EXPORT_TOKENS,
  toneFill,
  type ExportDisplay,
} from "./exportImage.ts";
import { boardDisplays, displayScoreLabel } from "./scoreEmphasis.ts";

const CANVAS_WIDTH = 1200;
const PAD = 24;
const COL_GAP = 16;
const ROW_GAP = 16;
const CARD_WIDTH = (CANVAS_WIDTH - PAD * 2 - COL_GAP) / 2;
const FULL_WIDTH = CANVAS_WIDTH - PAD * 2;
const HEADER_HEIGHT = 104;
const FOOTER_HEIGHT = 40;
const CARD_HEAD_HEIGHT = 56;
const CARD_FOOT_HEIGHT = 28;
const PLOT_PAD_X = 52;
const PLOT_EDGE_PAD = 14;
const PLOT_TOP_MARGIN = 18;
const PLOT_LANE_HEIGHT = 30;
const PLOT_CHIP_HEIGHT = 24;
const PLOT_STEM_GAP = 12;
const PLOT_RULER_HEIGHT = 28;
const MIN_PLOT_HEIGHT = 116;
const MAX_CHIP_WIDTH = 196;
const MIN_CHIP_WIDTH = 72;

export type TextMeasurer = (text: string, font: string) => number;

export interface AxisCardBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SummaryCardLayout extends AxisCardBox {
  fullWidth: boolean;
}

export interface PlannedAxisCard {
  slice: AxisModelSlice;
  box: AxisCardBox;
  axisLayout: HorizontalAxisLayout | null;
  axisY: number;
  chipLabels: Record<string, string>;
}

export interface AxisExportLayout {
  width: number;
  height: number;
  summaryCard: SummaryCardLayout;
  cards: PlannedAxisCard[];
}

function defaultMeasureText(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(ch) ? 11.5 : 6.8;
  }
  return width;
}

function truncateText(text: string, maxWidth: number, font: string, measure: TextMeasurer): string {
  if (maxWidth <= 0) return "";
  if (measure(text, font) <= maxWidth) return text;
  const chars = Array.from(text);
  let end = chars.length;
  while (end > 1 && measure(`${chars.slice(0, end).join("")}…`, font) > maxWidth) {
    end -= 1;
  }
  return end > 0 ? `${chars.slice(0, end).join("")}…` : "…";
}

function fitChipLabel(
  name: string,
  displayLabel: string,
  isTarget: boolean,
  measure: TextMeasurer,
): { label: string; width: number } {
  const nameFont = `${isTarget ? "700 " : ""}11px ${EXPORT_TOKENS.sans}`;
  const scoreFont = `${isTarget ? "700 " : ""}11px ${EXPORT_TOKENS.mono}`;
  const scoreWidth = measure(displayLabel, scoreFont);
  const chromeWidth = 14 + 8 + (isTarget ? 3 : 0);
  const rawNameWidth = measure(name, nameFont);
  const naturalWidth = Math.ceil(rawNameWidth + scoreWidth + chromeWidth);
  if (naturalWidth <= MAX_CHIP_WIDTH) {
    return { label: name, width: Math.max(MIN_CHIP_WIDTH, naturalWidth) };
  }

  const maxNameWidth = Math.max(24, MAX_CHIP_WIDTH - scoreWidth - chromeWidth);
  const parts = splitAxisChipName(name, 8);
  if (parts.tail) {
    const headChars = Array.from(parts.head);
    let end = headChars.length;
    while (end > 0 && measure(`${headChars.slice(0, end).join("")}…${parts.tail}`, nameFont) > maxNameWidth) {
      end -= 1;
    }
    if (end > 0) {
      return {
        label: `${headChars.slice(0, end).join("")}…${parts.tail}`,
        width: MAX_CHIP_WIDTH,
      };
    }
  }

  return {
    label: truncateText(name, maxNameWidth, nameFont, measure),
    width: MAX_CHIP_WIDTH,
  };
}

function formatAxisTick(value: number, isPercentage: boolean): string {
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return isPercentage ? `${text}%` : text;
}

/**
 * Plans the 2-column balanced layout for single-model axis export: odd slice counts
 * pair the summary card beside the composite axis on row 1, while even counts place
 * a compact full-width summary banner above paired axis rows.
 */
export function planAxisExportLayout(
  exportData: AxisModelExportData,
  measure: TextMeasurer = defaultMeasureText,
): AxisExportLayout {
  const { slices, targetModel } = exportData;
  const prepared = slices.map((slice) => {
    const { axis, neighborhood, localDomain } = slice;
    if (neighborhood.windowOrder.length === 0) {
      return {
        slice,
        axisLayout: null,
        axisY: PLOT_TOP_MARGIN + PLOT_LANE_HEIGHT + PLOT_STEM_GAP,
        chipLabels: {} as Record<string, string>,
        naturalHeight: CARD_HEAD_HEIGHT + MIN_PLOT_HEIGHT + CARD_FOOT_HEIGHT,
      };
    }

    const widthsBySlug: Record<string, number> = {};
    const chipLabels: Record<string, string> = {};
    for (const slug of neighborhood.windowOrder) {
      const point = axis.pointsBySlug[slug];
      if (!point) continue;
      const fitted = fitChipLabel(point.name, point.displayLabel, slug === targetModel.slug, measure);
      widthsBySlug[slug] = fitted.width;
      chipLabels[slug] = fitted.label;
    }

    const axisLayout = layoutHorizontalAxis({
      order: neighborhood.windowOrder,
      scores: axis.coordsBySlug,
      viewMin: localDomain.min,
      viewMax: localDomain.max,
      plotWidth: CARD_WIDTH,
      widthsBySlug,
      minGapX: 8,
      padX: PLOT_PAD_X,
      edgePad: PLOT_EDGE_PAD,
      precision: axis.precision,
    });

    const laneCount = Math.max(1, axisLayout.laneCount);
    const axisY = PLOT_TOP_MARGIN + laneCount * PLOT_LANE_HEIGHT + PLOT_STEM_GAP;
    const plotHeight = Math.max(MIN_PLOT_HEIGHT, axisY + PLOT_RULER_HEIGHT);
    return {
      slice,
      axisLayout,
      axisY,
      chipLabels,
      naturalHeight: CARD_HEAD_HEIGHT + plotHeight + CARD_FOOT_HEIGHT,
    };
  });

  const isOdd = prepared.length % 2 === 1;
  const cards: PlannedAxisCard[] = [];
  let y = HEADER_HEIGHT + 18;
  let summaryCard: SummaryCardLayout;

  if (isOdd && prepared.length > 0) {
    const rowHeight = Math.max(176, prepared[0].naturalHeight);
    summaryCard = { x: PAD, y, width: CARD_WIDTH, height: rowHeight, fullWidth: false };
    cards.push({
      slice: prepared[0].slice,
      box: { x: PAD + CARD_WIDTH + COL_GAP, y, width: CARD_WIDTH, height: rowHeight },
      axisLayout: prepared[0].axisLayout,
      axisY: prepared[0].axisY,
      chipLabels: prepared[0].chipLabels,
    });
    y += rowHeight + ROW_GAP;
    for (let index = 1; index < prepared.length; index += 2) {
      const left = prepared[index];
      const right = prepared[index + 1];
      const pairHeight = Math.max(left.naturalHeight, right.naturalHeight);
      cards.push({
        slice: left.slice,
        box: { x: PAD, y, width: CARD_WIDTH, height: pairHeight },
        axisLayout: left.axisLayout,
        axisY: left.axisY,
        chipLabels: left.chipLabels,
      });
      cards.push({
        slice: right.slice,
        box: { x: PAD + CARD_WIDTH + COL_GAP, y, width: CARD_WIDTH, height: pairHeight },
        axisLayout: right.axisLayout,
        axisY: right.axisY,
        chipLabels: right.chipLabels,
      });
      y += pairHeight + ROW_GAP;
    }
  } else {
    const bannerHeight = 112;
    summaryCard = { x: PAD, y, width: FULL_WIDTH, height: bannerHeight, fullWidth: true };
    y += bannerHeight + ROW_GAP;
    for (let index = 0; index < prepared.length; index += 2) {
      const left = prepared[index];
      const right = prepared[index + 1];
      const pairHeight = Math.max(left.naturalHeight, right.naturalHeight);
      cards.push({
        slice: left.slice,
        box: { x: PAD, y, width: CARD_WIDTH, height: pairHeight },
        axisLayout: left.axisLayout,
        axisY: left.axisY,
        chipLabels: left.chipLabels,
      });
      cards.push({
        slice: right.slice,
        box: { x: PAD + CARD_WIDTH + COL_GAP, y, width: CARD_WIDTH, height: pairHeight },
        axisLayout: right.axisLayout,
        axisY: right.axisY,
        chipLabels: right.chipLabels,
      });
      y += pairHeight + ROW_GAP;
    }
  }

  const totalHeight = y - ROW_GAP + 20 + FOOTER_HEIGHT;
  return { width: CANVAS_WIDTH, height: totalHeight, summaryCard, cards };
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  tone: "neutral" | "signal",
  measure: TextMeasurer,
): number {
  const font = `10px ${EXPORT_TOKENS.mono}`;
  ctx.font = font;
  const textWidth = measure(text, font);
  const width = Math.ceil(textWidth + 10);
  const height = 18;
  ctx.fillStyle = tone === "signal" ? EXPORT_TOKENS.signalSoft : EXPORT_TOKENS.surface;
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = tone === "signal" ? EXPORT_TOKENS.signal : EXPORT_TOKENS.rule;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, width, height);
  ctx.fillStyle = tone === "signal" ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink3;
  ctx.fillText(text, x + 5, y + 12.5);
  return width;
}

function drawSummaryCard(
  ctx: CanvasRenderingContext2D,
  card: SummaryCardLayout,
  exportData: AxisModelExportData,
  display: ExportDisplay,
  measure: TextMeasurer,
): void {
  const { summary } = exportData;
  const { model } = summary;
  ctx.fillStyle = EXPORT_TOKENS.surface;
  ctx.fillRect(card.x, card.y, card.width, card.height);
  ctx.strokeStyle = EXPORT_TOKENS.ink;
  ctx.lineWidth = 1;
  ctx.strokeRect(card.x, card.y, card.width, card.height);
  ctx.fillStyle = EXPORT_TOKENS.signal;
  ctx.fillRect(card.x + 1, card.y + 1, 3, card.height - 2);

  const rankText = model.rank == null ? "未上榜" : `#${String(model.rank).padStart(2, "0")} / ${summary.totalModels}`;
  const compositeTitle = displayScoreLabel(display, "综合分", "综合强度", "综合占比");
  const strongestText = summary.strongest
    ? `${summary.strongest.title}（${summary.strongest.displayLabel} · #${summary.strongest.axisRank}/${summary.strongest.axisTotal}）`
    : "—";
  const weakestText = summary.weakest
    ? `${summary.weakest.title}（${summary.weakest.displayLabel} · #${summary.weakest.axisRank}/${summary.weakest.axisTotal}）`
    : "—";

  if (card.fullWidth) {
    const leftX = card.x + 18;
    const rankFont = `700 12px ${EXPORT_TOKENS.mono}`;
    ctx.font = `10px ${EXPORT_TOKENS.mono}`;
    ctx.fillStyle = EXPORT_TOKENS.signal;
    ctx.fillText("目标模型视角", leftX, card.y + 24);
    ctx.font = rankFont;
    ctx.fillStyle = model.rank === 1 ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink;
    ctx.fillText(rankText, leftX + 86, card.y + 24);

    const nameFont = `700 20px ${EXPORT_TOKENS.sans}`;
    ctx.font = nameFont;
    ctx.fillStyle = EXPORT_TOKENS.ink;
    ctx.fillText(truncateText(model.name, 420, nameFont, measure), leftX, card.y + 58);

    const vendorFont = `12px ${EXPORT_TOKENS.sans}`;
    ctx.font = vendorFont;
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(truncateText(model.vendor || "—", 420, vendorFont, measure), leftX, card.y + 84);

    // Middle metrics block
    const midX = card.x + 472;
    ctx.strokeStyle = EXPORT_TOKENS.rule;
    ctx.beginPath();
    ctx.moveTo(midX - 20, card.y + 16);
    ctx.lineTo(midX - 20, card.y + card.height - 16);
    ctx.stroke();

    ctx.font = `10px ${EXPORT_TOKENS.mono}`;
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(compositeTitle, midX, card.y + 26);
    ctx.fillText("计分维度", midX + 124, card.y + 26);
    ctx.fillText("Skip", midX + 226, card.y + 26);

    ctx.font = `700 20px ${EXPORT_TOKENS.mono}`;
    ctx.fillStyle = EXPORT_TOKENS.ink;
    ctx.fillText(summary.compositeDisplay, midX, card.y + 62);
    ctx.font = `600 16px ${EXPORT_TOKENS.mono}`;
    ctx.fillText(`${summary.scoredWeightedCount}/${summary.totalWeightedCount}`, midX + 124, card.y + 62);
    ctx.fillStyle = summary.skippedCount > 0 ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink3;
    ctx.fillText(String(summary.skippedCount), midX + 226, card.y + 62);

    // Right highlights block
    const rightX = card.x + 784;
    ctx.strokeStyle = EXPORT_TOKENS.rule;
    ctx.beginPath();
    ctx.moveTo(rightX - 20, card.y + 16);
    ctx.lineTo(rightX - 20, card.y + card.height - 16);
    ctx.stroke();

    const hlFont = `12px ${EXPORT_TOKENS.sans}`;
    const maxHlWidth = card.x + card.width - rightX - 60;
    ctx.font = `10px ${EXPORT_TOKENS.mono}`;
    ctx.fillStyle = EXPORT_TOKENS.scoreHighRule;
    ctx.fillText("优势", rightX, card.y + 38);
    ctx.fillStyle = EXPORT_TOKENS.scoreLowRule;
    ctx.fillText("短板", rightX, card.y + 76);

    ctx.font = hlFont;
    ctx.fillStyle = EXPORT_TOKENS.ink;
    ctx.fillText(truncateText(strongestText, maxHlWidth, hlFont, measure), rightX + 36, card.y + 38);
    ctx.fillText(truncateText(weakestText, maxHlWidth, hlFont, measure), rightX + 36, card.y + 76);
    return;
  }

  // Half-width summary card paired beside composite axis
  const leftX = card.x + 18;
  const innerRight = card.x + card.width - 16;
  ctx.font = `10px ${EXPORT_TOKENS.mono}`;
  ctx.fillStyle = EXPORT_TOKENS.signal;
  ctx.fillText("目标模型视角", leftX, card.y + 24);

  const rankFont = `700 12px ${EXPORT_TOKENS.mono}`;
  ctx.font = rankFont;
  ctx.fillStyle = model.rank === 1 ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink;
  ctx.fillText(rankText, innerRight - measure(rankText, rankFont), card.y + 24);

  const nameFont = `700 20px ${EXPORT_TOKENS.sans}`;
  ctx.font = nameFont;
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.fillText(truncateText(model.name, card.width - 36, nameFont, measure), leftX, card.y + 54);

  const vendorFont = `12px ${EXPORT_TOKENS.sans}`;
  ctx.font = vendorFont;
  ctx.fillStyle = EXPORT_TOKENS.ink3;
  ctx.fillText(truncateText(model.vendor || "—", card.width - 36, vendorFont, measure), leftX, card.y + 76);

  ctx.strokeStyle = EXPORT_TOKENS.rule;
  ctx.beginPath();
  ctx.moveTo(leftX, card.y + 92);
  ctx.lineTo(innerRight, card.y + 92);
  ctx.stroke();

  ctx.font = `10px ${EXPORT_TOKENS.mono}`;
  ctx.fillStyle = EXPORT_TOKENS.ink3;
  ctx.fillText(compositeTitle, leftX, card.y + 110);
  ctx.fillText("计分维度", leftX + 188, card.y + 110);
  ctx.fillText("Skip", leftX + 340, card.y + 110);

  ctx.font = `700 18px ${EXPORT_TOKENS.mono}`;
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.fillText(summary.compositeDisplay, leftX, card.y + 132);
  ctx.font = `600 15px ${EXPORT_TOKENS.mono}`;
  ctx.fillText(`${summary.scoredWeightedCount}/${summary.totalWeightedCount}`, leftX + 188, card.y + 132);
  ctx.fillStyle = summary.skippedCount > 0 ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink3;
  ctx.fillText(String(summary.skippedCount), leftX + 340, card.y + 132);

  const hlFont = `11px ${EXPORT_TOKENS.sans}`;
  const maxHlWidth = card.width - 78;
  ctx.font = `10px ${EXPORT_TOKENS.mono}`;
  ctx.fillStyle = EXPORT_TOKENS.scoreHighRule;
  ctx.fillText("优势", leftX, card.y + 158);
  ctx.fillStyle = EXPORT_TOKENS.scoreLowRule;
  ctx.fillText("短板", leftX, card.y + 178);

  ctx.font = hlFont;
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.fillText(truncateText(strongestText, maxHlWidth, hlFont, measure), leftX + 36, card.y + 158);
  ctx.fillText(truncateText(weakestText, maxHlWidth, hlFont, measure), leftX + 36, card.y + 178);
}

function drawAxisCard(
  ctx: CanvasRenderingContext2D,
  planned: PlannedAxisCard,
  targetSlug: string,
  display: ExportDisplay,
  measure: TextMeasurer,
): void {
  const { slice, box, axisLayout, axisY, chipLabels } = planned;
  const { axis, neighborhood, localDomain } = slice;
  const { x, y, width, height } = box;

  ctx.fillStyle = EXPORT_TOKENS.surface;
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = EXPORT_TOKENS.ink;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, width, height);

  // Header band (compact 2 rows)
  ctx.fillStyle = EXPORT_TOKENS.paper;
  ctx.fillRect(x + 1, y + 1, width - 2, CARD_HEAD_HEIGHT - 1);
  ctx.strokeStyle = EXPORT_TOKENS.rule;
  ctx.beginPath();
  ctx.moveTo(x, y + CARD_HEAD_HEIGHT);
  ctx.lineTo(x + width, y + CARD_HEAD_HEIGHT);
  ctx.stroke();

  const innerLeft = x + 14;
  const innerRight = x + width - 14;
  const rankText =
    neighborhood.axisRank != null
      ? `#${neighborhood.axisRank}/${neighborhood.axisTotal}`
      : neighborhood.targetStatus === "skipped"
        ? "已跳过"
        : "未评分";
  const rankFont = `700 12px ${EXPORT_TOKENS.mono}`;
  const rankWidth = measure(rankText, rankFont);
  ctx.font = rankFont;
  ctx.fillStyle =
    neighborhood.axisRank === 1 || neighborhood.targetStatus === "skipped"
      ? EXPORT_TOKENS.signal
      : neighborhood.axisRank != null
        ? EXPORT_TOKENS.ink
        : EXPORT_TOKENS.ink3;
  ctx.fillText(rankText, innerRight - rankWidth, y + 23);

  const badges: Array<{ text: string; tone: "neutral" | "signal" }> = [];
  if (axis.kind === "group") badges.push({ text: "组综合", tone: "neutral" });
  if (axis.weightZero) badges.push({ text: "不计分", tone: "neutral" });
  if (neighborhood.targetStatus === "skipped") badges.push({ text: "Skip", tone: "signal" });
  if (neighborhood.targetStatus === "unrated") badges.push({ text: "未评分", tone: "neutral" });

  const badgeWidths = badges.map((badge) => Math.ceil(measure(badge.text, `10px ${EXPORT_TOKENS.mono}`) + 10));
  const totalBadgesWidth = badgeWidths.reduce((sum, w) => sum + w + 6, 0);

  let cursorX = innerLeft;
  if (axis.groupColor) {
    ctx.fillStyle = axis.groupColor;
    ctx.fillRect(cursorX, y + 14, 8, 8);
    cursorX += 14;
  }

  const titleFont = `600 13px ${EXPORT_TOKENS.sans}`;
  const maxTitleWidth = Math.max(40, innerRight - rankWidth - 10 - totalBadgesWidth - cursorX);
  const titleText = truncateText(axis.title, maxTitleWidth, titleFont, measure);
  ctx.font = titleFont;
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.fillText(titleText, cursorX, y + 23);
  cursorX += measure(titleText, titleFont) + 8;

  for (let index = 0; index < badges.length; index += 1) {
    const badge = badges[index];
    const used = drawBadge(ctx, cursorX, y + 9, badge.text, badge.tone, measure);
    cursorX += used + 6;
  }

  // Row 2 metadata strip
  const metaFont = `10px ${EXPORT_TOKENS.mono}`;
  ctx.font = metaFont;
  ctx.fillStyle = EXPORT_TOKENS.ink3;
  const metaLeft =
    axis.effectiveBaselineMax != null
      ? `基准 ${formatDimension(axis.effectiveBaselineMax)}`
      : axis.subtitle || (axis.isPercentage ? displayScoreLabel(display, "", "相对强度", "最高分占比") : "实际分");
  const rangeText = `${formatAxisTick(localDomain.min, axis.isPercentage)} – ${formatAxisTick(localDomain.max, axis.isPercentage)}`;
  ctx.fillText(metaLeft, innerLeft, y + 43);
  ctx.fillText(rangeText, innerRight - measure(rangeText, metaFont), y + 43);

  // Plot area
  const plotTop = y + CARD_HEAD_HEIGHT;
  const footerTop = y + height - CARD_FOOT_HEIGHT;

  if (!axisLayout || neighborhood.windowOrder.length === 0) {
    const emptyFont = `12px ${EXPORT_TOKENS.sans}`;
    const emptyText = "当前维度暂无已评分模型";
    ctx.font = emptyFont;
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(emptyText, x + (width - measure(emptyText, emptyFont)) / 2, (plotTop + footerTop) / 2 + 4);
  } else {
    const absAxisY = plotTop + axisY;
    const axisLeft = x + PLOT_PAD_X;
    const axisRight = x + width - PLOT_PAD_X;

    // Axis line
    ctx.strokeStyle = EXPORT_TOKENS.ink;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(axisLeft, absAxisY);
    ctx.lineTo(axisRight, absAxisY);
    ctx.stroke();

    // Ticks
    const ticks = pickAxisTicks(localDomain.min, localDomain.max, 5);
    const tickFont = `10px ${EXPORT_TOKENS.mono}`;
    ctx.font = tickFont;
    ctx.strokeStyle = EXPORT_TOKENS.rule;
    for (const tick of ticks.minor) {
      const tickX = x + scoreToPixelX(tick, localDomain.min, localDomain.max, width, PLOT_PAD_X);
      ctx.beginPath();
      ctx.moveTo(tickX, absAxisY);
      ctx.lineTo(tickX, absAxisY + 4);
      ctx.stroke();
    }
    for (const tick of ticks.major) {
      const tickX = x + scoreToPixelX(tick, localDomain.min, localDomain.max, width, PLOT_PAD_X);
      ctx.strokeStyle = EXPORT_TOKENS.ink;
      ctx.beginPath();
      ctx.moveTo(tickX, absAxisY);
      ctx.lineTo(tickX, absAxisY + 7);
      ctx.stroke();

      const label = formatAxisTick(tick, axis.isPercentage);
      const labelW = measure(label, tickFont);
      const clampedX = Math.max(x + PLOT_EDGE_PAD, Math.min(x + width - PLOT_EDGE_PAD - labelW, tickX - labelW / 2));
      ctx.fillStyle = EXPORT_TOKENS.ink3;
      ctx.fillText(label, clampedX, absAxisY + 19);
    }

    // Draw non-target stems & chips first, target last so it stays prominent
    const orderedItems = [
      ...axisLayout.items.filter((item) => item.slug !== targetSlug),
      ...axisLayout.items.filter((item) => item.slug === targetSlug),
    ];

    for (const item of orderedItems) {
      const point = axis.pointsBySlug[item.slug];
      if (!point) continue;
      const isTarget = item.slug === targetSlug;
      const chipX = x + item.left;
      const chipTop = plotTop + PLOT_TOP_MARGIN + item.lane * PLOT_LANE_HEIGHT;
      const stemX = x + item.x;

      // Stem & dot
      ctx.strokeStyle = isTarget ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink3;
      ctx.lineWidth = isTarget ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(stemX, chipTop + PLOT_CHIP_HEIGHT);
      ctx.lineTo(stemX, absAxisY);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(stemX, absAxisY, isTarget ? 4 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = isTarget ? EXPORT_TOKENS.signal : EXPORT_TOKENS.surface;
      ctx.fill();
      ctx.strokeStyle = isTarget ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink3;
      ctx.lineWidth = isTarget ? 1.5 : 1;
      ctx.stroke();

      // Chip box
      ctx.fillStyle = isTarget ? EXPORT_TOKENS.signalSoft : EXPORT_TOKENS.paper;
      ctx.fillRect(chipX, chipTop, item.width, PLOT_CHIP_HEIGHT);
      ctx.strokeStyle = isTarget ? EXPORT_TOKENS.signal : EXPORT_TOKENS.rule;
      ctx.lineWidth = isTarget ? 1.5 : 1;
      ctx.strokeRect(chipX, chipTop, item.width, PLOT_CHIP_HEIGHT);
      if (isTarget) {
        ctx.fillStyle = EXPORT_TOKENS.signal;
        ctx.fillRect(chipX, chipTop, 3, PLOT_CHIP_HEIGHT);
      }

      // Chip text & optional tone fill on score
      const nameFont = `${isTarget ? "700 " : ""}11px ${EXPORT_TOKENS.sans}`;
      const scoreFont = `${isTarget ? "700 " : ""}11px ${EXPORT_TOKENS.mono}`;
      const label = chipLabels[item.slug] ?? point.name;
      const textY = chipTop + 16;
      const nameX = chipX + (isTarget ? 8 : 6);
      ctx.font = nameFont;
      ctx.fillStyle = isTarget ? EXPORT_TOKENS.ink : EXPORT_TOKENS.ink2;
      ctx.fillText(label, nameX, textY);

      const scoreW = measure(point.displayLabel, scoreFont);
      const scoreX = chipX + item.width - 6 - scoreW;
      if (display.emphasis && point.tone) {
        ctx.fillStyle = toneFill(point.tone.direction, point.tone.strength);
        ctx.fillRect(scoreX - 3, chipTop + 3, scoreW + 6, PLOT_CHIP_HEIGHT - 6);
        ctx.fillStyle = point.tone.direction === "low" ? EXPORT_TOKENS.scoreLowRule : EXPORT_TOKENS.scoreHighRule;
        ctx.fillRect(scoreX, chipTop + PLOT_CHIP_HEIGHT - 4, scoreW, 2);
      }
      ctx.font = scoreFont;
      ctx.fillStyle = isTarget && !(display.emphasis && point.tone) ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink;
      ctx.fillText(point.displayLabel, scoreX, textY);
    }
  }

  // Footer band
  ctx.fillStyle = EXPORT_TOKENS.paper;
  ctx.fillRect(x + 1, footerTop, width - 2, CARD_FOOT_HEIGHT - 1);
  ctx.strokeStyle = EXPORT_TOKENS.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, footerTop);
  ctx.lineTo(x + width, footerTop);
  ctx.stroke();

  const footFont = `10px ${EXPORT_TOKENS.mono}`;
  ctx.font = footFont;
  const footTextY = footerTop + 18;
  if (neighborhood.windowOrder.length > 0) {
    const leftNote =
      neighborhood.lowerOutsideCount > 0 ? `← 低分侧还有 ${neighborhood.lowerOutsideCount} 个` : "已含最低分";
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(leftNote, innerLeft, footTextY);
  }

  if (neighborhood.targetStatus === "skipped") {
    const note =
      neighborhood.windowOrder.length > 0
        ? `目标模型已跳过 · 以上为前 ${neighborhood.windowOrder.length} 名参考`
        : "目标模型已跳过";
    ctx.fillStyle = EXPORT_TOKENS.signal;
    ctx.fillText(note, innerRight - measure(note, footFont), footTextY);
  } else if (neighborhood.targetStatus === "unrated") {
    const note =
      neighborhood.windowOrder.length > 0
        ? `目标模型未评分 · 以上为前 ${neighborhood.windowOrder.length} 名参考`
        : "目标模型未评分";
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(note, innerRight - measure(note, footFont), footTextY);
  } else if (neighborhood.windowOrder.length > 0) {
    const rightNote =
      neighborhood.higherOutsideCount > 0 ? `高分侧还有 ${neighborhood.higherOutsideCount} 个 →` : "已含最高分";
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(rightNote, innerRight - measure(rightNote, footFont), footTextY);
  }
}

/**
 * Renders a single-model neighborhood axis snapshot onto a 2x pixel-density canvas
 * using the paper-and-ink visual specification and zero weight disclosures.
 */
export function renderAxisExportCanvas(
  canvas: HTMLCanvasElement,
  rankings: Rankings,
  targetSlug: string,
  display: ExportDisplay,
  now = new Date(),
): AxisExportLayout {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器不支持画布导出");
  const measure: TextMeasurer = (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };

  const displays = boardDisplays(rankings.dimensions, rankings.models);
  const exportData = buildAxisModelExportData(rankings, targetSlug, display, displays, display.emphasis);
  const layout = planAxisExportLayout(exportData, measure);

  canvas.width = layout.width * EXPORT_DENSITY;
  canvas.height = layout.height * EXPORT_DENSITY;
  canvas.style.width = `${layout.width}px`;
  canvas.style.height = `${layout.height}px`;
  ctx.setTransform(EXPORT_DENSITY, 0, 0, EXPORT_DENSITY, 0, 0);

  // Paper background
  ctx.fillStyle = EXPORT_TOKENS.paper;
  ctx.fillRect(0, 0, layout.width, layout.height);

  // Page header
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.font = `700 28px ${EXPORT_TOKENS.sans}`;
  ctx.fillText(`LLM Rank · ${rankings.edition?.name ?? "综合排行"}`, PAD, 48);

  const modeLabel = displayScoreLabel(display, "实际分", "相对强度", "最高分占比");
  const rawSubtitle = `${exportData.summary.model.name} · ${modeLabel} · ${formatEditionPolicySummary(rankings.edition)}${
    display.emphasis ? " · 低分红 → 高分蓝" : ""
  }`;
  const subFont = `12px ${EXPORT_TOKENS.mono}`;
  ctx.font = subFont;
  ctx.fillStyle = EXPORT_TOKENS.ink3;
  ctx.fillText(truncateText(rawSubtitle, FULL_WIDTH, subFont, measure), PAD, 76);

  ctx.strokeStyle = EXPORT_TOKENS.ink;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, HEADER_HEIGHT);
  ctx.lineTo(layout.width, HEADER_HEIGHT);
  ctx.stroke();

  drawSummaryCard(ctx, layout.summaryCard, exportData, display, measure);

  for (const plannedCard of layout.cards) {
    drawAxisCard(ctx, plannedCard, targetSlug, display, measure);
  }

  // Page footer
  const footerLineY = layout.height - FOOTER_HEIGHT;
  ctx.strokeStyle = EXPORT_TOKENS.ink;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, footerLineY);
  ctx.lineTo(layout.width, footerLineY);
  ctx.stroke();
  ctx.fillStyle = EXPORT_TOKENS.ink3;
  ctx.font = `10px ${EXPORT_TOKENS.mono}`;
  ctx.fillText(
    `导出时间 ${now.toISOString().slice(0, 10)} · ${displayScoreLabel(display, "加权平均", "相对强度", "最高分占比")} · 单模型邻域视角（每轴最多 5 个邻近模型）`,
    PAD,
    layout.height - 16,
  );

  return layout;
}

/** Renders and triggers a 2x PNG download for a single model's axis neighborhood view. */
export async function downloadAxisModelImage(
  rankings: Rankings,
  targetSlug: string,
  display: ExportDisplay,
  now = new Date(),
): Promise<void> {
  const canvas = document.createElement("canvas");
  renderAxisExportCanvas(canvas, rankings, targetSlug, display, now);
  await downloadCanvasAsPng(
    canvas,
    `llm-rank-${rankings.edition?.slug ?? "board"}-axis-${targetSlug}-${now.toISOString().slice(0, 10)}.png`,
  );
}
