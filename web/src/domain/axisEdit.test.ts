import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectAxisChanges,
  commitAxisChange,
  createAxisState,
  getAxisGaps,
  getRippleSide,
  parseAxisNumber,
  placeModelAtScore,
  placeModelOnAxis,
  previewDimensionImpact,
  removeModelFromAxis,
  toggleAnchor,
  unskipModel,
  updateGapDelta,
  updateNodeScore,
} from "./axisEdit.ts";
import type { RankingDimension, RankingModel } from "../api/types";

function makeModel(
  slug: string,
  scores: Record<string, number>,
  opts: { name?: string; skips?: number[]; hidden?: boolean } = {},
): RankingModel {
  return {
    slug,
    name: opts.name ?? slug,
    vendor: "Test",
    hidden: opts.hidden ?? false,
    score: null,
    rank: null,
    scoredCount: Object.keys(scores).length,
    scores,
    skips: opts.skips ?? [],
  };
}

const metaOf = (models: RankingModel[]) =>
  Object.fromEntries(models.map((m) => [m.slug, { name: m.name, slug: m.slug }]));

test("initializes descending order, compareNames tie-break, and keeps skipped score in baseline", () => {
  const models = [
    makeModel("b-slug", { "1": 8.0 }, { name: "Beta" }),
    makeModel("a-slug", { "1": 8.0 }, { name: "Alpha" }),
    makeModel("top", { "1": 9.2 }),
    makeModel("skipped-with-score", { "1": 7.5 }, { skips: [1] }),
    makeModel("unrated", {}),
  ];
  const { state, baseline } = createAxisState(models, 1);

  assert.deepEqual(state.order, ["top", "a-slug", "b-slug"]);
  assert.deepEqual(state.scores, { top: 9.2, "a-slug": 8.0, "b-slug": 8.0 });
  assert.equal(state.skips["skipped-with-score"], true);
  assert.equal(state.anchorSlug, null);
  assert.deepEqual(baseline["skipped-with-score"], { value: 7.5, skip: true });
  assert.deepEqual(baseline.unrated, { value: null, skip: false });
});

test("gap above anchor ripples only upward and shrinking never goes negative", () => {
  const models = [
    makeModel("a", { "1": 9.0 }),
    makeModel("b", { "1": 8.0 }),
    makeModel("c", { "1": 7.0 }),
    makeModel("d", { "1": 5.5 }),
  ];
  let { state } = createAxisState(models, 1);
  state = toggleAnchor(state, "c");

  assert.equal(getRippleSide(state, 0), "up");
  assert.equal(getRippleSide(state, 1), "up");
  assert.equal(getRippleSide(state, 2), "down");

  // Expand gap (b, c) from 1.0 to 1.6 -> a and b shift +0.6, c and d stay fixed.
  const expanded = updateGapDelta(state, 1, 1.6);
  assert.equal(expanded.ok, true);
  if (expanded.ok) {
    assert.deepEqual(expanded.state.scores, { a: 9.6, b: 8.6, c: 7.0, d: 5.5 });
    // Collapse gap (b, c) down to 0.0 -> still non-negative.
    const shrunk = updateGapDelta(expanded.state, 1, "0.0");
    assert.equal(shrunk.ok, true);
    if (shrunk.ok) {
      assert.deepEqual(shrunk.state.scores, { a: 8.0, b: 7.0, c: 7.0, d: 5.5 });
    }
  }
});

test("gap below anchor ripples only downward and rejects underflow with exact maxAllowed", () => {
  const models = [
    makeModel("a", { "1": 9.0 }),
    makeModel("b", { "1": 7.0 }),
    makeModel("c", { "1": 2.0 }),
    makeModel("d", { "1": 0.5 }),
  ];
  let { state } = createAxisState(models, 1);
  state = toggleAnchor(state, "b");

  // Gap 1 is (b=7.0, c=2.0), delta=5.0. Lowest is d=0.5, so maxAllowed = 5.5.
  const rejected = updateGapDelta(state, 1, 5.6);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.equal(rejected.maxAllowed, 5.5);
  }

  const allowed = updateGapDelta(state, 1, 5.5);
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.deepEqual(allowed.state.scores, { a: 9.0, b: 7.0, c: 1.5, d: 0.0 });
  }
});

