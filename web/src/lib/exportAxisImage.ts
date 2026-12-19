import type { Rankings } from "../api/types";
import {
  pickAxisTicks,
  scoreToPixelX,
  splitAxisChipName,
} from "../domain/axisLayout.ts";
import {
  buildAxisModelExportData,
  type AxisModelExportData,
  type AxisModelSlice,
} from "../domain/rankingsAxis.ts";
import {
  compactPolicyTags,
  createExportCanvas,
  defaultMeasureText,
  downloadCanvasAsPng,
  drawEditorialMeta,
  EXPORT_DENSITY,
  EXPORT_TOKENS,
  fillRoundedRect,
  formatExportDate,
  paintPaperGround,
  strokeHorizontalRule,
  strokeRoundedRect,
  truncateText,
  wrapBalancedLines,
  type TextMeasurer,
} from "./exportCanvas.ts";
import type { ExportDisplay } from "./exportImage.ts";
import { boardDisplays, displayScoreLabel } from "./scoreEmphasis.ts";

const CANVAS_WIDTH = 1080;
const PAD = 44;
const CONTENT_W = CANVAS_WIDTH - PAD * 2;
const LEFT_RAIL_W = 196;
const RIGHT_RAIL_W = 122;
const TRACK_COL_X = PAD + LEFT_RAIL_W;
const TRACK_COL_W = CONTENT_W - LEFT_RAIL_W - RIGHT_RAIL_W;
const TRACK_PAD_X = 48;
const TRACK_MIN_X = TRACK_COL_X + TRACK_PAD_X;
const TRACK_MAX_X = TRACK_COL_X + TRACK_COL_W - TRACK_PAD_X;
const TRACK_EDGE_CLAMP = 10;

const MASTHEAD_BOTTOM_Y = 104;
const FOOTER_H = 44;
const TIE_CLUSTER_PX = 6;
const TARGET_PILL_H = 20;
const LABEL_SLOT_H = 16;
const BASE_ROW_BOTTOM = 38;
const BASE_ROW_TOP_PAD = 18;

const COMPOSITE_TITLE_FONT = `600 15.5px ${EXPORT_TOKENS.serif}`;
const DIMENSION_TITLE_FONT = `500 13.5px ${EXPORT_TOKENS.sans}`;
const NEIGHBOR_NAME_FONT = `400 10.5px ${EXPORT_TOKENS.sans}`;
const NEIGHBOR_SCORE_FONT = `500 10.5px ${EXPORT_TOKENS.num}`;
const TIE_FONT = `400 10px ${EXPORT_TOKENS.sans}`;
const TARGET_SCORE_FONT = `600 11px ${EXPORT_TOKENS.num}`;

interface MarkerCluster {
  x: number;
  isTargetCluster: boolean;
  targetSlug: string | null;
  neighborSlugs: string[];
  scoreLabel: string;
}

interface PlacedLabel {
  left: number;
  right: number;
  top: number;
  height: number;
  slot: number;
  cluster: MarkerCluster;
  kind: "target-pill" | "neighbor" | "tie-list";
  lines: Array<{ name: string; score: string }>;
}

interface PlannedStripRow {
  slice: AxisModelSlice;
  y: number;
  height: number;
  trackY: number;
  clusters: MarkerCluster[];
  labels: PlacedLabel[];
  titleLines: string[];
}

interface AxisExportLayout {
  width: number;
  height: number;
  rows: PlannedStripRow[];
}

function formatAxisTick(value: number, isPercentage: boolean): string {
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return isPercentage ? `${text}%` : text;
}

function shortModelName(name: string, maxWidth: number, font: string, measure: TextMeasurer): string {
  if (measure(name, font) <= maxWidth) return name;
  const parts = splitAxisChipName(name, 7);
  if (parts.tail) {
    const headChars = Array.from(parts.head);
    let end = headChars.length;
    while (end > 0 && measure(`${headChars.slice(0, end).join("")}…${parts.tail}`, font) > maxWidth) {
      end -= 1;
    }
    if (end > 0) return `${headChars.slice(0, end).join("")}…${parts.tail}`;
  }
  return truncateText(name, maxWidth, font, measure);
}

