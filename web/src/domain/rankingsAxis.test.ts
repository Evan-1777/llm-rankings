import assert from "node:assert/strict";
import test from "node:test";
import type { RankingDimension, RankingModel } from "../api/types.ts";
import { boardDisplays } from "../lib/scoreEmphasis.ts";
import { computeAutoDomain, layoutHorizontalAxis, pickAxisTicks } from "./axisLayout.ts";
import {
  buildAxisModelExportData,
  buildRankingsAxes,
  computeLocalAxisDomain,
  selectAxisNeighborhood,
} from "./rankingsAxis.ts";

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

test("buildRankingsAxes never exposes weight or total-weight labels in public axis text", () => {
  const displays = boardDisplays(dims, models);
  const scenarios = [
    buildRankingsAxes(dims, models, { percentage: false, maxShare: false }, displays, {}, true, 100),
    buildRankingsAxes(dims, models, { percentage: true, maxShare: false }, displays, {}, true, 100),
    buildRankingsAxes(dims, models, { percentage: true, maxShare: true }, displays, {}, true, 100),
    buildRankingsAxes(dims, models, { percentage: false, maxShare: false }, displays, { Core: 2 }, true, 100),
  ];

  for (const axes of scenarios) {
    for (const axis of axes) {
      for (const text of [axis.title, axis.subtitle, axis.detailTitle, axis.detailKicker, axis.detailMeta]) {
        assert.doesNotMatch(text, /总?权重/);
      }
    }
    const zeroDim = axes.find((axis) => axis.key === "dim:4");
    assert.ok(zeroDim);
    assert.equal(zeroDim.weightZero, true);
    assert.equal(zeroDim.subtitle, "");
  }

  assert.equal(scenarios[0][0].subtitle, "加权平均");
  assert.equal(scenarios[1][0].subtitle, "相对强度");
  assert.equal(scenarios[2][0].subtitle, "最高分占比");
  assert.equal(scenarios[0][1].subtitle, "组综合");
  assert.equal(scenarios[3][1].subtitle, "Coding");
});

test("selectAxisNeighborhood handles mid, head, tail, small board, ties and off-axis states", () => {
  const eightModels: RankingModel[] = [
    { slug: "m1", name: "M1", vendor: "V", hidden: false, score: 90, rank: 1, scoredCount: 1, scores: { "1": 9.8 }, skips: [] },
    { slug: "m2", name: "M2", vendor: "V", hidden: false, score: 85, rank: 2, scoredCount: 1, scores: { "1": 9.2 }, skips: [] },
    { slug: "m3", name: "M3", vendor: "V", hidden: false, score: 80, rank: 3, scoredCount: 1, scores: { "1": 8.7 }, skips: [] },
    { slug: "m4", name: "M4", vendor: "V", hidden: false, score: 75, rank: 4, scoredCount: 1, scores: { "1": 8.4 }, skips: [] },
    { slug: "m5", name: "M5", vendor: "V", hidden: false, score: 70, rank: 5, scoredCount: 1, scores: { "1": 8.1 }, skips: [] },
    { slug: "m6", name: "M6", vendor: "V", hidden: false, score: 65, rank: 6, scoredCount: 1, scores: { "1": 7.6 }, skips: [] },
    { slug: "m7", name: "M7", vendor: "V", hidden: false, score: 60, rank: 7, scoredCount: 1, scores: { "1": 7.2 }, skips: [] },
    { slug: "m8", name: "M8", vendor: "V", hidden: false, score: 55, rank: 8, scoredCount: 1, scores: { "1": 6.8 }, skips: [] },
  ];
  const singleDim: RankingDimension[] = [
    { id: 1, name: "Reasoning", weight: 100, groupName: "", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: null, unratedValue: null },
  ];
  const eightAxes = buildRankingsAxes(singleDim, eightModels, { percentage: false, maxShare: false }, boardDisplays(singleDim, eightModels));
  const compAxis = eightAxes[0];

  // Mid target (idx 3 -> m2..m6)
  const mid = selectAxisNeighborhood(compAxis, "m4");
  assert.equal(mid.targetStatus, "scored");
  assert.deepEqual(mid.windowOrder, ["m2", "m3", "m4", "m5", "m6"]);
  assert.equal(mid.axisRank, 4);
  assert.equal(mid.axisTotal, 8);
  assert.equal(mid.higherOutsideCount, 1);
  assert.equal(mid.lowerOutsideCount, 2);

  // Rank 1 expands downward to 5 models
  const head = selectAxisNeighborhood(compAxis, "m1");
  assert.deepEqual(head.windowOrder, ["m1", "m2", "m3", "m4", "m5"]);
  assert.equal(head.higherOutsideCount, 0);
  assert.equal(head.lowerOutsideCount, 3);

  // Rank 8 expands upward to 5 models
  const tail = selectAxisNeighborhood(compAxis, "m8");
  assert.deepEqual(tail.windowOrder, ["m4", "m5", "m6", "m7", "m8"]);
  assert.equal(tail.higherOutsideCount, 3);
  assert.equal(tail.lowerOutsideCount, 0);

  // < 5 models shows all
  const smallModels = eightModels.slice(0, 3);
  const smallAxes = buildRankingsAxes(singleDim, smallModels, { percentage: false, maxShare: false }, boardDisplays(singleDim, smallModels));
  const small = selectAxisNeighborhood(smallAxes[0], "m2");
  assert.deepEqual(small.windowOrder, ["m1", "m2", "m3"]);
  assert.equal(small.higherOutsideCount, 0);
  assert.equal(small.lowerOutsideCount, 0);

  // 6-way tie with target at last alphabetical position still includes target
  const tiedModels: RankingModel[] = ["A", "B", "C", "D", "E", "Z-Target"].map((name, i) => ({
    slug: `t${i}`,
    name,
    vendor: "V",
    hidden: false,
    score: 80,
    rank: 1,
    scoredCount: 1,
    scores: { "1": 8.0 },
    skips: [],
  }));
  const tiedAxes = buildRankingsAxes(singleDim, tiedModels, { percentage: false, maxShare: false }, boardDisplays(singleDim, tiedModels));
  const tied = selectAxisNeighborhood(tiedAxes[0], "t5");
  assert.equal(tied.windowOrder.length, 5);
  assert.ok(tied.windowOrder.includes("t5"));

  // Skip and unrated keep reference window
  const displays = boardDisplays(dims, models);
  const subAxes = buildRankingsAxes(dims, models, { percentage: false, maxShare: false }, displays, { Core: 2 }, true, 100);
  const skipped = selectAxisNeighborhood(subAxes[1], "b");
  assert.equal(skipped.targetStatus, "skipped");
  assert.deepEqual(skipped.windowOrder, ["a"]);
  assert.equal(skipped.axisRank, null);
  assert.equal(skipped.higherOutsideCount, 0);
  assert.equal(skipped.lowerOutsideCount, 0);

  const unrated = selectAxisNeighborhood(subAxes[1], "c");
  assert.equal(unrated.targetStatus, "unrated");
  assert.deepEqual(unrated.windowOrder, ["a"]);
});

