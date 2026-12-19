/** Rendered at twice the layout size so PNG exports stay sharp on retina screens. */
export const EXPORT_DENSITY = 2;

/** Design tokens copied from global.css so exported images match the board. */
export const EXPORT_TOKENS = {
  paper: "#f2efe6",
  surface: "#f8f5ed",
  ink: "#14130f",
  ink2: "#3f3b33",
  ink3: "#6b665a",
  rule: "#d3ccbc",
  signal: "#b92a20",
  signalSoft: "#f4e3df",
  scoreLow: "#e89a8b",
  scoreLowRule: "#8f1c14",
  scoreHigh: "#9fcbd2",
  scoreHighRule: "#174f5b",
  sans: '"Helvetica Neue", Helvetica, Arial, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  mono: '"SFMono-Regular", "Cascadia Mono", "Roboto Mono", "Liberation Mono", Menlo, monospace',
};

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

export function strokeHorizontalRule(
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

export function drawBadge(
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

function channels(hex: string): number[] {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
}

/**
 * Tone fill of one value cell: blends the colour token into the paper at an
 * integer strength (`color-mix` with a rounded percentage).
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
