import assert from "node:assert/strict";
import test from "node:test";
import type { RankingDimension, RankingModel } from "../api/types.ts";
import { boardDisplays } from "../lib/scoreEmphasis.ts";
import { computeAutoDomain, layoutHorizontalAxis } from "./axisLayout.ts";
import { buildRankingsAxes } from "./rankingsAxis.ts";

const dims: RankingDimension[] = [
  { id: 1, name: "Reasoning", weight: 40, groupName: "Core", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: 80, unratedValue: null },
  { id: 2, name: "Coding", weight: 20, groupName: "Core", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: 60, unratedValue: null },
  { id: 3, name: "Speed", weight: 40, groupName: "", baselineMax: null, effectiveBaselineMax: 10, skipMedian: null, unratedValue: null },
  { id: 4, name: "Notes", weight: 0, groupName: "", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: null, unratedValue: null },
];

const models: RankingModel[] = [
  { slug: "a", name: "Alpha", vendor: "VA", hidden: false, score: 85.12, rank: 1, scoredCount: 3, scores: { "1": 9, "2": 8, "3": 8, "4": 5 }, skips: [] },
  { slug: "b", name: "Beta", vendor: "VB", hidden: false, score: 85.18, rank: 2, scoredCount: 2, scores: { "1": 8, "3": 8, "4": 5 }, skips: [2] },
  { slug: "c", name: "Gamma", vendor: "VC", hidden: false, score: null, rank: null, scoredCount: 0, scores: {}, skips: [] },
];

test("buildRankingsAxes preserves column order, zero-weight tag, precision=100 and off-axis splits", () => {
  const displays = boardDisplays(dims, models);
  const axes = buildRankingsAxes(dims, models, { percentage: false, maxShare: false }, displays, {}, true, 100);
  assert.deepEqual(axes.map((a) => a.key), ["composite", "group:Core", "dim:3", "dim:4"]);
  assert.equal(axes[0].precision, 100);
  assert.equal(axes[0].pointsBySlug.a.displayLabel, "85.12");
  assert.equal(axes[0].pointsBySlug.b.displayLabel, "85.18");
  assert.equal(axes[0].pointsBySlug.a.tone, null);
  assert.deepEqual(axes[0].unratedModels.map((m) => m.slug), ["c"]);
  assert.equal(axes[3].weightZero, true);

  // precision=100 keeps 85.12 and 85.18 separate with matching viewport bounds.
  const layout = layoutHorizontalAxis({
    order: axes[0].order,
    scores: axes[0].coordsBySlug,
    viewMin: 85.1,
    viewMax: 85.2,
    plotWidth: 800,
    precision: axes[0].precision,
  });
  assert.equal(layout.offscreenLeft.length, 0);
  assert.equal(layout.offscreenRight.length, 0);
  assert.equal(layout.stacks.length, 2);

  // Switching group:Core to sub-dimension 2 separates skip and unrated and sets dim-2 range/tones.
  const subAxes = buildRankingsAxes(dims, models, { percentage: false, maxShare: false }, displays, { Core: 2 }, true, 100);
  const coreSub = subAxes[1];
  assert.equal(coreSub.activeSubDimensionId, 2);
  assert.deepEqual(coreSub.order, ["a"]);
  assert.deepEqual(coreSub.skippedModels.map((m) => m.slug), ["b"]);
  assert.deepEqual(coreSub.unratedModels.map((m) => m.slug), ["c"]);
});

test("percentage modes clamp auto domain to 100 and fallback safely on tied or zero extremes", () => {
  const displays = boardDisplays(dims, models);

  // 相对强度 on Speed (all tied at 8.0) -> range is null, label "—", safe finite coord, effectiveBaselineMax = null.
  const strengthAxes = buildRankingsAxes(dims, models, { percentage: true, maxShare: false }, displays, {}, true, 100);
  const speedStrength = strengthAxes.find((a) => a.key === "dim:3")!;
  assert.equal(speedStrength.isPercentage, true);
  assert.equal(speedStrength.effectiveBaselineMax, null);
  assert.equal(speedStrength.maxCap, 100);
  assert.equal(speedStrength.pointsBySlug.a.displayLabel, "—");
  assert.ok(Number.isFinite(speedStrength.pointsBySlug.a.coord));
  const domain = computeAutoDomain([1, 100], speedStrength.effectiveBaselineMax, speedStrength.maxCap);
  assert.equal(domain.max, 100);

  // 最高分占比 with all-zero scores -> max = 0, label "—", safe finite coord 0.
  const zeroModels: RankingModel[] = [
    { slug: "z1", name: "Z1", vendor: "V", hidden: false, score: 0, rank: 1, scoredCount: 1, scores: { "3": 0 }, skips: [] },
  ];
  const zeroDisplays = boardDisplays(dims, zeroModels);
  const shareAxes = buildRankingsAxes(dims, zeroModels, { percentage: true, maxShare: true }, zeroDisplays, {}, false, 100);
  const compShare = shareAxes[0];
  assert.equal(compShare.pointsBySlug.z1.displayLabel, "—");
  assert.equal(compShare.pointsBySlug.z1.coord, 0);
});
