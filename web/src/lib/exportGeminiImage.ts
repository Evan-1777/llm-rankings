import type { RankingDimension, RankingModel, Rankings } from "../api/types";
import {
  boardColumns,
  formatDimension,
  formatEditionPolicySummary,
  formatScore,
  skipSet,
} from "../domain/ranking.ts";
import { downloadCanvasAsPng, EXPORT_DENSITY, EXPORT_TOKENS } from "./exportImage.ts";
import {
  boardDisplays,
  displayScoreLabel,
  formatDisplayScore,
  type ScoreDisplayMode,
} from "./scoreEmphasis.ts";

export type GeminiExportPalette = "google" | "project";

export type GeminiWinKind = "focus" | "competitor" | "accent" | null;

export interface GeminiPaletteTokens {
  label: string;
  bg: string;
  ink: string;
  inkStrong: string;
  inkMetric: string;
  inkMuted: string;
  innerRule: string;
  groupRule: string;
  focusBorder: string;
  focusWinBg: string;
  competitorWinBg: string;
  noFocusWinBg: string;
  badgeBorder: string;
  sans: string;
  numFont: string;
  mono: string;
}

export const GEMINI_PALETTES: Record<GeminiExportPalette, GeminiPaletteTokens> = {
  google: {
    label: "Google 原始配色",
    bg: "#FFFFFF",
    ink: "#202124",
    inkStrong: "#111317",
    inkMetric: "#202124",
    inkMuted: "#5F6368",
    innerRule: "#DADCE0",
    groupRule: "#5F6368",
    focusBorder: "#2E7CF6",
    focusWinBg: "#99D1FF",
    competitorWinBg: "#E4E7EB",
    noFocusWinBg: "#99D1FF",
    badgeBorder: "#DADCE0",
    sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    numFont:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    mono: EXPORT_TOKENS.mono,
  },
  project: {
    label: "当前项目配色",
    bg: EXPORT_TOKENS.paper,
    ink: EXPORT_TOKENS.ink,
    inkStrong: EXPORT_TOKENS.ink,
    inkMetric: EXPORT_TOKENS.ink2,
    inkMuted: EXPORT_TOKENS.ink3,
    innerRule: EXPORT_TOKENS.rule,
    groupRule: EXPORT_TOKENS.ink,
    focusBorder: EXPORT_TOKENS.signal,
    focusWinBg: "#F0D5CE",
    competitorWinBg: "#E3DED0",
    noFocusWinBg: "#F0D5CE",
    badgeBorder: EXPORT_TOKENS.rule,
    sans: EXPORT_TOKENS.sans,
    numFont: EXPORT_TOKENS.mono,
    mono: EXPORT_TOKENS.mono,
  },
};

export interface GeminiExportOptions {
  selectedSlugs: readonly string[];
  focusSlug: string | null;
  palette: GeminiExportPalette;
  display: ScoreDisplayMode;
}

export interface GeminiCellData {
  slug: string;
  raw: number | null;
  text: string;
  skipped: boolean;
  win: GeminiWinKind;
}

export interface GeminiRowData {
  label: string;
  badge: string;
  zeroWeight: boolean;
  cells: GeminiCellData[];
}

export interface GeminiBlockData {
  groupLabel: string;
  rows: GeminiRowData[];
}

export interface GeminiExportData {
  models: RankingModel[];
  focusSlug: string | null;
  hasGroups: boolean;
  blocks: GeminiBlockData[];
  footnote: string;
  exportDate: string;
}

export interface GeminiPlannedRow extends GeminiRowData {
  lines: string[];
  badgeW: number;
  height: number;
}

export interface GeminiPlannedBlock {
  groupLines: string[];
  rows: GeminiPlannedRow[];
  height: number;
}

