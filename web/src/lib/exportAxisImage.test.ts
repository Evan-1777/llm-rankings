import assert from "node:assert/strict";
import { test } from "node:test";
import type { Edition, RankingDimension, RankingModel, Rankings } from "../api/types.ts";
import type { ExportDisplay } from "./exportImage.ts";
import { renderAxisExportCanvas } from "./exportAxisImage.ts";

const ACTUAL: ExportDisplay = { percentage: false, maxShare: false, emphasis: false };

const TEST_EDITION: Edition = {
  id: 1,
  slug: "v1",
  name: "第 1 期",
  published: true,
  isDefault: true,
  position: 1,
  rankingNotes: "",
  skipPolicy: "median_pct",
  skipPercent: 60,
  unratedPolicy: "exclude",
  unratedPercent: 0,
  createdAt: "2026-12-06T00:00:00Z",
  updatedAt: "2026-12-06T00:00:00Z",
};

function recorder() {
  const drawn: { text: string; x: number; y: number; fill: string }[] = [];
  const rects: { x: number; y: number; width: number; height: number; fill: string }[] = [];
  const strokes: { x: number; y: number; width: number; height: number; stroke: string }[] = [];
  const circles: { x: number; y: number; r: number; fill: string }[] = [];
  const state = { fill: "", stroke: "", lineWidth: 1, lastArc: null as { x: number; y: number; r: number } | null };
  const width = (text: string) => text.length * 6.5;
  const context = {
    get fillStyle() {
      return state.fill;
    },
    set fillStyle(value: string) {
      state.fill = value;
    },
    get strokeStyle() {
      return state.stroke;
    },
    set strokeStyle(value: string) {
      state.stroke = value;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(value: number) {
      state.lineWidth = value;
    },
    setTransform() {},
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, width: w, height: h, fill: state.fill });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      strokes.push({ x, y, width: w, height: h, stroke: state.stroke });
    },
    beginPath() {
      state.lastArc = null;
    },
    moveTo() {},
    lineTo() {},
    stroke() {},
    arc(x: number, y: number, r: number) {
      state.lastArc = { x, y, r };
    },
    fill() {
      if (state.lastArc) {
        circles.push({ ...state.lastArc, fill: state.fill });
      }
    },
    fillText(text: string, x: number, y: number) {
      drawn.push({ text, x, y, fill: state.fill });
    },
    measureText: (text: string) => ({ width: width(text) }),
  };
  const canvas = { width: 0, height: 0, style: {}, getContext: () => context } as unknown as HTMLCanvasElement;
  return { canvas, drawn, rects, strokes, circles };
}

function makeFixtures() {
  const dimensions: RankingDimension[] = [
    { id: 1, name: "推理深度", weight: 40, groupName: "核心能力", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: 80, unratedValue: null },
    { id: 2, name: "代码实现", weight: 40, groupName: "核心能力", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: 60, unratedValue: null },
    { id: 3, name: "超长名称的工程与工具链生态综合稳定性维度", weight: 20, groupName: "", baselineMax: null, effectiveBaselineMax: 9.5, skipMedian: null, unratedValue: null },
    { id: 4, name: "成本参考", weight: 0, groupName: "", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: null, unratedValue: null },
  ];
  const models: RankingModel[] = [
    { slug: "m1", name: "Top-Model-Alpha", vendor: "Open", hidden: false, score: 94.0, rank: 1, scoredCount: 3, scores: { "1": 9.8, "2": 9.5, "3": 9.5, "4": 8.0 }, skips: [] },
    { slug: "m2", name: "Tie-Model-Beta", vendor: "Anth", hidden: false, score: 88.0, rank: 2, scoredCount: 3, scores: { "1": 8.8, "2": 8.8, "3": 8.8, "4": 8.0 }, skips: [] },
    { slug: "m3", name: "Tie-Model-Gamma", vendor: "Goog", hidden: false, score: 88.0, rank: 2, scoredCount: 3, scores: { "1": 8.8, "2": 8.8, "3": 8.8, "4": 8.0 }, skips: [] },
    { slug: "m4", name: "Skip-Model-Delta", vendor: "Meta", hidden: false, score: 82.0, rank: 4, scoredCount: 1, scores: { "1": 8.2 }, skips: [3] },
    { slug: "m5", name: "Mid-Model-Epsilon", vendor: "Mist", hidden: false, score: 78.0, rank: 5, scoredCount: 3, scores: { "1": 7.8, "2": 7.8, "3": 7.8, "4": 7.0 }, skips: [] },
    { slug: "m6", name: "Tail-Model-Zeta", vendor: "Deep", hidden: false, score: 70.0, rank: 6, scoredCount: 3, scores: { "1": 7.0, "2": 7.0, "3": 7.0, "4": 5.0 }, skips: [] },
  ];
  const rankings: Rankings = { edition: TEST_EDITION, totalWeight: 100, updatedAt: null, dimensions, models };
  return { dimensions, models, rankings };
}