/** Groups marks lying within a few pixels so tied models read as one calm cluster instead of box towers. */
function clusterMarkers(
  slice: AxisModelSlice,
  targetSlug: string,
): MarkerCluster[] {
  const { axis, neighborhood, localDomain } = slice;
  const points = neighborhood.windowOrder
    .map((slug) => {
      const point = axis.pointsBySlug[slug];
      const coord = axis.coordsBySlug[slug];
      if (!point || coord == null || !Number.isFinite(coord)) return null;
      const localX = scoreToPixelX(coord, localDomain.min, localDomain.max, TRACK_COL_W, TRACK_PAD_X);
      return { slug, x: TRACK_COL_X + localX, scoreLabel: point.displayLabel };
    })
    .filter((item): item is { slug: string; x: number; scoreLabel: string } => item != null)
    .sort((a, b) => a.x - b.x || (a.slug === targetSlug ? 1 : -1));

  const clusters: MarkerCluster[] = [];
  for (const item of points) {
    const prev = clusters[clusters.length - 1];
    if (prev && Math.abs(item.x - prev.x) <= TIE_CLUSTER_PX) {
      if (item.slug === targetSlug) {
        prev.isTargetCluster = true;
        prev.targetSlug = item.slug;
        prev.scoreLabel = item.scoreLabel;
      } else {
        prev.neighborSlugs.push(item.slug);
      }
      prev.x = (prev.x + item.x) / 2;
      continue;
    }
    clusters.push({
      x: item.x,
      isTargetCluster: item.slug === targetSlug,
      targetSlug: item.slug === targetSlug ? item.slug : null,
      neighborSlugs: item.slug === targetSlug ? [] : [item.slug],
      scoreLabel: item.scoreLabel,
    });
  }
  return clusters;
}

function clampBoxLeft(centerX: number, width: number): number {
  const minLeft = TRACK_COL_X + TRACK_EDGE_CLAMP;
  const maxLeft = TRACK_COL_X + TRACK_COL_W - TRACK_EDGE_CLAMP - width;
  return Math.max(minLeft, Math.min(maxLeft, centerX - width / 2));
}

function overlaps(a: { left: number; right: number; top: number; height: number }, b: { left: number; right: number; top: number; height: number }): boolean {
  const padX = 8;
  const padY = 4;
  const horiz = a.left - padX < b.right && a.right + padX > b.left;
  const vert = a.top - padY < b.top + b.height && a.top + a.height + padY > b.top;
  return horiz && vert;
}

