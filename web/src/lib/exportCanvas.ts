import type { EditionImputation } from "../api/types";
import { editionImputation, formatImputationRule } from "../domain/ranking.ts";

/** Rendered at twice the layout size so PNG exports stay sharp on retina screens. */
export const EXPORT_DENSITY = 2;

/** Warm-paper editorial design tokens aligned with web/src/styles/public.css. */
export const EXPORT_TOKENS = {
  paper: "#faf7ef",
  surface: "#fffdf7",
  band: "#f5f1e7",
  ink: "#211f1a",
  ink2: "#443f37",
  ink3: "#6b655c",
  ink4: "#8d8578",
  rule: "#e5dfd2",
  ruleStrong: "#cdc6b6",
  ruleFaint: "#e0d9cb",
  ruleMuted: "#7d766b",
  track: "#e3ddd0",
  trackSpan: "#c9c1b2",
  signal: "#ad3d22",
  vermilion: "#c95334",
  winFocusBg: "#d8e6ea",
  winFocusInk: "#173742",
  winCompetitorBg: "#eae5d9",
  scoreLow: "#cfa592",
  scoreLowRule: "#74412e",
  scoreHigh: "#88aab5",
  scoreHighRule: "#214c59",
  serif:
    '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", serif',
  sans: '"Helvetica Neue", Helvetica, Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  mono: '"SFMono-Regular", "Cascadia Mono", "Roboto Mono", "Liberation Mono", Menlo, monospace',
  num: '"Helvetica Neue", Helvetica, Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
};

/** Returns compact non-default imputation tags; empty when both policies are `exclude`. */
export function compactPolicyTags(imputation?: Partial<EditionImputation> | null): string[] {
  const policy = editionImputation(imputation);
  const tags: string[] = [];
  if (policy.skipPolicy !== "exclude") {
    tags.push(`Skip ${formatImputationRule(policy.skipPolicy, policy.skipPercent, true)}`);
  }
  if (policy.unratedPolicy !== "exclude") {
    tags.push(`未评分 ${formatImputationRule(policy.unratedPolicy, policy.unratedPercent, true)}`);
  }
  return tags;
}

export type TextMeasurer = (text: string, font: string) => number;

export function formatExportDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function defaultMeasureText(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(ch) ? 11.5 : 6.8;
  }
  return width;
}

export function truncateText(text: string, maxWidth: number, font: string, measure: TextMeasurer): string {
  if (maxWidth <= 0) return "";
  if (measure(text, font) <= maxWidth) return text;
  const chars = Array.from(text);
  let end = chars.length;
  while (end > 1 && measure(`${chars.slice(0, end).join("")}…`, font) > maxWidth) {
    end -= 1;
  }
  return end > 0 ? `${chars.slice(0, end).join("")}…` : "…";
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

/**
 * Balances a label that would otherwise wrap onto two uneven lines (e.g. a lone CJK orphan)
 * by preferring the split point with the smallest width difference that fits maxWidth.
 */
export function wrapBalancedLines(
  text: string,
  maxWidth: number,
  font: string,
  measure: TextMeasurer,
): string[] {
  const greedy = wrapTextLines(text, maxWidth, font, measure);
  if (greedy.length !== 2) return greedy;
  const chars = Array.from(text);
  let best: [string, string] | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 1; i < chars.length; i += 1) {
    const left = chars.slice(0, i).join("").trimEnd();
    const right = chars.slice(i).join("").trimStart();
    if (!left || !right) continue;
    // Prefer word/delimiter boundaries over splitting inside an ASCII word.
    const prev = chars[i - 1];
    const next = chars[i];
    const insideAsciiWord = /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next);
    if (insideAsciiWord) continue;
    const lw = measure(left, font);
    const rw = measure(right, font);
    if (lw > maxWidth || rw > maxWidth) continue;
    const diff = Math.abs(lw - rw);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = [left, right];
    }
  }
  return best ?? greedy;
}

export function strokeHorizontalRule(
  ctx: CanvasRenderingContext2D,
  x1: number,
  x2: number,
  y: number,
  color: string,
  lineWidth = 1,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  fill: string,
): void {
  ctx.fillStyle = fill;
  if (radius <= 0 || typeof ctx.quadraticCurveTo !== "function") {
    ctx.fillRect(x, y, width, height);
    return;
  }
  traceRoundedRect(ctx, x, y, width, height, radius);
  ctx.fill();
}

export function strokeRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  stroke: string,
  lineWidth = 1,
): void {
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  if (radius <= 0 || typeof ctx.quadraticCurveTo !== "function") {
    ctx.strokeRect(x, y, width, height);
    return;
  }
  traceRoundedRect(ctx, x, y, width, height, radius);
  ctx.stroke();
}