test("unanchored gap ripples downward, supports 0.0 tie merge and re-split", () => {
  const models = [makeModel("a", { "1": 8.5 }), makeModel("b", { "1": 8.0 }), makeModel("c", { "1": 6.0 })];
  const { state } = createAxisState(models, 1);
  assert.equal(getRippleSide(state, 0), "down");

  const merged = updateGapDelta(state, 0, 0);
  assert.equal(merged.ok, true);
  if (merged.ok) {
    assert.deepEqual(merged.state.scores, { a: 8.5, b: 8.5, c: 6.5 });
    const split = updateGapDelta(merged.state, 0, 0.3);
    assert.equal(split.ok, true);
    if (split.ok) {
      assert.deepEqual(split.state.scores, { a: 8.5, b: 8.2, c: 6.2 });
    }
  }
});

test("direct node score edits: anchored shifts whole axis with minAllowed; unanchored reorders; invalid inputs rejected", () => {
  assert.equal(parseAxisNumber(""), null);
  assert.equal(parseAxisNumber("   "), null);
  assert.equal(parseAxisNumber("NaN"), null);
  assert.equal(parseAxisNumber("Infinity"), null);
  assert.equal(parseAxisNumber("-0.1"), null);
  assert.equal(parseAxisNumber("0"), 0);
  assert.equal(parseAxisNumber("7.55"), 7.6);

  const models = [
    makeModel("a", { "1": 9.0 }, { name: "Alpha" }),
    makeModel("b", { "1": 8.0 }, { name: "Beta" }),
    makeModel("c", { "1": 5.0 }, { name: "Gamma" }),
  ];
  const meta = metaOf(models);
  let { state } = createAxisState(models, 1);

  // Reject empty & negative inputs without overwriting to 0.0.
  assert.equal(updateNodeScore(state, "b", "", meta).ok, false);
  assert.equal(updateNodeScore(state, "b", "-1", meta).ok, false);
  assert.equal(updateGapDelta(state, 0, "").ok, false);

  // Anchored shift + boundary check (anchor b=8.0, lowest c=5.0 -> minAllowed=3.0).
  state = toggleAnchor(state, "b");
  const under = updateNodeScore(state, "b", 2.9, meta);
  assert.equal(under.ok, false);
  if (!under.ok) assert.equal(under.minAllowed, 3.0);

  const shifted = updateNodeScore(state, "b", 3.0, meta);
  assert.equal(shifted.ok, true);
  if (shifted.ok) {
    assert.deepEqual(shifted.state.scores, { a: 4.0, b: 3.0, c: 0.0 });
    assert.deepEqual(shifted.state.order, ["a", "b", "c"]);
  }

  // Unanchored single node edit reorders (ties broken by compareNames).
  state = toggleAnchor(state, "b");
  const moved = updateNodeScore(state, "c", 9.0, meta);
  assert.equal(moved.ok, true);
  if (moved.ok) {
    assert.deepEqual(moved.state.order, ["a", "c", "b"]);
    assert.deepEqual(moved.state.scores, { a: 9.0, c: 9.0, b: 8.0 });
  }
});