/** Places target score pill first, then compact unboxed neighbor labels without overlapping text. */
function layoutStripLabels(
  slice: AxisModelSlice,
  clusters: MarkerCluster[],
  targetSlug: string,
  measure: TextMeasurer,
): { labels: PlacedLabel[]; topExtent: number } {
  const neighborNameFont = NEIGHBOR_NAME_FONT;
  const neighborScoreFont = NEIGHBOR_SCORE_FONT;
  const targetScoreFont = TARGET_SCORE_FONT;
  const tieFont = TIE_FONT;
  const targetDisplayLabel = slice.axis.pointsBySlug[targetSlug]?.displayLabel ?? null;

  const placed: PlacedLabel[] = [];
  const minSlotTop = (slot: number, height: number) => -14 - slot * LABEL_SLOT_H - height;

  const findCleanTop = (left: number, width: number, height: number, preferredSlot = 0): { top: number; slot: number } => {
    for (let slot = preferredSlot; slot < 8; slot += 1) {
      const top = minSlotTop(slot, height);
      const candidate = { left, right: left + width, top, height };
      if (!placed.some((other) => overlaps(candidate, other))) {
        return { top, slot };
      }
    }
    const fallbackSlot = 8;
    return { top: minSlotTop(fallbackSlot, height), slot: fallbackSlot };
  };

  // Place target score pill first on the lowest, most prominent lane directly above its bullseye.
  for (const cluster of clusters) {
    if (!cluster.isTargetCluster || !cluster.targetSlug) continue;
    const width = Math.max(46, Math.ceil(measure(cluster.scoreLabel, targetScoreFont) + 16));
    const left = clampBoxLeft(cluster.x, width);
    const height = TARGET_PILL_H;
    const top = -14 - height;
    placed.push({
      left,
      right: left + width,
      top,
      height,
      slot: 0,
      cluster,
      kind: "target-pill",
      lines: [{ name: "", score: cluster.scoreLabel }],
    });
  }

  // Place neighbor labels (single unboxed mark or grouped tie list).
  const orderedNeighbors = clusters.filter((c) => c.neighborSlugs.length > 0);
  for (const cluster of orderedNeighbors) {
    if (cluster.neighborSlugs.length === 1) {
      const slug = cluster.neighborSlugs[0];
      const point = slice.axis.pointsBySlug[slug];
      if (!point) continue;
      const name = shortModelName(point.name, 108, neighborNameFont, measure);
      const score = point.displayLabel;
      const width = Math.ceil(measure(name, neighborNameFont) + 6 + measure(score, neighborScoreFont));
      const left = clampBoxLeft(cluster.x, width);
      const height = 14;
      const pos = findCleanTop(left, width, height, 0);
      placed.push({
        left,
        right: left + width,
        top: pos.top,
        height,
        slot: pos.slot,
        cluster,
        kind: "neighbor",
        lines: [{ name, score }],
      });
    } else {
      // Plain stacked unboxed neighbor lines — shared position already communicates the tie.
      const lines = cluster.neighborSlugs.slice(0, 4).map((slug) => {
        const point = slice.axis.pointsBySlug[slug];
        const label = point?.displayLabel ?? "";
        return {
          name: shortModelName(point?.name ?? slug, 118, tieFont, measure),
          // Only drop a clustered score when it is identical to the target's label.
          score: cluster.isTargetCluster && label === targetDisplayLabel ? "" : label,
        };
      });
      const extraCount = cluster.neighborSlugs.length - lines.length;
      if (extraCount > 0) {
        lines.push({ name: `+${extraCount}`, score: "" });
      }
      const maxLineW = Math.max(
        ...lines.map((line) =>
          measure(line.name, tieFont) + (line.score ? 6 + measure(line.score, neighborScoreFont) : 0),
        ),
      );
      const width = Math.ceil(maxLineW);
      const height = lines.length * 13.5;
      const left = clampBoxLeft(cluster.x, width);
      const pos = findCleanTop(left, width, height, cluster.isTargetCluster ? 2 : 0);
      placed.push({
        left,
        right: left + width,
        top: pos.top,
        height,
        slot: pos.slot,
        cluster,
        kind: "tie-list",
        lines,
      });
    }
  }

  let minTop = -44;
  for (const label of placed) {
    if (label.top < minTop) minTop = label.top;
  }
  return { labels: placed, topExtent: Math.abs(minTop) };
}

/**
 * Plans the unified single-column parallel strip-ruler folio so every dimension aligns
 * vertically across identical left/right rails with zero disjointed mini-card chrome.
 */