export function drawDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  half: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy - half);
  ctx.lineTo(cx + half, cy);
  ctx.lineTo(cx, cy + half);
  ctx.lineTo(cx - half, cy);
  ctx.closePath();
  ctx.fill();
}

/** Draws uppercase spaced eyebrow text without relying on non-standard canvas letterSpacing. */
export function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  tracking: number,
  measure: TextMeasurer,
  font: string,
): number {
  ctx.font = font;
  let cursor = x;
  const chars = Array.from(text);
  chars.forEach((ch, index) => {
    ctx.fillText(ch, cursor, y);
    cursor += measure(ch, font) + (index < chars.length - 1 ? tracking : 0);
  });
  return cursor - x;
}

/** Draws metadata fragments joined by quiet hairline warm-gray `/` separators. */
export function drawEditorialMeta(
  ctx: CanvasRenderingContext2D,
  parts: readonly string[],
  x: number,
  y: number,
  font: string,
  maxWidth: number,
  measure: TextMeasurer,
  gap = 10,
): number {
  ctx.font = font;
  const slashW = measure("/", font);
  let cursor = x;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) continue;
    const prefixW = cursor > x ? gap * 2 + slashW : 0;
    const avail = maxWidth - (cursor - x) - prefixW;
    if (avail <= 24) break;
    if (cursor > x) {
      cursor += gap;
      ctx.fillStyle = EXPORT_TOKENS.ruleStrong;
      ctx.fillText("/", cursor, y);
      cursor += slashW + gap;
    }
    const text = truncateText(part, avail, font, measure);
    ctx.fillStyle = EXPORT_TOKENS.ink3;
    ctx.fillText(text, cursor, y);
    cursor += measure(text, font);
  }
  return cursor;
}

/** Draws the quiet inline score scale swatch flanked by `低` and `高`, matching the live board. */
export function drawEmphasisLegend(
  ctx: CanvasRenderingContext2D,
  rightX: number,
  baselineY: number,
  font: string,
  measure: TextMeasurer,
): void {
  ctx.font = font;
  const highW = measure("高", font);
  const lowW = measure("低", font);
  const barW = 46;
  const barH = 5.5;
  const gap = 6;
  const highX = rightX - highW;
  const barX = highX - gap - barW;
  const lowX = barX - gap - lowW;
  const barY = baselineY - 6.5;

  if (typeof ctx.createLinearGradient === "function") {
    const gradient = ctx.createLinearGradient(barX, barY, barX + barW, barY);
    gradient.addColorStop(0, EXPORT_TOKENS.scoreLow);
    gradient.addColorStop(0.5, EXPORT_TOKENS.paper);
    gradient.addColorStop(1, EXPORT_TOKENS.scoreHigh);
    fillRoundedRect(ctx, barX, barY, barW, barH, 2, EXPORT_TOKENS.paper);
    ctx.fillStyle = gradient;
    ctx.fillRect(barX, barY, barW, barH);
  } else {
    ctx.fillStyle = EXPORT_TOKENS.scoreLow;
    ctx.fillRect(barX, barY, barW / 3, barH);
    ctx.fillStyle = EXPORT_TOKENS.scoreHigh;
    ctx.fillRect(barX + (barW * 2) / 3, barY, barW / 3, barH);
  }
  strokeRoundedRect(ctx, barX, barY, barW, barH, 2, "rgba(33, 31, 26, 0.14)", 0.75);

  ctx.fillStyle = EXPORT_TOKENS.ink3;
  ctx.fillText("低", lowX, baselineY);
  ctx.fillText("高", highX, baselineY);
}

let cachedPaperTile: HTMLCanvasElement | null = null;

function getPaperTile(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (cachedPaperTile) return cachedPaperTile;
  const size = 160;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext("2d");
  if (!tctx || typeof tctx.createImageData !== "function") return null;

  const img = tctx.createImageData(size, size);
  // Deterministic LCG grain echoing paper.svg without darkening numbers.
  let seed = 20261219;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const bright = (seed >>> 24) > 127;
    const intensity = (seed >>> 16) & 255;
    if (intensity < 176) {
      img.data[i + 3] = 0;
      continue;
    }
    const v = bright ? 255 : 44;
    img.data[i] = v;
    img.data[i + 1] = bright ? 253 : 39;
    img.data[i + 2] = bright ? 245 : 32;
    img.data[i + 3] = bright ? 11 : 6;
  }
  tctx.putImageData(img, 0, 0);
  cachedPaperTile = tile;
  return tile;
}