const FIXED_NOW = new Date("2026-12-06T00:00:00Z");

test("renderAxisExportCanvas renders a single-column strip folio at 2x with monotonic row geometry", () => {
  const { rankings, dimensions, models } = makeFixtures();

  const rec = recorder();
  const layout = renderAxisExportCanvas(rec.canvas, rankings, "m2", ACTUAL, FIXED_NOW);
  assert.equal(layout.width, 1080);
  assert.equal(rec.canvas.width, layout.width * 2);
  assert.equal(rec.canvas.height, layout.height * 2);
  assert.equal(layout.rows.length, 4);
  assert.equal(layout.rows[0].slice.axis.kind, "composite");

  for (let index = 0; index < layout.rows.length; index += 1) {
    const row = layout.rows[index];
    assert.ok(row.height > 0);
    assert.ok(row.y + row.height <= layout.height);
    assert.ok(row.trackY > row.y && row.trackY < row.y + row.height);
    if (index > 0) {
      const previous = layout.rows[index - 1];
      assert.equal(row.y, previous.y + previous.height);
    }
  }

  // Three slices (odd) keep the same single-column geometry.
  const oddRankings: Rankings = { ...rankings, dimensions: dimensions.slice(0, 3), models };
  const oddRec = recorder();
  const oddLayout = renderAxisExportCanvas(oddRec.canvas, oddRankings, "m1", ACTUAL, FIXED_NOW);
  assert.equal(oddLayout.rows.length, 3);
  assert.equal(oddRec.canvas.width, 2160);
  assert.equal(oddRec.canvas.height, oddLayout.height * 2);
});

test("renderAxisExportCanvas omits weight disclosures and never paints heat-map fills", () => {
  const { rankings } = makeFixtures();
  const rec = recorder();
  renderAxisExportCanvas(rec.canvas, rankings, "m2", { ...ACTUAL, emphasis: true }, FIXED_NOW);

  const allTexts = rec.drawn.map((item) => item.text);
  for (const text of allTexts) {
    assert.doesNotMatch(text, /总?权重/);
  }
  assert.ok(allTexts.some((text) => text.includes("不计分")));
  assert.ok(!allTexts.some((text) => text.includes("低分红")));
  assert.ok(!allTexts.some((text) => text.includes("高分蓝")));

  // No blended heat-map fills exist anywhere on the axis sheet.
  assert.equal(rec.rects.filter((rect) => rect.fill.startsWith("rgb(")).length, 0);

  // Target is marked with a signal-red bullseye dot, neighbors with hollow pearls.
  assert.ok(rec.circles.some((circle) => circle.fill === "#ad3d22" && Math.abs(circle.r - 3.6) < 1e-6));
  assert.ok(rec.circles.some((circle) => circle.fill === "#fffdf7"));
});