function planAxisExportLayout(
  exportData: AxisModelExportData,
  measure: TextMeasurer = defaultMeasureText,
): AxisExportLayout {
  const rows: PlannedStripRow[] = [];
  let y = MASTHEAD_BOTTOM_Y;

  for (const slice of exportData.slices) {
    const isComposite = slice.axis.kind === "composite";
    const titleFont = isComposite ? COMPOSITE_TITLE_FONT : DIMENSION_TITLE_FONT;
    const titleLines = wrapBalancedLines(slice.axis.title, LEFT_RAIL_W - 24, titleFont, measure).slice(0, 2);

    if (slice.neighborhood.windowOrder.length === 0) {
      const height = isComposite ? 92 : 76;
      rows.push({ slice, y, height, trackY: y + height / 2, clusters: [], labels: [], titleLines });
      y += height;
      continue;
    }

    const clusters = clusterMarkers(slice, exportData.targetModel.slug);
    const { labels, topExtent } = layoutStripLabels(slice, clusters, exportData.targetModel.slug, measure);
    const minTopSpace = isComposite ? 56 : 48;
    const trackOffsetFromTop = Math.max(minTopSpace, BASE_ROW_TOP_PAD + topExtent);
    const height = trackOffsetFromTop + (isComposite ? BASE_ROW_BOTTOM + 6 : BASE_ROW_BOTTOM);
    rows.push({
      slice,
      y,
      height,
      trackY: y + trackOffsetFromTop,
      clusters,
      labels,
      titleLines,
    });
    y += height;
  }

  return {
    width: CANVAS_WIDTH,
    height: y + FOOTER_H,
    rows,
  };
}

function drawBullseyeDot(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.beginPath();
  ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(173, 61, 34, 0.11)";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = EXPORT_TOKENS.surface;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
  ctx.fillStyle = EXPORT_TOKENS.signal;
  ctx.fill();
}

function drawNeighborDot(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.beginPath();
  ctx.arc(cx, cy, 3.8, 0, Math.PI * 2);
  ctx.fillStyle = EXPORT_TOKENS.surface;
  ctx.fill();
  ctx.strokeStyle = "#7a7368";
  ctx.lineWidth = 1.25;
  ctx.stroke();
}

function drawMasthead(
  ctx: CanvasRenderingContext2D,
  exportData: AxisModelExportData,
  rankings: Rankings,
  display: ExportDisplay,
  measure: TextMeasurer,
): void {
  const { summary } = exportData;
  const { model } = summary;
  const left = PAD;
  const right = CANVAS_WIDTH - PAD;

  // Minimal two-line masthead: title + plain rank/score on line 1, meta + dot key on line 2.
  const titleY = 58;
  const metaY = 84;
  const labelFont = `400 12px ${EXPORT_TOKENS.sans}`;
  const valueFont = `600 16px ${EXPORT_TOKENS.num}`;

  const compLabel = displayScoreLabel(display, "综合分", "综合强度", "综合占比");
  const compVal = summary.compositeDisplay;
  const rankVal = model.rank == null ? "—" : `${model.rank}/${summary.totalModels}`;

  const compLabelW = measure(compLabel, labelFont);
  const compValW = measure(compVal, valueFont);
  const rankLabelW = measure("排名", labelFont);
  const rankValW = measure(rankVal, valueFont);
  const inlineGap = 6;
  const groupGap = 24;
  const statsTotalW = rankLabelW + inlineGap + rankValW + groupGap + compLabelW + inlineGap + compValW;
  const nameMaxW = Math.max(220, CONTENT_W - statsTotalW - 28);

  let nameSize = 28;
  let nameFont = `600 ${nameSize}px ${EXPORT_TOKENS.serif}`;
  if (measure(model.name, nameFont) > nameMaxW) {
    nameSize = 24;
    nameFont = `600 ${nameSize}px ${EXPORT_TOKENS.serif}`;
  }
  if (measure(model.name, nameFont) > nameMaxW) {
    nameSize = 20;
    nameFont = `600 ${nameSize}px ${EXPORT_TOKENS.serif}`;
  }
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.font = nameFont;
  ctx.fillText(truncateText(model.name, nameMaxW, nameFont, measure), left, titleY);

  // Right-aligned plain inline summary on the title baseline.
  const compValX = right - compValW;
  const compLabelX = compValX - inlineGap - compLabelW;
  const rankValX = compLabelX - groupGap - rankValW;
  const rankLabelX = rankValX - inlineGap - rankLabelW;

  ctx.font = labelFont;
  ctx.fillStyle = EXPORT_TOKENS.ink3;
  ctx.fillText("排名", rankLabelX, titleY);
  ctx.fillText(compLabel, compLabelX, titleY);
  ctx.font = valueFont;
  ctx.fillStyle = EXPORT_TOKENS.ink;
  ctx.fillText(rankVal, rankValX, titleY);
  ctx.fillText(compVal, compValX, titleY);

  // Quiet inline dot key on the right of the metadata line.
  const keyFont = `400 10.5px ${EXPORT_TOKENS.sans}`;
  const keyMidY = metaY - 3.5;
  ctx.font = keyFont;
  const nbrW = measure("邻域", keyFont);
  const tgtW = measure("目标", keyFont);
  const nbrTextX = right - nbrW;
  ctx.fillStyle = EXPORT_TOKENS.ink4;
  ctx.fillText("邻域", nbrTextX, metaY);
  drawNeighborDot(ctx, nbrTextX - 10, keyMidY);

  const tgtTextX = nbrTextX - 28 - tgtW;
  ctx.fillStyle = EXPORT_TOKENS.ink3;
  ctx.fillText("目标", tgtTextX, metaY);
  ctx.beginPath();
  ctx.arc(tgtTextX - 10, keyMidY, 3, 0, Math.PI * 2);
  ctx.fillStyle = EXPORT_TOKENS.signal;
  ctx.fill();

  const legendTotalW = right - (tgtTextX - 14);
  const subParts = [
    ...(model.vendor ? [model.vendor] : []),
    rankings.edition?.name ?? "综合排行",
    ...(display.percentage ? [displayScoreLabel(display, "", "相对强度", "最高分占比")] : []),
    ...compactPolicyTags(rankings.edition),
    ...(summary.skippedCount > 0 ? [`${summary.skippedCount} 项 Skip`] : []),
  ];
  drawEditorialMeta(
    ctx,
    subParts,
    left,
    metaY,
    `11.5px ${EXPORT_TOKENS.sans}`,
    Math.max(160, CONTENT_W - legendTotalW - 24),
    measure,
    9,
  );

  strokeHorizontalRule(ctx, left, right, MASTHEAD_BOTTOM_Y, EXPORT_TOKENS.ruleStrong, 1);
}