test("drag placement covers tie, wide midpoint, 0.1 merge-up, top/bottom, empty, self-drop guard and anchor preservation", () => {
  const models = [
    makeModel("a", { "1": 8.5 }),
    makeModel("b", { "1": 8.4 }),
    makeModel("c", { "1": 7.0 }),
    makeModel("d", { "1": 0.5 }),
    makeModel("u1", {}),
    makeModel("u2", {}),
    makeModel("u3", {}),
    makeModel("sk", { "1": 6.0 }, { skips: [1] }),
  ];
  const meta = metaOf(models);
  let { state } = createAxisState(models, 1);

  // Self-drop onto tie or own adjacent gaps is a strict no-op.
  assert.equal(placeModelOnAxis(state, "b", { kind: "tie", targetSlug: "b" }, 10, meta), state);
  assert.equal(placeModelOnAxis(state, "b", { kind: "between", upperSlug: "a", lowerSlug: "b" }, 10, meta), state);
  assert.equal(placeModelOnAxis(state, "b", { kind: "between", upperSlug: "b", lowerSlug: "c" }, 10, meta), state);

  // Wide gap between b(8.4) and c(7.0) -> midpoint 7.7; between a(8.5) and c(7.0) -> 7.8.
  const wide = placeModelOnAxis(state, "u1", { kind: "between", upperSlug: "b", lowerSlug: "c" }, 10, meta);
  assert.equal(wide.scores.u1, 7.7);

  // Narrow 0.1 gap between a(8.5) and b(8.4) -> merges upward at 8.5 without changing a or b.
  state = placeModelOnAxis(state, "u2", { kind: "between", upperSlug: "a", lowerSlug: "b" }, 10, meta);
  assert.equal(state.scores.a, 8.5);
  assert.equal(state.scores.u2, 8.5);
  assert.equal(state.scores.b, 8.4);
  assert.deepEqual(
    getAxisGaps(state).slice(0, 2).map((g) => g.delta),
    [0, 0.1],
  );

  // Tie onto c(7.0).
  state = placeModelOnAxis(state, "u3", { kind: "tie", targetSlug: "c" }, 10, meta);
  assert.equal(state.scores.u3, 7.0);

  // Skipped model dragged onto bottom (from 0.5 -> floor(5/2) = 0.2) clears skip.
  state = placeModelOnAxis(state, "sk", { kind: "bottom" }, 10, meta);
  assert.equal(state.skips.sk, false);
  assert.equal(state.scores.sk, 0.2);

  // Dragging anchored node within axis preserves anchorSlug.
  state = toggleAnchor(state, "d");
  state = placeModelOnAxis(state, "d", { kind: "top" }, 10, meta);
  assert.equal(state.anchorSlug, "d");
  assert.equal(state.scores.d, 9.5);

  // Empty axis placement uses baselineMax * 0.8 or 8.0 fallback.
  const emptyInit = createAxisState([makeModel("x", {})], 1).state;
  const placedBaseline = placeModelOnAxis(emptyInit, "x", { kind: "empty" }, 100, { x: { name: "x", slug: "x" } });
  assert.equal(placedBaseline.scores.x, 80);
  const placedDefault = placeModelOnAxis(emptyInit, "x", { kind: "empty" }, null, { x: { name: "x", slug: "x" } });
  assert.equal(placedDefault.scores.x, 8.0);
});

test("diff changes, partial commit progression and unskip restoration", () => {
  const models = [
    makeModel("alpha", { "1": 9.0 }),
    makeModel("beta", { "1": 8.0 }),
    makeModel("gamma", { "1": 6.5 }, { skips: [1] }),
    makeModel("delta", {}, { skips: [1] }),
    makeModel("eps", {}),
  ];
  const meta = metaOf(models);
  const { state: init, baseline } = createAxisState(models, 1);

  assert.deepEqual(collectAxisChanges(init, baseline, 1), []);

  let next = removeModelFromAxis(init, "alpha", false); // deleteScore
  next = removeModelFromAxis(next, "beta", true); // skip (retains 8.0)
  next = unskipModel(next, baseline, "gamma", meta); // restores 6.5 onto axis
  next = unskipModel(next, baseline, "delta", meta); // no retained score -> unrated pool
  next = placeModelOnAxis(next, "eps", { kind: "top" }, 10, meta); // score 6.5 + 1.0 = 7.5

  assert.equal(next.scores.gamma, 6.5);
  assert.equal(next.scores.delta, undefined);
  assert.equal(next.skips.delta, false);

  const changes = collectAxisChanges(next, baseline, 1);
  assert.deepEqual(changes, [
    { slug: "alpha", dimensionId: 1, actions: [{ kind: "deleteScore" }], value: null, skip: false },
    { slug: "beta", dimensionId: 1, actions: [{ kind: "skip" }], value: 8.0, skip: true },
    { slug: "delta", dimensionId: 1, actions: [{ kind: "unskip" }], value: null, skip: false },
    { slug: "eps", dimensionId: 1, actions: [{ kind: "score", value: 7.5 }], value: 7.5, skip: false },
    { slug: "gamma", dimensionId: 1, actions: [{ kind: "unskip" }], value: 6.5, skip: false },
  ]);

  // Partial commit leaves remaining diffs only.
  const b1 = commitAxisChange(baseline, changes[0]);
  const b2 = commitAxisChange(b1, changes[1]);
  assert.deepEqual(
    collectAxisChanges(next, b2, 1).map((c) => c.slug),
    ["delta", "eps", "gamma"],
  );
});