test("renderAxisExportCanvas preserves Skip and unrated dimensions and supports percentage modes", () => {
  const { rankings } = makeFixtures();
  const rec = recorder();
  const layout = renderAxisExportCanvas(
    rec.canvas,
    rankings,
    "m4",
    { percentage: true, maxShare: true, emphasis: true },
    FIXED_NOW,
  );
  assert.equal(layout.rows.length, 4);

  const texts = rec.drawn.map((item) => item.text);
  assert.ok(texts.includes("Skip"));
  assert.ok(texts.includes("未评分"));
  assert.ok(texts.some((text) => text.includes("最高分占比")));
  assert.ok(!texts.some((text) => text.includes("低分红") || text.includes("高分蓝")));
  assert.equal(rec.rects.filter((rect) => rect.fill.startsWith("rgb(")).length, 0);
});

test("renderAxisExportCanvas keeps clustered neighbor scores unless identical to the target label", () => {
  const { rankings, models } = makeFixtures();
  // Three-way composite tie: target plus two neighbors land in one pixel cluster.
  const sameModels = models.map((model) =>
    model.slug === "m2" || model.slug === "m3" || model.slug === "m5" ? { ...model, score: 88.0 } : model,
  );
  const tieRec = recorder();
  const tieLayout = renderAxisExportCanvas(
    tieRec.canvas,
    { ...rankings, models: sameModels },
    "m2",
    ACTUAL,
    FIXED_NOW,
  );
  const tieRow = tieLayout.rows[0];
  const tieCluster = tieRow.clusters.find(
    (cluster) => cluster.isTargetCluster && cluster.neighborSlugs.includes("m3") && cluster.neighborSlugs.includes("m5"),
  );
  assert.ok(tieCluster, "m2, m3 and m5 should share the composite cluster");
  const tieLabel = tieRow.labels.find((label) => label.kind === "tie-list");
  assert.ok(tieLabel);
  assert.ok(tieLabel.lines.every((line) => line.score === ""), "same-label tie hides duplicate scores");

  // Nudge neighbors within the same pixel cluster but across a 2-decimal rounding boundary.
  const adjustedModels = models.map((model) => {
    if (model.slug === "m2") return { ...model, score: 88.249 };
    if (model.slug === "m3") return { ...model, score: 88.244 };
    if (model.slug === "m5") return { ...model, score: 88.241 };
    return model;
  });
  const distinctRec = recorder();
  const distinctLayout = renderAxisExportCanvas(
    distinctRec.canvas,
    { ...rankings, models: adjustedModels },
    "m2",
    ACTUAL,
    FIXED_NOW,
  );
  const distinctRow = distinctLayout.rows[0];
  const distinctCluster = distinctRow.clusters.find(
    (cluster) => cluster.isTargetCluster && cluster.neighborSlugs.includes("m3") && cluster.neighborSlugs.includes("m5"),
  );
  assert.ok(distinctCluster, "distinct scores in the same pixel cluster stay clustered");
  const distinctLabel = distinctRow.labels.find((label) => label.kind === "tie-list");
  assert.ok(distinctLabel);
  const gammaLine = distinctLabel.lines.find((line) => line.name.includes("Tie-Model-Gamma"));
  assert.ok(gammaLine, "neighbor label stays visible");
  assert.equal(gammaLine.score, "88.24", "a distinct neighbor score must not be hidden by clustering");
});

test("renderAxisExportCanvas keeps labels inside row bounds without overlap", () => {
  const { rankings } = makeFixtures();
  const rec = recorder();
  const layout = renderAxisExportCanvas(rec.canvas, rankings, "m3", ACTUAL, FIXED_NOW);
  for (const row of layout.rows) {
    for (const label of row.labels) {
      assert.ok(label.left >= 0, `label left ${label.left} clipped`);
      assert.ok(label.right <= layout.width, `label right ${label.right} clipped`);
      assert.ok(row.trackY + label.top >= row.y, "label top clipped above row");
      assert.ok(row.trackY + label.top + label.height <= row.trackY, "label overlaps track");
      for (const other of row.labels) {
        if (other === label) continue;
        const horiz = label.left - 8 < other.right && label.right + 8 > other.left;
        const vert = label.top - 4 < other.top + other.height && label.top + label.height + 4 > other.top;
        assert.ok(!(horiz && vert), "labels overlap in the same row");
      }
    }
  }
});