/** Fills the warm paper base with a restrained deterministic grain matching paper.svg. */
export function paintPaperGround(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.fillStyle = EXPORT_TOKENS.paper;
  ctx.fillRect(0, 0, width, height);
  if (typeof ctx.createPattern !== "function") return;
  const tile = getPaperTile();
  if (!tile) return;
  const pattern = ctx.createPattern(tile, "repeat");
  if (!pattern) return;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, width, height);
}

/**
 * Draws a restrained sun-and-ridge engraving inspired by EditionPrint.tsx inside
 * the full-board masthead. Silently skips curves on minimal test canvas mocks.
 */
export function drawMastheadEngraving(
  ctx: CanvasRenderingContext2D,
  rightX: number,
  topY: number,
  width: number,
  height: number,
): void {
  if (typeof ctx.bezierCurveTo !== "function" || typeof ctx.save !== "function" || typeof ctx.restore !== "function") {
    return;
  }
  const x0 = rightX - width;
  const sx = width / 540;
  const sy = height / 144;
  const px = (x: number) => x0 + x * sx;
  const py = (y: number) => topY + y * sy;

  ctx.save();
  ctx.globalAlpha = 0.82;
  ctx.beginPath();
  ctx.rect(x0, topY, width, height);
  ctx.clip();

  // Muted sun disc
  ctx.beginPath();
  ctx.arc(px(376), py(57), 50 * Math.min(sx, sy), 0, Math.PI * 2);
  ctx.fillStyle = EXPORT_TOKENS.vermilion;
  ctx.fill();

  const drawRidge = (
    count: number,
    stroke: string,
    drawCurve: (t: number) => void,
  ) => {
    ctx.beginPath();
    drawCurve(0);
    ctx.fillStyle = EXPORT_TOKENS.paper;
    ctx.fill();

    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.62;
    ctx.beginPath();
    for (let i = 0; i < count; i += 1) {
      drawCurve(i / count);
    }
    ctx.stroke();
  };

  drawRidge(18, "#837b6c", (t) => {
    const midY = 42 + 93 * t;
    ctx.moveTo(px(32), py(135));
    ctx.bezierCurveTo(px(132), py(135), px(186), py(midY), px(238), py(midY));
    ctx.bezierCurveTo(px(290), py(midY), px(370), py(135), px(511), py(135));
  });

  drawRidge(20, "#35372e", (t) => {
    const y1 = 90 + 45 * t;
    const y2 = 83 + 52 * t;
    const y3 = 46 + 89 * t;
    const y4 = 53 + 82 * t;
    ctx.moveTo(px(130), py(135));
    ctx.bezierCurveTo(px(216), py(135), px(302), py(y1), px(352), py(y2));
    ctx.bezierCurveTo(px(402), py(y2 - 7 * (1 - t)), px(420), py(y3), px(449), py(y4));
    ctx.bezierCurveTo(px(478), py(y4 + 7 * (1 - t)), px(507), py(135), px(540), py(135));
  });

  drawRidge(15, "#ad4527", (t) => {
    const y1 = 76 + 59 * t;
    const y2 = 72 + 63 * t;
    const y3 = 68 + 67 * t;
    const y4 = 109 + 26 * t;
    const y5 = 115 + 20 * t;
    ctx.moveTo(px(0), py(135));
    ctx.bezierCurveTo(px(63), py(135), px(95), py(y1), px(144), py(y2));
    ctx.bezierCurveTo(px(203), py(y3), px(232), py(y4), px(301), py(y5));
    ctx.bezierCurveTo(px(370), py(y5 + 6 * (1 - t)), px(413), py(132), px(487), py(135));
  });

  ctx.restore();
}

function channels(hex: string): number[] {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
}

/**
 * Tone fill of one value cell: blends the muted editorial colour token into the
 * warm paper ground at a rounded strength.
 */
export function toneFill(direction: "low" | "high", strength: number): string {
  const alpha = Math.round(strength * 100) / 100;
  const tone = channels(direction === "low" ? EXPORT_TOKENS.scoreLow : EXPORT_TOKENS.scoreHigh);
  const paper = channels(EXPORT_TOKENS.paper);
  const mixed = tone.map((channel, index) => Math.round(paper[index] + (channel - paper[index]) * alpha));
  return `rgb(${mixed[0]}, ${mixed[1]}, ${mixed[2]})`;
}

export function createExportCanvas(width?: number, height?: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  if (width != null) canvas.width = Math.round(width * EXPORT_DENSITY);
  if (height != null) canvas.height = Math.round(height * EXPORT_DENSITY);
  return canvas;
}

/** Triggers a browser PNG download for any rendered canvas. */
export async function downloadCanvasAsPng(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("图片生成失败");
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
