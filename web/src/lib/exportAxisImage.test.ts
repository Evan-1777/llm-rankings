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

test("renderAxisExportCanvas balances even and odd axis counts with 2x retina output and paired row heights", () => {
  const { rankings, dimensions, models } = makeFixtures();

  // 4 slices (even): composite + group:核心能力 + dim:3 + dim:4 -> full-width summary banner + 2 pairs
  const evenRec = recorder();
  const evenLayout = renderAxisExportCanvas(evenRec.canvas, rankings, "m2", ACTUAL, new Date("2026-12-06T00:00:00Z"));
  assert.equal(evenRec.canvas.width, 2400);
  assert.equal(evenRec.canvas.height, evenLayout.height * 2);
  assert.equal(evenLayout.summaryCard.fullWidth, true);
  assert.equal(evenLayout.cards.length, 4);
  assert.equal(evenLayout.cards[0].box.y, evenLayout.cards[1].box.y);
  assert.equal(evenLayout.cards[0].box.height, evenLayout.cards[1].box.height);
  assert.equal(evenLayout.cards[2].box.y, evenLayout.cards[3].box.y);

  // 3 slices (odd): drop dim:4 -> half-width summary paired with composite on row 1
  const oddRankings: Rankings = { ...rankings, dimensions: dimensions.slice(0, 3), models };
  const oddRec = recorder();
  const oddLayout = renderAxisExportCanvas(oddRec.canvas, oddRankings, "m1", ACTUAL, new Date("2026-12-06T00:00:00Z"));
  assert.equal(oddLayout.summaryCard.fullWidth, false);
  assert.equal(oddLayout.cards.length, 3);
  assert.equal(oddLayout.summaryCard.y, oddLayout.cards[0].box.y);
  assert.equal(oddLayout.summaryCard.height, oddLayout.cards[0].box.height);
  assert.equal(oddLayout.cards[1].box.y, oddLayout.cards[2].box.y);
});

test("renderAxisExportCanvas omits all weight disclosures, forces group-composite, and marks target in signal red", () => {
  const { rankings } = makeFixtures();
  const rec = recorder();
  renderAxisExportCanvas(rec.canvas, rankings, "m2", { ...ACTUAL, emphasis: true }, new Date("2026-12-06T00:00:00Z"));

  const allTexts = rec.drawn.map((item) => item.text);
  for (const text of allTexts) {
    assert.doesNotMatch(text, /总?权重/);
  }
  assert.ok(allTexts.includes("组综合"));
  assert.ok(allTexts.includes("不计分"));
  assert.ok(allTexts.some((text) => text.includes("低分红 → 高分蓝")));

  // Target chip uses signal border (#b92a20) and signal anchor dots
  assert.ok(rec.strokes.some((stroke) => stroke.stroke === "#b92a20"));
  assert.ok(rec.circles.some((circle) => circle.fill === "#b92a20" && circle.r === 4));
  // Toned emphasis fills drawn
  assert.ok(rec.rects.some((rect) => rect.fill.startsWith("rgb(")));
});

test("renderAxisExportCanvas preserves cards for Skip and unrated dimensions and supports percentage modes", () => {
  const { rankings } = makeFixtures();
  const rec = recorder();
  const layout = renderAxisExportCanvas(
    rec.canvas,
    rankings,
    "m4",
    { percentage: true, maxShare: true, emphasis: false },
    new Date("2026-12-06T00:00:00Z"),
  );
  assert.equal(layout.cards.length, 4);

  const texts = rec.drawn.map((item) => item.text);
  assert.ok(texts.includes("Skip"));
  assert.ok(texts.includes("未评分"));
  assert.ok(texts.includes("已跳过"));
  assert.ok(texts.some((t) => t.includes("最高分占比")));
  assert.ok(!texts.some((t) => t.includes("低分红 → 高分蓝")));
  assert.equal(rec.rects.filter((rect) => rect.fill.startsWith("rgb(")).length, 0);
});

test("renderAxisExportCanvas keeps all chips within card bounds without lane collisions", () => {
  const { rankings } = makeFixtures();
  const rec = recorder();
  const layout = renderAxisExportCanvas(rec.canvas, rankings, "m3", ACTUAL, new Date("2026-12-06T00:00:00Z"));
  for (const card of layout.cards) {
    if (!card.axisLayout) continue;
    const byLane = new Map<number, Array<{ left: number; right: number }>>();
    for (const item of card.axisLayout.items) {
      assert.ok(item.left >= 14, `chip left ${item.left} clipped left border`);
      assert.ok(item.left + item.width <= card.box.width - 14, `chip right ${item.left + item.width} clipped right border`);
      const list = byLane.get(item.lane) ?? [];
      for (const prev of list) {
        assert.ok(item.left >= prev.right || item.left + item.width <= prev.left, "chips overlap in same lane");
      }
      list.push({ left: item.left, right: item.left + item.width });
      byLane.set(item.lane, list);
    }
  }
});