test("computeLocalAxisDomain aligns with pickAxisTicks min 0.5 span and respects maxCap", () => {
  const tiedDomain = computeLocalAxisDomain([8, 8, 8]);
  assert.equal(tiedDomain.min, 7.5);
  assert.equal(tiedDomain.max, 8.5);

  const zeroTied = computeLocalAxisDomain([0, 0]);
  assert.equal(zeroTied.min, 0);
  assert.equal(zeroTied.max, 0.5);

  // Narrow span near 100 cap pulls min inward to preserve >= 0.5 span so ticks stay inside domain
  const nearCap = computeLocalAxisDomain([99.8, 99.9], 100);
  assert.equal(nearCap.max, 100);
  assert.ok(nearCap.max - nearCap.min >= 0.5);
  const nearCapTicks = pickAxisTicks(nearCap.min, nearCap.max, 4);
  for (const tick of nearCapTicks.major) {
    assert.ok(tick <= nearCap.max + 1e-9 && tick >= nearCap.min - 1e-9);
  }

  // Tiny composite difference magnifies range while guaranteeing >= 0.5 span
  const narrow = computeLocalAxisDomain([88.12, 88.14]);
  assert.ok(narrow.max - narrow.min >= 0.5);
  assert.ok(narrow.min < 88.12 && narrow.max > 88.14);
});

test("buildAxisModelExportData forces group-composite, prioritizes weighted highlights, and omits weights", () => {
  const displays = boardDisplays(dims, models);
  const exportData = buildAxisModelExportData(
    { edition: null, totalWeight: 100, updatedAt: null, dimensions: dims, models },
    "b",
    { percentage: false, maxShare: false },
    displays,
    true,
  );
  assert.equal(exportData.slices.length, 4);
  assert.equal(exportData.slices[1].axis.key, "group:Core");
  assert.equal(exportData.slices[1].axis.activeSubDimensionId, null);
  assert.equal(exportData.summary.scoredWeightedCount, 2);
  assert.equal(exportData.summary.totalWeightedCount, 3);
  assert.equal(exportData.summary.skippedCount, 1);
  // Strongest/weakest prioritize weighted axes over zero-weight dim:4
  assert.ok(exportData.summary.strongest && exportData.summary.strongest.axisKey !== "dim:4");
  for (const slice of exportData.slices) {
    assert.doesNotMatch(slice.axis.subtitle, /总?权重/);
  }
});