export interface GeminiExportLayout {
  width: number;
  height: number;
  padX: number;
  padTop: number;
  padBottom: number;
  tableW: number;
  groupColWidth: number;
  metricColWidth: number;
  modelColWidth: number;
  groupX: number;
  metricX: number;
  modelXs: number[];
  modelNameLines: string[][];
  headLineH: number;
  headerH: number;
  rowLineH: number;
  groupLineH: number;
  footLineH: number;
  tableTopY: number;
  headerBottomY: number;
  tableBottomY: number;
  blocks: GeminiPlannedBlock[];
  footLines: string[];
}

export type TextMeasurer = (text: string, font: string) => number;

const PAD_X = 28;
const PAD_TOP = 24;
const PAD_BOTTOM = 22;
const HEAD_LINE_H = 18;
const ROW_LINE_H = 18;
const ROW_PAD_Y = 10;
const MIN_ROW_H = 38;
const GROUP_LINE_H = 16;
const FOOT_LINE_H = 16;
const MIN_TOTAL_WIDTH = 760;

function formatExportDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function evalRowWinners(
  cells: readonly Omit<GeminiCellData, "win">[],
  weighted: boolean,
  focusSlug: string | null,
): GeminiCellData[] {
  if (!weighted) {
    return cells.map((cell) => ({ ...cell, win: null }));
  }

  const valid = cells.filter(
    (cell) => !cell.skipped && cell.raw != null && Number.isFinite(cell.raw) && cell.raw >= 0 && cell.text !== "—",
  );
  if (valid.length < 2) {
    return cells.map((cell) => ({ ...cell, win: null }));
  }

  const maxRaw = Math.max(...valid.map((cell) => cell.raw as number));
  return cells.map((cell) => {
    if (
      cell.skipped ||
      cell.raw == null ||
      !Number.isFinite(cell.raw) ||
      cell.raw < 0 ||
      cell.text === "—" ||
      cell.raw !== maxRaw
    ) {
      return { ...cell, win: null };
    }
    if (focusSlug) {
      return { ...cell, win: cell.slug === focusSlug ? "focus" : "competitor" };
    }
    return { ...cell, win: "accent" };
  });
}

/**
 * Builds the structured blocks, display strings, winner markers, and weight-free
 * footnote for a Gemini-style benchmark table export.
 */
export function buildGeminiExportData(
  rankings: Rankings,
  options: GeminiExportOptions,
  now: Date = new Date(),
): GeminiExportData {
  const bySlug = new Map(rankings.models.map((model) => [model.slug, model]));
  const models: RankingModel[] = [];
  for (const slug of options.selectedSlugs) {
    const found = bySlug.get(slug);
    if (found) models.push(found);
  }
  if (models.length === 0) {
    throw new Error("请至少选择 1 个模型");
  }

  const activeFocus =
    options.focusSlug && models.some((model) => model.slug === options.focusSlug)
      ? options.focusSlug
      : null;

  const displays = boardDisplays(rankings.dimensions, rankings.models);
  const skipLookup = new Map(models.map((model) => [model.slug, skipSet(model.skips)]));
  const columnPlan = boardColumns(rankings.dimensions);
  const hasGroups = columnPlan.groups.length > 0;

  const compositeLabel = displayScoreLabel(options.display, "综合分", "综合强度", "综合占比");
  const compositeCells = evalRowWinners(
    models.map((model) => {
      const raw = model.score != null && Number.isFinite(model.score) ? model.score : null;
      return {
        slug: model.slug,
        raw,
        text: formatDisplayScore(raw, options.display, displays.compositeRange, displays.compositeMax, formatScore),
        skipped: false,
      };
    }),
    rankings.totalWeight > 0,
    activeFocus,
  );

  const blocks: GeminiBlockData[] = [
    {
      groupLabel: "综合指标",
      rows: [
        {
          label: compositeLabel,
          badge: hasGroups ? "" : "综合指标",
          zeroWeight: false,
          cells: compositeCells,
        },
      ],
    },
  ];

  const mapDimRow = (dimension: RankingDimension): GeminiRowData => {
    const dimDisplay = displays.dimensions.get(dimension.id);
    const zeroWeight = dimension.weight <= 0;
    return {
      label: dimension.name,
      badge: zeroWeight ? "不计分" : "",
      zeroWeight,
      cells: evalRowWinners(
        models.map((model) => {
          if (skipLookup.get(model.slug)?.has(dimension.id)) {
            return { slug: model.slug, raw: null, text: "Skip", skipped: true };
          }
          const val = model.scores[String(dimension.id)];
          const raw = val != null && Number.isFinite(val) ? val : null;
          return {
            slug: model.slug,
            raw,
            text: formatDisplayScore(raw, options.display, dimDisplay?.range, dimDisplay?.max, formatDimension),
            skipped: false,
          };
        }),
        !zeroWeight,
        activeFocus,
      ),
    };
  };

  let pendingUngrouped: GeminiRowData[] = [];
  const flushUngrouped = () => {
    if (pendingUngrouped.length === 0) return;
    blocks.push({ groupLabel: "", rows: pendingUngrouped });
    pendingUngrouped = [];
  };

  for (const column of columnPlan.columns) {
    if (column.kind === "dimension") {
      pendingUngrouped.push(mapDimRow(column.dimension));
    } else {
      flushUngrouped();
      blocks.push({
        groupLabel: column.group.name,
        rows: column.group.dimensions.map(mapDimRow),
      });
    }
  }
  flushUngrouped();

  const exportDate = formatExportDate(now);
  const editionName = rankings.edition?.name?.trim() || "当前榜单";
  const modeDesc = displayScoreLabel(options.display, "实际分", "相对强度", "最高分占比");
  const footnote = `${editionName} · 口径：${modeDesc} · ${formatEditionPolicySummary(rankings.edition)} · 导出时间 ${exportDate}`;

  return {
    models,
    focusSlug: activeFocus,
    hasGroups,
    blocks,
    footnote,
    exportDate,
  };
}

