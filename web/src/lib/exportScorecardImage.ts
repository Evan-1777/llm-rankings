import type { RankingDimension, RankingModel, Rankings } from "../api/types";
import {
  boardColumns,
  formatDimension,
  formatScore,
  skipSet,
} from "../domain/ranking.ts";
import {
  createExportCanvas,
  downloadCanvasAsPng,
  EXPORT_DENSITY,
  EXPORT_TOKENS,
  formatExportDate,
  paintPaperGround,
  strokeHorizontalRule,
  wrapTextLines,
  type TextMeasurer,
} from "./exportCanvas.ts";
import {
  boardDisplays,
  displayScoreLabel,
  formatDisplayScore,
  type ScoreDisplayMode,
} from "./scoreEmphasis.ts";

export type ScorecardExportPalette = "google" | "project";

type ScorecardWinKind = "focus" | "competitor" | "accent" | null;

interface ScorecardPaletteTokens {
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
  focusWinInk: string;
  competitorWinBg: string;
  noFocusWinBg: string;
  badgeBorder: string;
  sans: string;
  numFont: string;
  mono: string;
}

const GOOGLE_MONO =
  '"SFMono-Regular", "Cascadia Mono", "Roboto Mono", "Liberation Mono", Menlo, monospace';

export const SCORECARD_PALETTES: Record<ScorecardExportPalette, ScorecardPaletteTokens> = {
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
    focusWinInk: "#111317",
    competitorWinBg: "#E4E7EB",
    noFocusWinBg: "#99D1FF",
    badgeBorder: "#DADCE0",
    sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    numFont:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    mono: GOOGLE_MONO,
  },
  project: {
    label: "当前项目配色",
    bg: EXPORT_TOKENS.paper,
    ink: EXPORT_TOKENS.ink,
    inkStrong: EXPORT_TOKENS.ink,
    inkMetric: EXPORT_TOKENS.ink2,
    inkMuted: EXPORT_TOKENS.ink3,
    innerRule: EXPORT_TOKENS.ruleFaint,
    groupRule: EXPORT_TOKENS.ruleMuted,
    focusBorder: EXPORT_TOKENS.scoreHighRule,
    focusWinBg: EXPORT_TOKENS.winFocusBg,
    focusWinInk: EXPORT_TOKENS.winFocusInk,
    competitorWinBg: EXPORT_TOKENS.winCompetitorBg,
    noFocusWinBg: EXPORT_TOKENS.winFocusBg,
    badgeBorder: EXPORT_TOKENS.ruleStrong,
    sans: EXPORT_TOKENS.sans,
    numFont: EXPORT_TOKENS.num,
    mono: EXPORT_TOKENS.mono,
  },
};

export interface ScorecardExportOptions {
  selectedSlugs: readonly string[];
  focusSlug: string | null;
  palette: ScorecardExportPalette;
  display: ScoreDisplayMode;
}

interface ScorecardCellData {
  slug: string;
  raw: number | null;
  text: string;
  skipped: boolean;
  win: ScorecardWinKind;
}

interface ScorecardRowData {
  label: string;
  badge: string;
  zeroWeight: boolean;
  cells: ScorecardCellData[];
}

interface ScorecardBlockData {
  groupLabel: string;
  rows: ScorecardRowData[];
}

interface ScorecardExportData {
  models: RankingModel[];
  focusSlug: string | null;
  hasGroups: boolean;
  blocks: ScorecardBlockData[];
  exportDate: string;
}

interface ScorecardPlannedRow extends ScorecardRowData {
  lines: string[];
  badgeW: number;
  height: number;
}

interface ScorecardPlannedBlock {
  groupLines: string[];
  rows: ScorecardPlannedRow[];
  height: number;
}

interface ScorecardExportLayout {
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
  tableTopY: number;
  headerBottomY: number;
  tableBottomY: number;
  blocks: ScorecardPlannedBlock[];
}

const PAD_X = 28;
const PAD_TOP = 24;
const PAD_BOTTOM = 24;
const HEAD_LINE_H = 18;
const ROW_LINE_H = 18;
const ROW_PAD_Y = 10;
const MIN_ROW_H = 38;
const GROUP_LINE_H = 16;
const MIN_TOTAL_WIDTH = 760;

