import assert from "node:assert/strict";
import test from "node:test";
import type { Rankings } from "../api/types";
import { EXPORT_DENSITY, wrapTextLines } from "./exportCanvas.ts";
import {
  buildScorecardExportData,
  SCORECARD_PALETTES,
  renderScorecardExportCanvas,
  type ScorecardExportOptions,
} from "./exportScorecardImage.ts";

type DrawOp =
  | { type: "fillRect"; x: number; y: number; w: number; h: number; fillStyle: string }
  | { type: "strokeRect"; x: number; y: number; w: number; h: number; strokeStyle: string; lineWidth: number }
  | { type: "line"; x1: number; y1: number; x2: number; y2: number; strokeStyle: string; lineWidth: number }
  | {
      type: "fillText";
      text: string;
      x: number;
      y: number;
      font: string;
      fillStyle: string;
      textAlign: string;
      textBaseline: string;
    };

function fontPx(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match ? Number(match[1]) : 13;
}

function estimateTextWidth(text: string, font: string): number {
  const size = fontPx(font);
  let width = 0;
  for (const ch of Array.from(text)) {
    width += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(ch) ? size : size * 0.62;
  }
  return width;
}

function createCanvasRecorder() {
  const ops: DrawOp[] = [];
  let pathStart: { x: number; y: number } | null = null;
  let pathEnd: { x: number; y: number } | null = null;

  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    font: "13px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    setTransform() {},
    measureText(text: string) {
      return { width: estimateTextWidth(text, ctx.font) };
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({ type: "fillRect", x, y, w, h, fillStyle: String(ctx.fillStyle) });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      ops.push({
        type: "strokeRect",
        x,
        y,
        w,
        h,
        strokeStyle: String(ctx.strokeStyle),
        lineWidth: ctx.lineWidth,
      });
    },
    beginPath() {
      pathStart = null;
      pathEnd = null;
    },
    moveTo(x: number, y: number) {
      pathStart = { x, y };
    },
    lineTo(x: number, y: number) {
      pathEnd = { x, y };
    },
    stroke() {
      if (pathStart && pathEnd) {
        ops.push({
          type: "line",
          x1: pathStart.x,
          y1: pathStart.y,
          x2: pathEnd.x,
          y2: pathEnd.y,
          strokeStyle: String(ctx.strokeStyle),
          lineWidth: ctx.lineWidth,
        });
      }
    },
    fillText(text: string, x: number, y: number) {
      ops.push({
        type: "fillText",
        text,
        x,
        y,
        font: ctx.font,
        fillStyle: String(ctx.fillStyle),
        textAlign: ctx.textAlign,
        textBaseline: ctx.textBaseline,
      });
    },
  };

  const canvas = {
    width: 0,
    height: 0,
    style: { width: "", height: "" },
    getContext(kind: string) {
      return kind === "2d" ? ctx : null;
    },
  };

  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ops,
  };
}

const FIXED_NOW = new Date("2026-12-11T00:00:00Z");