/**
 * Wraps labels along spaces, hyphens, slashes, and individual CJK characters,
 * falling back to per-character breaks for oversized unbreakable tokens without truncation.
 */
export function wrapTextLines(
  text: string,
  maxWidth: number,
  font: string,
  measure: TextMeasurer,
): string[] {
  if (!text) return [""];
  if (maxWidth <= 0) return [text];
  if (measure(text, font) <= maxWidth) return [text];

  const tokens: string[] = [];
  let buf = "";
  const flush = () => {
    if (buf) {
      tokens.push(buf);
      buf = "";
    }
  };

  for (const ch of Array.from(text)) {
    if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(ch)) {
      flush();
      tokens.push(ch);
    } else if (ch === " " || ch === "-" || ch === "/") {
      buf += ch;
      flush();
    } else {
      buf += ch;
    }
  }
  flush();

  const lines: string[] = [];
  let current = "";
  for (const token of tokens) {
    const next = current ? `${current}${token}` : token.trimStart();
    if (measure(next, font) <= maxWidth) {
      current = next;
      continue;
    }
    if (current) {
      lines.push(current.trimEnd());
      current = "";
    }
    const trimmed = token.trimStart();
    if (measure(trimmed, font) <= maxWidth) {
      current = trimmed;
      continue;
    }

    let chunk = "";
    for (const ch of Array.from(trimmed)) {
      if (measure(chunk + ch, font) > maxWidth && chunk) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    current = chunk;
  }

  if (current) lines.push(current.trimEnd());
  return lines.length > 0 ? lines : [text];
}