function evalRowWinners(
  cells: readonly Omit<ScorecardCellData, "win">[],
  weighted: boolean,
  focusSlug: string | null,
): ScorecardCellData[] {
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
 * Builds the structured blocks, display strings, and winner markers
 * for a model scorecard comparison PNG export.
 */
export function buildScorecardExportData(
  rankings: Rankings,
  options: ScorecardExportOptions,
  now: Date = new Date(),
): ScorecardExportData {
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

  const blocks: ScorecardBlockData[] = [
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

  const mapDimRow = (dimension: RankingDimension): ScorecardRowData => {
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

  let pendingUngrouped: ScorecardRowData[] = [];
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

  return {
    models,
    focusSlug: activeFocus,
    hasGroups,
    blocks,
    exportDate,
  };
}

/** Computes exact logical column geometry and wrapped line heights before painting. */
function planScorecardExportLayout(
  data: ScorecardExportData,
  paletteKey: ScorecardExportPalette,
  measure: TextMeasurer,
): ScorecardExportLayout {
  const palette = SCORECARD_PALETTES[paletteKey];
  const isProject = paletteKey === "project";
  const groupFont = `500 12px ${palette.sans}`;
  const modelHeadFont = `600 13.5px ${palette.sans}`;
  const metricFont = `500 13px ${palette.sans}`;
  const zeroMetricFont = `400 13px ${palette.sans}`;
  const badgeFont = `500 10.5px ${palette.sans}`;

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

  const plannedBlocks: ScorecardPlannedBlock[] = data.blocks.map((block, blockIndex) => {
    const groupLines =
      data.hasGroups && block.groupLabel
        ? wrapTextLines(block.groupLabel, groupColWidth - 18, groupFont, measure)
        : [];

    const plannedRows: ScorecardPlannedRow[] = block.rows.map((row) => {
      const effectiveBadge = isProject && !data.hasGroups && blockIndex === 0 ? "" : row.badge;
      const badgeW = effectiveBadge ? Math.ceil(measure(effectiveBadge, badgeFont)) + 16 : 0;
      const availW = metricColWidth - (data.hasGroups ? 14 : 6) - 14 - (badgeW > 0 ? badgeW + 10 : 0);
      const lines = wrapTextLines(row.label, availW, row.zeroWeight ? zeroMetricFont : metricFont, measure);
      const height = Math.max(MIN_ROW_H, lines.length * ROW_LINE_H + ROW_PAD_Y * 2);
      return { ...row, badge: effectiveBadge, lines, badgeW, height };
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
  const height = tableBottomY + PAD_BOTTOM;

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
    tableTopY,
    headerBottomY,
    tableBottomY,
    blocks: plannedBlocks,
  };
}

/**
 * Renders the model scorecard comparison PNG at 2x resolution in four explicit passes
 * so horizontal dividers always stay sharp over winner cell backgrounds and the
 * focus column frame renders cleanly on top.
 */
export function renderScorecardExportCanvas(
  canvas: HTMLCanvasElement,
  rankings: Rankings,
  options: ScorecardExportOptions,
  now: Date = new Date(),
): { data: ScorecardExportData; layout: ScorecardExportLayout } {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持图片导出画布");

  const pal = SCORECARD_PALETTES[options.palette];
  const isProject = options.palette === "project";
  const measure: TextMeasurer = (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };

  const data = buildScorecardExportData(rankings, options, now);
  const layout = planScorecardExportLayout(data, options.palette, measure);

  canvas.width = layout.width * EXPORT_DENSITY;
  canvas.height = layout.height * EXPORT_DENSITY;
  canvas.style.width = `${layout.width}px`;
  canvas.style.height = `${layout.height}px`;
  ctx.setTransform(EXPORT_DENSITY, 0, 0, EXPORT_DENSITY, 0, 0);

  // Pass 1: Background and winner cell backgrounds (drawn before horizontal rules).
  if (isProject) {
    paintPaperGround(ctx, layout.width, layout.height);
  } else {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, layout.width, layout.height);
  }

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

  // Pass 3: Header titles, group labels, metric labels/badges, and cell scores.
  const groupFont = `500 12px ${pal.sans}`;
  const metricHeadFont = `500 12px ${pal.sans}`;
  const modelHeadFont = `600 13.5px ${pal.sans}`;
  const metricFont = `500 13px ${pal.sans}`;
  const zeroMetricFont = `400 13px ${pal.sans}`;
  const badgeFont = `500 10.5px ${pal.sans}`;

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
          ctx.fillStyle = cell.win === "focus" || cell.win === "accent" ? pal.focusWinInk : pal.inkStrong;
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

/** Generates and downloads a 2x PNG model scorecard comparison chart. */
export async function downloadScorecardRankingsImage(
  rankings: Rankings,
  options: ScorecardExportOptions,
  now: Date = new Date(),
): Promise<void> {
  const canvas = createExportCanvas();
  const { data } = renderScorecardExportCanvas(canvas, rankings, options, now);
  const slug = rankings.edition?.slug?.trim() || "board";
  await downloadCanvasAsPng(canvas, `llm-rank-${slug}-scorecard-${data.exportDate}.png`);
}