function drawStripRow(
  ctx: CanvasRenderingContext2D,
  row: PlannedStripRow,
  targetSlug: string,
  measure: TextMeasurer,
): void {
  const { slice, y, height, trackY, clusters, labels, titleLines } = row;
  const { axis, neighborhood, localDomain } = slice;
  const isComposite = axis.kind === "composite";
  const left = PAD;
  const right = CANVAS_WIDTH - PAD;

  // Clean uniform archival cream; only the featured composite row lifts softly onto ivory.
  if (isComposite) {
    ctx.fillStyle = EXPORT_TOKENS.surface;
    ctx.fillRect(left, y, CONTENT_W, height);
  }

  // Left rail: axis title + minimal tag only when meaningful
  const titleFont = isComposite ? COMPOSITE_TITLE_FONT : DIMENSION_TITLE_FONT;
  const tagText = axis.weightZero ? "不计分" : axis.kind === "group" ? "组" : "";
  const titleLineH = 18;
  const blockH = titleLines.length * titleLineH + (tagText ? 18 : 0);
  const titleStartY = y + (height - blockH) / 2 + 13;
  ctx.font = titleFont;
  ctx.fillStyle = EXPORT_TOKENS.ink;
  titleLines.forEach((line, i) => {
    ctx.fillText(line, left + (isComposite ? 16 : 4), titleStartY + i * titleLineH);
  });
  if (tagText) {
    const tagY = titleStartY + titleLines.length * titleLineH - 8;
    const tagFont = `500 10px ${EXPORT_TOKENS.sans}`;
    ctx.font = tagFont;
    const tw = Math.ceil(measure(tagText, tagFont) + 10);
    fillRoundedRect(ctx, left + 4, tagY, tw, 16, 2.5, EXPORT_TOKENS.band);
    strokeRoundedRect(ctx, left + 4, tagY, tw, 16, 2.5, EXPORT_TOKENS.rule, 0.75);
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(tagText, left + 9, tagY + 11.5);
  }

  // Center track
  if (neighborhood.windowOrder.length === 0) {
    ctx.font = `400 12px ${EXPORT_TOKENS.sans}`;
    ctx.fillStyle = EXPORT_TOKENS.ink4;
    ctx.fillText("暂无评分", TRACK_MIN_X, trackY + 4);
  } else {
    // Whisper-light track baseline & muted neighborhood span line
    strokeHorizontalRule(ctx, TRACK_MIN_X, TRACK_MAX_X, trackY, EXPORT_TOKENS.track, 1.25);

    if (clusters.length >= 2) {
      const spanMin = clusters[0].x;
      const spanMax = clusters[clusters.length - 1].x;
      if (spanMax > spanMin) {
        fillRoundedRect(ctx, spanMin, trackY - 1.5, spanMax - spanMin, 3, 1.5, EXPORT_TOKENS.trackSpan);
      }
    }

    // Outside-window micro arrows
    const edgeFont = `500 10px ${EXPORT_TOKENS.num}`;
    ctx.font = edgeFont;
    ctx.fillStyle = EXPORT_TOKENS.ink4;
    if (neighborhood.lowerOutsideCount > 0) {
      const note = `←${neighborhood.lowerOutsideCount}`;
      ctx.fillText(note, TRACK_MIN_X - 10 - measure(note, edgeFont), trackY + 3.5);
    }
    if (neighborhood.higherOutsideCount > 0) {
      ctx.fillText(`${neighborhood.higherOutsideCount}→`, TRACK_MAX_X + 10, trackY + 3.5);
    }

    // Quiet ticks below the track line
    const ticks = pickAxisTicks(localDomain.min, localDomain.max, 5);
    const tickFont = `400 9.5px ${EXPORT_TOKENS.num}`;
    ctx.strokeStyle = EXPORT_TOKENS.rule;
    ctx.lineWidth = 1;
    for (const tick of ticks.minor) {
      const tx = TRACK_COL_X + scoreToPixelX(tick, localDomain.min, localDomain.max, TRACK_COL_W, TRACK_PAD_X);
      ctx.beginPath();
      ctx.moveTo(tx, trackY + 4);
      ctx.lineTo(tx, trackY + 7);
      ctx.stroke();
    }
    ctx.font = tickFont;
    let lastTickRight = Number.NEGATIVE_INFINITY;
    for (const tick of ticks.major) {
      const tx = TRACK_COL_X + scoreToPixelX(tick, localDomain.min, localDomain.max, TRACK_COL_W, TRACK_PAD_X);
      ctx.strokeStyle = EXPORT_TOKENS.ruleStrong;
      ctx.beginPath();
      ctx.moveTo(tx, trackY + 4);
      ctx.lineTo(tx, trackY + 9);
      ctx.stroke();

      const tLabel = formatAxisTick(tick, axis.isPercentage);
      const lw = measure(tLabel, tickFont);
      const lx = Math.max(TRACK_MIN_X - 8, Math.min(TRACK_MAX_X + 8 - lw, tx - lw / 2));
      if (lx > lastTickRight + 8) {
        ctx.fillStyle = EXPORT_TOKENS.ink4;
        ctx.fillText(tLabel, lx, trackY + 20);
        lastTickRight = lx + lw;
      }
    }

    // Z-Layer 1: whisper-thin vertical leader lines (deep charcoal for target, pale stone for neighbors).
    for (const label of labels) {
      const targetBottom = trackY + label.top + label.height;
      ctx.strokeStyle = label.kind === "target-pill" ? EXPORT_TOKENS.ink : EXPORT_TOKENS.ruleStrong;
      ctx.lineWidth = label.kind === "target-pill" ? 1.1 : 0.8;
      ctx.beginPath();
      ctx.moveTo(label.cluster.x, trackY - (label.kind === "target-pill" ? 5.5 : 4));
      ctx.lineTo(label.cluster.x, targetBottom);
      ctx.stroke();
    }

    // Z-Layer 2: hollow neighbor pearls first, subtle vermilion jewel dot on top.
    for (const cluster of clusters) {
      if (!cluster.isTargetCluster) {
        drawNeighborDot(ctx, cluster.x, trackY);
      }
    }
    for (const cluster of clusters) {
      if (cluster.isTargetCluster) {
        drawBullseyeDot(ctx, cluster.x, trackY);
      }
    }

    // Z-Layer 3: unboxed neighbor labels first, sleek charcoal target capsule pill last.
    const neighborNameFont = NEIGHBOR_NAME_FONT;
    const neighborScoreFont = NEIGHBOR_SCORE_FONT;
    const tieFont = TIE_FONT;
    const targetScoreFont = TARGET_SCORE_FONT;

    for (const label of labels) {
      const topY = trackY + label.top;
      if (label.kind === "neighbor") {
        const entry = label.lines[0];
        ctx.font = neighborNameFont;
        ctx.fillStyle = EXPORT_TOKENS.ink3;
        ctx.fillText(entry.name, label.left, topY + 11);
        const nw = measure(entry.name, neighborNameFont);
        ctx.font = neighborScoreFont;
        ctx.fillStyle = EXPORT_TOKENS.ink;
        ctx.fillText(entry.score, label.left + nw + 6, topY + 11);
      } else if (label.kind === "tie-list") {
        let ly = topY + 11;
        for (const entry of label.lines) {
          ctx.font = tieFont;
          ctx.fillStyle = EXPORT_TOKENS.ink3;
          ctx.fillText(entry.name, label.left, ly);
          if (entry.score) {
            const nw = measure(entry.name, tieFont);
            ctx.font = neighborScoreFont;
            ctx.fillStyle = EXPORT_TOKENS.ink;
            ctx.fillText(entry.score, label.left + nw + 6, ly);
          }
          ly += 13.5;
        }
      }
    }

    for (const label of labels) {
      if (label.kind !== "target-pill") continue;
      const topY = trackY + label.top;
      const width = label.right - label.left;
      fillRoundedRect(ctx, label.left, topY, width, label.height, 10, EXPORT_TOKENS.ink);
      ctx.font = targetScoreFont;
      const sw = measure(label.lines[0].score, targetScoreFont);
      ctx.fillStyle = EXPORT_TOKENS.surface;
      ctx.fillText(label.lines[0].score, label.left + (width - sw) / 2, topY + 13.5);
    }
  }

  // Right rail: poised deep-ink score + quiet italic serif rank
  const rx = right - (isComposite ? 16 : 4);
  const targetPoint = axis.pointsBySlug[targetSlug];
  if (neighborhood.targetStatus === "skipped") {
    const tag = "Skip";
    const font = `500 11px ${EXPORT_TOKENS.sans}`;
    ctx.font = font;
    const tw = measure(tag, font) + 14;
    fillRoundedRect(ctx, rx - tw, trackY - 11, tw, 20, 10, EXPORT_TOKENS.band);
    strokeRoundedRect(ctx, rx - tw, trackY - 11, tw, 20, 10, EXPORT_TOKENS.ruleStrong, 0.75);
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(tag, rx - tw + 7, trackY + 3);
    if (neighborhood.windowOrder.length > 0) {
      const hint = `前 ${neighborhood.windowOrder.length}`;
      ctx.font = `400 10px ${EXPORT_TOKENS.sans}`;
      ctx.fillStyle = EXPORT_TOKENS.ink4;
      ctx.fillText(hint, rx - measure(hint, ctx.font), trackY + 21);
    }
  } else if (neighborhood.targetStatus === "unrated") {
    ctx.font = `400 12.5px ${EXPORT_TOKENS.sans}`;
    ctx.fillStyle = EXPORT_TOKENS.ink4;
    ctx.fillText("未评分", rx - measure("未评分", ctx.font), trackY + 2);
    if (neighborhood.windowOrder.length > 0) {
      const hint = `前 ${neighborhood.windowOrder.length}`;
      ctx.font = `400 10px ${EXPORT_TOKENS.sans}`;
      ctx.fillText(hint, rx - measure(hint, ctx.font), trackY + 19);
    }
  } else if (targetPoint) {
    const scoreFont = isComposite
      ? `600 18.5px ${EXPORT_TOKENS.num}`
      : `600 15.5px ${EXPORT_TOKENS.num}`;
    ctx.font = scoreFont;
    ctx.fillStyle = EXPORT_TOKENS.ink;
    ctx.fillText(targetPoint.displayLabel, rx - measure(targetPoint.displayLabel, scoreFont), trackY + 2);
    if (neighborhood.axisRank != null) {
      const totalStr = `/${neighborhood.axisTotal}`;
      ctx.font = `400 10.5px ${EXPORT_TOKENS.sans}`;
      const totalW = measure(totalStr, ctx.font);
      ctx.fillStyle = EXPORT_TOKENS.ink4;
      ctx.fillText(totalStr, rx - totalW, trackY + 19);

      const rankStr = `#${neighborhood.axisRank}`;
      ctx.font = `italic 600 12px ${EXPORT_TOKENS.serif}`;
      ctx.fillStyle = neighborhood.axisRank === 1 ? EXPORT_TOKENS.signal : EXPORT_TOKENS.ink3;
      ctx.fillText(rankStr, rx - totalW - 2 - measure(rankStr, ctx.font), trackY + 19);
    }
  }

  // Hairline row divider
  strokeHorizontalRule(
    ctx,
    left,
    right,
    y + height,
    isComposite ? EXPORT_TOKENS.ruleStrong : EXPORT_TOKENS.rule,
    1,
  );
}