/** Computes exact logical column geometry and wrapped line heights before painting. */
export function planGeminiExportLayout(
  data: GeminiExportData,
  palette: GeminiPaletteTokens,
  measure: TextMeasurer,
): GeminiExportLayout {
  const groupFont = `500 12px ${palette.sans}`;
  const modelHeadFont = `600 13.5px ${palette.sans}`;
  const metricFont = `500 13px ${palette.sans}`;
  const zeroMetricFont = `400 13px ${palette.sans}`;
  const badgeFont = `500 10.5px ${palette.sans}`;
  const footnoteFont = `400 11px ${palette.sans}`;

  const groupColWidth = data.hasGroups ? 124 : 0;
  const metricColWidth = data.hasGroups ? 248 : 292;
  const baseTableW = groupColWidth + metricColWidth + data.models.length * 144;
  const targetTableW = Math.max(baseTableW, MIN_TOTAL_WIDTH - PAD_X * 2);
  const modelColWidth = Math.floor((targetTableW - groupColWidth - metricColWidth) / data.models.length);
  const tableW = groupColWidth + metricColWidth + modelColWidth * data.models.length;
  const width = tableW + PAD_X * 2;

  const groupX = PAD_X;
  const metricX = PAD_X + groupColWidth;
  const modelXs = data.models.map((_, index) => metricX + metricColWidth + index * modelColWidth);

  const headPadX = 12;
  const modelNameLines = data.models.map((model) =>
    wrapTextLines(model.name, modelColWidth - headPadX * 2, modelHeadFont, measure),
  );
  const maxHeadLines = Math.max(1, ...modelNameLines.map((lines) => lines.length));
  const headerH = Math.max(46, maxHeadLines * HEAD_LINE_H + 20);

  const plannedBlocks: GeminiPlannedBlock[] = data.blocks.map((block) => {
    const groupLines =
      data.hasGroups && block.groupLabel
        ? wrapTextLines(block.groupLabel, groupColWidth - 18, groupFont, measure)
        : [];

    const plannedRows: GeminiPlannedRow[] = block.rows.map((row) => {
      const badgeW = row.badge ? Math.ceil(measure(row.badge, badgeFont)) + 16 : 0;
      const availW = metricColWidth - (data.hasGroups ? 14 : 6) - 14 - (badgeW > 0 ? badgeW + 10 : 0);
      const lines = wrapTextLines(row.label, availW, row.zeroWeight ? zeroMetricFont : metricFont, measure);
      const height = Math.max(MIN_ROW_H, lines.length * ROW_LINE_H + ROW_PAD_Y * 2);
      return { ...row, lines, badgeW, height };
    });

    const rowsTotalH = plannedRows.reduce((sum, row) => sum + row.height, 0);
    const groupMinH = groupLines.length > 0 ? groupLines.length * GROUP_LINE_H + 22 : 0;
    if (groupMinH > rowsTotalH && plannedRows.length > 0) {
      plannedRows[plannedRows.length - 1].height += groupMinH - rowsTotalH;
    }

    return {
      groupLines,
      rows: plannedRows,
      height: plannedRows.reduce((sum, row) => sum + row.height, 0),
    };
  });

  const bodyH = plannedBlocks.reduce((sum, block) => sum + block.height, 0);
  const tableTopY = PAD_TOP;
  const headerBottomY = tableTopY + headerH;
  const tableBottomY = headerBottomY + bodyH;
  const footLines = wrapTextLines(data.footnote, tableW, footnoteFont, measure);
  const height = tableBottomY + 14 + footLines.length * FOOT_LINE_H + PAD_BOTTOM;

  return {
    width,
    height,
    padX: PAD_X,
    padTop: PAD_TOP,
    padBottom: PAD_BOTTOM,
    tableW,
    groupColWidth,
    metricColWidth,
    modelColWidth,
    groupX,
    metricX,
    modelXs,
    modelNameLines,
    headLineH: HEAD_LINE_H,
    headerH,
    rowLineH: ROW_LINE_H,
    groupLineH: GROUP_LINE_H,
    footLineH: FOOT_LINE_H,
    tableTopY,
    headerBottomY,
    tableBottomY,
    blocks: plannedBlocks,
    footLines,
  };
}

function strokeHorizontalRule(
  ctx: CanvasRenderingContext2D,
  x1: number,
  x2: number,
  y: number,
  color: string,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
}

/**
 * Renders the benchmark comparison PNG at 2x resolution in four explicit passes
 * so horizontal dividers always stay sharp over winner cell backgrounds and the
 * focus column frame renders cleanly on top.
 */