test("live preview aligns EffectiveBaselines, 60% skipMedian and hidden exclusion", () => {
  const dims: RankingDimension[] = [
    { id: 1, name: "Coding", weight: 50, groupName: "", baselineMax: null, effectiveBaselineMax: 10, skipMedian: 80, unratedValue: null },
    { id: 2, name: "Writing", weight: 50, groupName: "", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: 0, unratedValue: null },
  ];
  const models = [
    makeModel("m1", { "1": 10, "2": 8 }),
    makeModel("m2", { "1": 8, "2": 8 }),
    // Retained 20 on dim 1 raises automatic baseline even while skipped,
    // and is excluded from the 60% skipMedian candidates.
    makeModel("m3", { "1": 20, "2": 8 }, { skips: [1] }),
    makeModel("hid", { "1": 6, "2": 8 }, { hidden: true }),
  ];
  let { state } = createAxisState(models, 1);
  // Raise m1 to 25 (overrides baseline to 25). Active dim-1 non-skipped scores: [6, 8, 25] -> converted [24, 32, 100].
  // 60th percentile P60 = sorted[floor(3*6/10)] = sorted[1] = 32 -> m3 afterScore = (32 + 80) / 2 = 56.
  const updated = updateNodeScore(state, "m1", 25, metaOf(models));
  assert.equal(updated.ok, true);
  if (updated.ok) state = updated.state;

  const preview = previewDimensionImpact(models, dims, 1, state);
  assert.equal(preview.effectiveBaselineMax, 25);
  assert.equal(preview.skipMedian, 32);
  assert.equal(preview.bySlug.hid.afterRank, null);
  assert.equal(preview.bySlug.m3.afterScore, 56);
  assert.equal(preview.bySlug.m1.afterRank, 1);
  assert.equal(preview.rows[preview.rows.length - 1].slug, "hid");

  const preview50 = previewDimensionImpact(models, dims, 1, state, {
    skipPolicy: "median_pct",
    skipPercent: 50,
    unratedPolicy: "exclude",
    unratedPercent: 0,
  });
  assert.equal(preview50.skipMedian, 32);
  const previewMean100 = previewDimensionImpact(models, dims, 1, state, {
    skipPolicy: "mean_pct",
    skipPercent: 100,
    unratedPolicy: "exclude",
    unratedPercent: 0,
  });
  assert.equal(previewMean100.skipMedian, 52);
  assert.equal(previewMean100.bySlug.m3.afterScore, 66);

  // Also test exclude skip + 50% mean unrated policy driving an initially unrated model once rated.
  const dimsUnrated: RankingDimension[] = [
    { id: 1, name: "Coding", weight: 50, groupName: "", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: null, unratedValue: 40 },
    { id: 2, name: "Writing", weight: 50, groupName: "", baselineMax: 10, effectiveBaselineMax: 10, skipMedian: null, unratedValue: 40 },
  ];
  const modelsUnrated = [
    makeModel("m1", { "1": 10, "2": 8 }),
    makeModel("m2", { "1": 6, "2": 8 }),
    makeModel("m3", {}, { skips: [1] }),
    makeModel("u1", {}),
  ];
  let { state: uState } = createAxisState(modelsUnrated, 1);
  uState = placeModelAtScore(uState, "u1", 8, metaOf(modelsUnrated));
  const uPreview = previewDimensionImpact(modelsUnrated, dimsUnrated, 1, uState, {
    skipPolicy: "exclude",
    skipPercent: 0,
    unratedPolicy: "mean_pct",
    unratedPercent: 50,
  });
  // m1=100, m2=60, u1=80 -> mean=80 -> 50% = 40; m3 has dim 1 skipped(excluded) and dim 2 unrated(40).
  assert.equal(uPreview.skipMedian, null);
  assert.equal(uPreview.unratedValue, 40);
  assert.equal(uPreview.bySlug.u1.afterScore, (80 + 40) / 2);
  assert.equal(uPreview.bySlug.m3.afterScore, 40);
});