/**
 * Renders a single-model neighborhood axis snapshot as a unified single-column
 * editorial strip-ruler folio at 2x density with zero heat-map fills or chrome noise.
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
  // Always suppress heat-map tones on the single-model axis sheet.
  const exportData = buildAxisModelExportData(rankings, targetSlug, display, displays, false);
  const layout = planAxisExportLayout(exportData, measure);

  canvas.width = layout.width * EXPORT_DENSITY;
  canvas.height = layout.height * EXPORT_DENSITY;
  canvas.style.width = `${layout.width}px`;
  canvas.style.height = `${layout.height}px`;
  ctx.setTransform(EXPORT_DENSITY, 0, 0, EXPORT_DENSITY, 0, 0);

  paintPaperGround(ctx, layout.width, layout.height);
  drawMasthead(ctx, exportData, rankings, display, measure);

  for (const row of layout.rows) {
    drawStripRow(ctx, row, targetSlug, measure);
  }

  // Quiet closing footer hairline
  const footerLineY = layout.height - FOOTER_H;
  strokeHorizontalRule(ctx, PAD, CANVAS_WIDTH - PAD, footerLineY, EXPORT_TOKENS.rule, 1);
  drawEditorialMeta(
    ctx,
    [
      formatExportDate(now),
      displayScoreLabel(display, "加权平均", "相对强度", "最高分占比"),
    ],
    PAD,
    layout.height - 17,
    `11px ${EXPORT_TOKENS.sans}`,
    CONTENT_W,
    measure,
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
  const canvas = createExportCanvas();
  renderAxisExportCanvas(canvas, rankings, targetSlug, display, now);
  await downloadCanvasAsPng(
    canvas,
    `llm-rank-${rankings.edition?.slug ?? "board"}-axis-${targetSlug}-${formatExportDate(now)}.png`,
  );
}