function sampleRankings(): Rankings {
  return {
    edition: {
      id: 1,
      slug: "2026-q4",
      name: "2026 Q4 评测期",
      published: true,
      isDefault: true,
      position: 0,
      rankingNotes: "",
      skipPolicy: "median_pct",
      skipPercent: 60,
      unratedPolicy: "exclude",
      unratedPercent: 0,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
    totalWeight: 80,
    updatedAt: "2026-12-11T00:00:00Z",
    dimensions: [
      {
        id: 1,
        name: "Agentic Coding Benchmark",
        weight: 25,
        groupName: "编程与智能体",
        baselineMax: 100,
        effectiveBaselineMax: 100,
        skipMedian: 70,
        unratedValue: null,
      },
      {
        id: 2,
        name: "Ungrouped Long Chinese Context Evaluation Metric",
        weight: 20,
        groupName: "",
        baselineMax: 100,
        effectiveBaselineMax: 100,
        skipMedian: 60,
        unratedValue: null,
      },
      {
        id: 3,
        name: "Mathematical Proof Verification",
        weight: 20,
        groupName: "编程与智能体",
        baselineMax: 100,
        effectiveBaselineMax: 100,
        skipMedian: 65,
        unratedValue: null,
      },
      {
        id: 4,
        name: "Single Valid Score Dim",
        weight: 15,
        groupName: "",
        baselineMax: 100,
        effectiveBaselineMax: 100,
        skipMedian: 50,
        unratedValue: null,
      },
      {
        id: 5,
        name: "Zero Weight Exploratory Safety Observation",
        weight: 0,
        groupName: "编程与智能体",
        baselineMax: 100,
        effectiveBaselineMax: 100,
        skipMedian: null,
        unratedValue: null,
      },
      {
        id: 6,
        name: "Uniform Strength Check",
        weight: 10,
        groupName: "",
        baselineMax: 100,
        effectiveBaselineMax: 100,
        skipMedian: null,
        unratedValue: null,
      },
    ],
    models: [
      {
        slug: "alpha-focus",
        name: "Alpha Focus Hidden Preview Model",
        vendor: "Google",
        hidden: true,
        score: 88.24,
        rank: null,
        scoredCount: 5,
        // Dim 1 ties with beta-rival; Dim 3 loses to tied rivals; Dim 4 only valid score.
        scores: { "1": 90, "2": 82, "3": 70, "4": 88, "5": 99, "6": 75 },
        skips: [],
      },
      {
        slug: "beta-rival",
        name: "Beta Rival Enterprise Ultra",
        vendor: "Anthropic",
        hidden: false,
        score: 88.24,
        rank: 1,
        scoredCount: 4,
        // Dim 1 ties with alpha; Dim 3 ties with gamma; Dim 4 skipped!
        scores: { "1": 90, "2": 85, "3": 92, "5": 95, "6": 75 },
        skips: [4],
      },
      {
        slug: "gamma-third",
        name: "Gamma Third UnbreakableTokenExampleXYZ1234567890",
        vendor: "OpenAI",
        hidden: false,
        score: 81.1,
        rank: 2,
        scoredCount: 3,
        // Dim 1 loses; Dim 3 ties with beta; Dim 4 missing (unrated -> "—").
        scores: { "1": 80, "2": 79, "3": 92, "6": 75 },
        skips: [],
      },
    ],
  };
}

test("renderScorecardExportCanvas supports both palettes and paints 4 distinct passes in strict z-order", () => {
  const rankings = sampleRankings();
  const baseOpts: Omit<ScorecardExportOptions, "palette"> = {
    selectedSlugs: ["alpha-focus", "beta-rival", "gamma-third"],
    focusSlug: "alpha-focus",
    display: { percentage: false, maxShare: false },
  };

  // Google palette assertions
  const recGoogle = createCanvasRecorder();
  const { data, layout } = renderScorecardExportCanvas(
    recGoogle.canvas,
    rankings,
    { ...baseOpts, palette: "google" },
    FIXED_NOW,
  );
  assert.equal(EXPORT_DENSITY, 2);
  assert.equal(recGoogle.canvas.width, layout.width * 2);
  assert.equal(recGoogle.canvas.height, layout.height * 2);

  // Verify winner fills & focus stroke colors in Google palette
  const fillColors = new Set(recGoogle.ops.filter((op) => op.type === "fillRect").map((op) => op.fillStyle.toLowerCase()));
  assert.ok(fillColors.has("#ffffff"));
  assert.ok(fillColors.has("#99d1ff"));
  assert.ok(fillColors.has("#e4e7eb"));
  assert.ok(!fillColors.has("#e89a8b"), "red heatmap fill must be banned");
  assert.ok(!fillColors.has("#9fcbd2"), "blue heatmap fill must be banned");

  // Strict 4-pass ordering: winner fills -> horizontal lines -> texts/badges -> focus outline
  const winnerFillIndices = recGoogle.ops
    .map((op, i) => (op.type === "fillRect" && i > 0 ? i : -1))
    .filter((i) => i >= 0);
  const lineIndices = recGoogle.ops.map((op, i) => (op.type === "line" ? i : -1)).filter((i) => i >= 0);
  const textIndices = recGoogle.ops.map((op, i) => (op.type === "fillText" ? i : -1)).filter((i) => i >= 0);
  const focusRectIndices = recGoogle.ops
    .map((op, i) => (op.type === "strokeRect" && op.lineWidth === 1.5 ? i : -1))
    .filter((i) => i >= 0);

  assert.ok(winnerFillIndices.length > 0);
  assert.ok(lineIndices.length > 0);
  assert.ok(textIndices.length > 0);
  assert.equal(focusRectIndices.length, 1);

  assert.ok(Math.max(...winnerFillIndices) < Math.min(...lineIndices), "all winner fills before horizontal lines");
  assert.ok(Math.max(...lineIndices) < Math.min(...textIndices), "all horizontal lines before text");
  assert.ok(Math.max(...textIndices) < focusRectIndices[0], "focus frame renders last on top of everything");

  const focusStroke = recGoogle.ops[focusRectIndices[0]];
  assert.equal(focusStroke.type, "strokeRect");
  if (focusStroke.type === "strokeRect") {
    assert.equal(focusStroke.strokeStyle.toLowerCase(), SCORECARD_PALETTES.google.focusBorder.toLowerCase());
  }

  // Project palette assertions
  const recProject = createCanvasRecorder();
  renderScorecardExportCanvas(recProject.canvas, rankings, { ...baseOpts, palette: "project" }, FIXED_NOW);
  const projFills = new Set(recProject.ops.filter((op) => op.type === "fillRect").map((op) => op.fillStyle.toLowerCase()));
  assert.ok(projFills.has(SCORECARD_PALETTES.project.bg.toLowerCase()));
  assert.ok(projFills.has(SCORECARD_PALETTES.project.focusWinBg.toLowerCase()));
  assert.ok(projFills.has(SCORECARD_PALETTES.project.competitorWinBg.toLowerCase()));

  const projFocusRect = recProject.ops.find((op) => op.type === "strokeRect" && op.lineWidth === 1.5);
  assert.ok(projFocusRect && projFocusRect.type === "strokeRect");
  if (projFocusRect?.type === "strokeRect") {
    assert.equal(projFocusRect.strokeStyle.toLowerCase(), SCORECARD_PALETTES.project.focusBorder.toLowerCase());
  }

  // Weight, heat-text and footer leak prevention (both themes render no bottom footer).
  const allTexts = recGoogle.ops.filter((op) => op.type === "fillText").map((op) => op.text);
  const joined = allTexts.join("\n");
  assert.ok(!joined.includes("总权重"));
  assert.ok(!joined.includes("低分红"));
  assert.ok(!joined.includes("高分蓝"));
  assert.ok(!joined.includes("口径："));
  assert.ok(!joined.includes("2026-12-11"));
  assert.ok(!joined.includes("Skip 60%"));
  assert.ok(!joined.includes("2026 Q4 评测期"));
  assert.equal(data.exportDate, "2026-12-11");
});

test("buildScorecardExportData handles winner ties, Skip, unrated, zero weight, uniform strength, and single model", () => {
  const rankings = sampleRankings();

  // Focus + tie behavior & Skip / unrated / zero weight / uniform strength
  const focusedData = buildScorecardExportData(
    rankings,
    {
      selectedSlugs: ["alpha-focus", "beta-rival", "gamma-third"],
      focusSlug: "alpha-focus",
      display: { percentage: false, maxShare: false },
      palette: "google",
    },
    FIXED_NOW,
  );

  // Composite row: alpha (88.24) & beta (88.24) tie -> focus wins ("focus"), beta gets "competitor"
  const compositeRow = focusedData.blocks[0].rows[0];
  assert.equal(compositeRow.label, "综合分");
  assert.deepEqual(
    compositeRow.cells.map((c) => [c.text, c.win]),
    [
      ["88.24", "focus"],
      ["88.24", "competitor"],
      ["81.10", null],
    ],
  );

  // Board order preserves group block at first member ("编程与智能体" holding dim 1 & dim 3; dim 2 stays ungrouped AFTER? Wait: boardColumns puts dim 1's group first!)
  assert.deepEqual(
    focusedData.blocks.map((b) => b.groupLabel),
    ["综合指标", "编程与智能体", ""],
  );
  // First grouped block holds Dim 1 (tie 90) and Dim 3 (beta+gamma tie 92)
  const codingRows = focusedData.blocks[1].rows;
  assert.deepEqual(
    codingRows[0].cells.map((c) => c.win),
    ["focus", "competitor", null],
  );
  assert.deepEqual(
    codingRows[1].cells.map((c) => c.win),
    [null, "competitor", "competitor"],
  );

  // Ungrouped after coding group: Dim 2 (weight 20) -> Dim 4 (Single Valid Score, weight 15) -> Dim 5 (zero weight 0) -> Dim 6
  const ungroupedRows = focusedData.blocks[2].rows;
  assert.equal(ungroupedRows.length, 4);
  assert.equal(ungroupedRows[0].label, "Ungrouped Long Chinese Context Evaluation Metric");
  assert.deepEqual(
    ungroupedRows[0].cells.map((c) => c.win),
    [null, "competitor", null],
  );

  // Single valid score row: alpha = 88, beta = Skip, gamma = "—" -> NO winners!
  const singleValidRow = ungroupedRows[1];
  assert.deepEqual(
    singleValidRow.cells.map((c) => [c.text, c.skipped, c.win]),
    [
      ["88.0", false, null],
      ["Skip", true, null],
      ["—", false, null],
    ],
  );

  // Zero-weight row: evicted from group, badge = "不计分", no highlights even though alpha = 99 & beta = 95
  const zeroWeightRow = ungroupedRows[2];
  assert.equal(zeroWeightRow.zeroWeight, true);
  assert.equal(zeroWeightRow.badge, "不计分");
  assert.deepEqual(
    zeroWeightRow.cells.map((c) => c.win),
    [null, null, null],
  );

  // Strength mode: Uniform dim (all 75) becomes "—" and does not highlight
  const strengthData = buildScorecardExportData(
    rankings,
    {
      selectedSlugs: ["alpha-focus", "beta-rival", "gamma-third"],
      focusSlug: null,
      display: { percentage: true, maxShare: false },
      palette: "google",
    },
    FIXED_NOW,
  );
  assert.equal(strengthData.blocks[0].rows[0].label, "综合强度");
  assert.deepEqual(
    strengthData.blocks[0].rows[0].cells.map((c) => c.win),
    ["accent", "accent", null],
  );
  const uniformRow = strengthData.blocks[2].rows[3];
  assert.deepEqual(
    uniformRow.cells.map((c) => [c.text, c.win]),
    [
      ["—", null],
      ["—", null],
      ["—", null],
    ],
  );

  // MaxShare mode + single-model highlight suppression (with focus border preserved on canvas)
  const singleModelRec = createCanvasRecorder();
  const singleRes = renderScorecardExportCanvas(
    singleModelRec.canvas,
    rankings,
    {
      selectedSlugs: ["alpha-focus"],
      focusSlug: "alpha-focus",
      display: { percentage: true, maxShare: true },
      palette: "google",
    },
    FIXED_NOW,
  );
  assert.equal(singleRes.data.blocks[0].rows[0].label, "综合占比");
  assert.deepEqual(
    singleRes.data.blocks.flatMap((b) => b.rows.flatMap((r) => r.cells.map((c) => c.win))),
    new Array(singleRes.data.blocks.flatMap((b) => b.rows).length).fill(null),
  );
  const bgFills = singleModelRec.ops.filter((op) => op.type === "fillRect");
  assert.equal(bgFills.length, 1, "single model must have zero winner highlight fillRects");
  assert.equal(
    singleModelRec.ops.filter((op) => op.type === "strokeRect" && op.lineWidth === 1.5).length,
    1,
    "single model with focus keeps focus outline",
  );
  const singleTexts = singleModelRec.ops
    .filter((op) => op.type === "fillText")
    .map((op) => op.text)
    .join("\n");
  assert.ok(!singleTexts.includes("口径："));
  assert.ok(!singleTexts.includes("2026-12-11"));
});

test("ungrouped editions collapse left group column and wrapTextLines preserves every character without truncation", () => {
  const ungroupedRankings: Rankings = {
    edition: {
      id: 2,
      slug: "ungrouped-only",
      name: "无分组期次",
      published: true,
      isDefault: false,
      position: 1,
      rankingNotes: "",
      skipPolicy: "exclude",
      skipPercent: 0,
      unratedPolicy: "exclude",
      unratedPercent: 0,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
    totalWeight: 50,
    updatedAt: null,
    dimensions: [
      {
        id: 10,
        name: "复杂多步中文长程工具调用与推理评测维度名称极长测试",
        weight: 50,
        groupName: "",
        baselineMax: 100,
        effectiveBaselineMax: 100,
        skipMedian: null,
        unratedValue: null,
      },
    ],
    models: Array.from({ length: 5 }, (_, idx) => ({
      slug: `long-model-${idx + 1}`,
      name: `通义千问SuperUltraLongUnbrokenModelIdentifierV${idx + 1}`,
      vendor: "Vendor",
      hidden: idx === 4,
      score: 90 - idx,
      rank: idx === 4 ? null : idx + 1,
      scoredCount: 1,
      scores: { "10": 90 - idx },
      skips: [],
    })),
  };

  const rec = createCanvasRecorder();
  const { data, layout } = renderScorecardExportCanvas(
    rec.canvas,
    ungroupedRankings,
    {
      selectedSlugs: ungroupedRankings.models.map((m) => m.slug),
      focusSlug: null,
      display: { percentage: false, maxShare: false },
      palette: "google",
    },
    FIXED_NOW,
  );

  assert.equal(data.hasGroups, false);
  assert.equal(layout.groupColWidth, 0);
  assert.equal(layout.blocks[0].rows[0].badge, "综合指标");

  // Project palette drops the redundant ungrouped composite badge.
  const projRec = createCanvasRecorder();
  const projRes = renderScorecardExportCanvas(
    projRec.canvas,
    ungroupedRankings,
    {
      selectedSlugs: ungroupedRankings.models.map((m) => m.slug),
      focusSlug: null,
      display: { percentage: false, maxShare: false },
      palette: "project",
    },
    FIXED_NOW,
  );
  assert.equal(projRes.layout.blocks[0].rows[0].badge, "");

  const longChinese = "复杂多步中文长程工具调用与推理评测维度名称极长测试";
  const wrappedCjk = wrapTextLines(longChinese, 120, "13px sans-serif", estimateTextWidth);
  assert.ok(wrappedCjk.length > 1);
  assert.equal(wrappedCjk.join(""), longChinese);

  const longLatin = "SuperUltraLongUnbrokenModelIdentifierV123456";
  const wrappedLatin = wrapTextLines(longLatin, 90, "600 13.5px sans-serif", estimateTextWidth);
  assert.ok(wrappedLatin.length > 1);
  assert.equal(wrappedLatin.join(""), longLatin);

  const renderedTexts = rec.ops.filter((op) => op.type === "fillText").map((op) => op.text);
  assert.ok(!renderedTexts.some((txt) => txt.includes("...") || txt.includes("…")));
});