export function renderGeminiExportCanvas(
  canvas: HTMLCanvasElement,
  rankings: Rankings,
  options: GeminiExportOptions,
  now: Date = new Date(),
): { data: GeminiExportData; layout: GeminiExportLayout } {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持图片导出画布");

  const pal = GEMINI_PALETTES[options.palette];
  const measure: TextMeasurer = (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };

  const data = buildGeminiExportData(rankings, options, now);
  const layout = planGeminiExportLayout(data, pal, measure);

  canvas.width = layout.width * EXPORT_DENSITY;
  canvas.height = layout.height * EXPORT_DENSITY;
  canvas.style.width = `${layout.width}px`;
  canvas.style.height = `${layout.height}px`;
  ctx.setTransform(EXPORT_DENSITY, 0, 0, EXPORT_DENSITY, 0, 0);

  // Pass 1: Background and winner cell backgrounds (drawn before horizontal rules).
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, layout.width, layout.height);

  let rowY = layout.headerBottomY;
  for (const block of layout.blocks) {
    for (const row of block.rows) {
      row.cells.forEach((cell, colIndex) => {
        if (!cell.win) return;
        ctx.fillStyle =
          cell.win === "focus"
            ? pal.focusWinBg
            : cell.win === "competitor"
              ? pal.competitorWinBg
              : pal.noFocusWinBg;
        ctx.fillRect(layout.modelXs[colIndex], rowY, layout.modelColWidth, row.height);
      });
      rowY += row.height;
    }
  }

  // Pass 2: Header bottom line, inner row dividers, and group boundary dividers.
  const innerStartX = data.hasGroups ? layout.metricX : layout.padX;
  const tableEndX = layout.padX + layout.tableW;
  strokeHorizontalRule(ctx, innerStartX, tableEndX, layout.headerBottomY + 0.5, pal.groupRule);

  let ruleY = layout.headerBottomY;
  for (const block of layout.blocks) {
    block.rows.forEach((row, rowIndex) => {
      ruleY += row.height;
      if (rowIndex < block.rows.length - 1) {
        strokeHorizontalRule(ctx, innerStartX, tableEndX, ruleY + 0.5, pal.innerRule);
      }
    });
    strokeHorizontalRule(ctx, layout.padX, tableEndX, ruleY + 0.5, pal.groupRule);
  }

  // Pass 3: Header titles, group labels, metric labels/badges, cell scores, and footnote.
  const groupFont = `500 12px ${pal.sans}`;
  const metricHeadFont = `500 12px ${pal.sans}`;
  const modelHeadFont = `600 13.5px ${pal.sans}`;
  const metricFont = `500 13px ${pal.sans}`;
  const zeroMetricFont = `400 13px ${pal.sans}`;
  const badgeFont = `500 10.5px ${pal.sans}`;
  const footnoteFont = `400 11px ${pal.sans}`;

  ctx.fillStyle = pal.inkMuted;
  ctx.font = metricHeadFont;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("指标", layout.metricX + (data.hasGroups ? 14 : 4), layout.tableTopY + layout.headerH / 2);

  ctx.textAlign = "center";
  data.models.forEach((_, idx) => {
    const lines = layout.modelNameLines[idx];
    const centerX = layout.modelXs[idx] + layout.modelColWidth / 2;
    const totalTextH = lines.length * layout.headLineH;
    const startY = layout.tableTopY + (layout.headerH - totalTextH) / 2 + layout.headLineH / 2;
    ctx.fillStyle = pal.ink;
    ctx.font = modelHeadFont;
    lines.forEach((line, lineIdx) => {
      ctx.fillText(line, centerX, startY + lineIdx * layout.headLineH);
    });
  });
  ctx.textAlign = "left";

  let textY = layout.headerBottomY;
  for (const block of layout.blocks) {
    const blockTopY = textY;
    if (data.hasGroups && block.groupLines.length > 0) {
      ctx.fillStyle = pal.inkMuted;
      ctx.font = groupFont;
      ctx.textBaseline = "top";
      block.groupLines.forEach((line, lineIdx) => {
        ctx.fillText(line, layout.groupX + 4, blockTopY + 11 + lineIdx * layout.groupLineH);
      });
    }

    for (const row of block.rows) {
      const currentRowY = textY;
      ctx.fillStyle = row.zeroWeight ? pal.inkMuted : pal.inkMetric;
      ctx.font = row.zeroWeight ? zeroMetricFont : metricFont;
      ctx.textBaseline = "middle";
      const textBlockH = row.lines.length * layout.rowLineH;
      const firstLineY = currentRowY + (row.height - textBlockH) / 2 + layout.rowLineH / 2;
      const labelLeft = layout.metricX + (data.hasGroups ? 14 : 4);
      row.lines.forEach((line, lineIdx) => {
        ctx.fillText(line, labelLeft, firstLineY + lineIdx * layout.rowLineH);
      });

      if (row.badge) {
        ctx.font = badgeFont;
        const textWidth = measure(row.badge, badgeFont);
        const pillW = textWidth + 10;
        const pillH = 18;
        const pillX = layout.metricX + layout.metricColWidth - 14 - pillW;
        const pillY = currentRowY + (row.height - pillH) / 2;
        if (row.zeroWeight) {
          ctx.strokeStyle = pal.badgeBorder;
          ctx.lineWidth = 1;
          ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);
        }
        ctx.fillStyle = pal.inkMuted;
        ctx.textAlign = "center";
        ctx.fillText(row.badge, pillX + pillW / 2, currentRowY + row.height / 2 + 0.5);
        ctx.textAlign = "left";
      }

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      row.cells.forEach((cell, colIndex) => {
        const cx = layout.modelXs[colIndex] + layout.modelColWidth / 2;
        const cy = currentRowY + row.height / 2;
        if (cell.skipped) {
          ctx.fillStyle = pal.inkMuted;
          ctx.font = `500 11.5px ${pal.mono}`;
        } else if (cell.text === "—") {
          ctx.fillStyle = pal.inkMuted;
          ctx.font = `400 13px ${pal.numFont}`;
        } else if (cell.win) {
          ctx.fillStyle = pal.inkStrong;
          ctx.font = `700 13.5px ${pal.numFont}`;
        } else {
          ctx.fillStyle = row.zeroWeight ? pal.inkMuted : pal.ink;
          ctx.font = `400 13.5px ${pal.numFont}`;
        }
        ctx.fillText(cell.text, cx, cy);
      });
      ctx.textAlign = "left";

      textY += row.height;
    }
  }

  ctx.fillStyle = pal.inkMuted;
  ctx.font = footnoteFont;
  ctx.textBaseline = "top";
  layout.footLines.forEach((line, idx) => {
    ctx.fillText(line, layout.padX, layout.tableBottomY + 14 + idx * layout.footLineH);
  });

  // Pass 4: Focus column 1.5px zero-radius frame painted last on top.
  if (data.focusSlug) {
    const focusIndex = data.models.findIndex((model) => model.slug === data.focusSlug);
    if (focusIndex >= 0) {
      ctx.strokeStyle = pal.focusBorder;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        layout.modelXs[focusIndex] + 0.75,
        layout.tableTopY + 0.75,
        layout.modelColWidth - 1.5,
        layout.tableBottomY - layout.tableTopY - 0.5,
      );
    }
  }

  return { data, layout };
}

/** Generates and downloads a 2x PNG Gemini-style benchmark comparison chart. */
export async function downloadGeminiRankingsImage(
  rankings: Rankings,
  options: GeminiExportOptions,
  now: Date = new Date(),
): Promise<void> {
  const canvas = document.createElement("canvas");
  const { data } = renderGeminiExportCanvas(canvas, rankings, options, now);
  const slug = rankings.edition?.slug?.trim() || "board";
  await downloadCanvasAsPng(canvas, `llm-rank-${slug}-gemini-${data.exportDate}.png`);
}
