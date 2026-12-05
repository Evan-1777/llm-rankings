import assert from "node:assert/strict";
import test from "node:test";
import { computeNeighborDeltas, placeModelAtScore, snapAxisScore, updateNodeScore, type AxisState } from "./axisEdit.ts";
import {
  computeAutoDomain,
  computeDenseClusterRange,
  computeSkipMedianRawScore,
  layoutHorizontalAxis,
  pickAxisTicks,
} from "./axisLayout.ts";

test("snapAxisScore snaps to 0.1 or 0.5 with floor clamp and tiedSlugs", () => {
  const existing = { "m-a": 8.5, "m-b": 8.5, "m-c": 8.0 };
  const s1 = snapAxisScore(8.46, false, existing);
  assert.equal(s1.score, 8.5);
  assert.deepEqual(s1.tiedSlugs, ["m-a", "m-b"]);

  const s2 = snapAxisScore(8.3, true, existing);
  assert.equal(s2.score, 8.5);
  assert.deepEqual(s2.tiedSlugs, ["m-a", "m-b"]);

  const s3 = snapAxisScore(8.2, true, existing);
  assert.equal(s3.score, 8.0);
  assert.deepEqual(s3.tiedSlugs, ["m-c"]);

  const floored = snapAxisScore(-0.4, false, existing);
  assert.equal(floored.score, 0);
});

test("placeModelAtScore inserts and re-sorts while clearing skip", () => {
  const initial: AxisState = {
    order: ["a", "b"],
    scores: { a: 9.0, b: 8.0 },
    skips: { c: true },
    anchorSlug: null,
  };
  const next = placeModelAtScore(initial, "c", 8.5, {
    a: { name: "Alpha", slug: "a" },
    b: { name: "Beta", slug: "b" },
    c: { name: "Gamma", slug: "c" },
  });
  assert.deepEqual(next.order, ["a", "c", "b"]);
  assert.equal(next.scores.c, 8.5);
  assert.equal(next.skips.c, false);

  const deltas = computeNeighborDeltas(next, "c");
  assert.equal(deltas.leftSlug, "b");
  assert.equal(deltas.leftDelta, 0.5);
  assert.equal(deltas.rightSlug, "a");
  assert.equal(deltas.rightDelta, 0.5);
  assert.deepEqual(deltas.tiedWith, []);
});

test("anchored updateNodeScore enforces 0.0 floor with accurate minAllowed", () => {
  const state: AxisState = {
    order: ["top", "mid", "low"],
    scores: { top: 8.5, mid: 6.0, low: 1.5 },
    skips: {},
    anchorSlug: "mid",
  };
  const blocked = updateNodeScore(state, "mid", 4.0);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.minAllowed, 4.5);
  }
  const exactFloor = updateNodeScore(state, "mid", 4.5);
  assert.equal(exactFloor.ok, true);
  if (exactFloor.ok) {
    assert.deepEqual(exactFloor.state.scores, { top: 7.0, mid: 4.5, low: 0 });
  }
});

test("computeDenseClusterRange isolates tight head cluster from tail outlier", () => {
  const scores = [2.5, 8.2, 8.3, 8.4, 8.5, 8.5, 8.5, 8.6, 8.6, 8.7];
  const domain = computeAutoDomain(scores, 8.7);
  assert.ok(domain.min < 2.5 && domain.max >= 8.7);

  const cluster = computeDenseClusterRange(scores);
  assert.ok(cluster != null);
  assert.ok(cluster.min >= 7.5 && cluster.min <= 8.2);
  assert.ok(cluster.max >= 8.7 && cluster.max <= 9.2);

  assert.equal(computeDenseClusterRange([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), null);
});

test("layoutHorizontalAxis enforces zero 2D overlap including multi-row ties adjacent to nearby clusters", () => {
  const order = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "tail"];
  const scores: Record<string, number> = {
    m1: 8.6,
    m2: 8.6,
    m3: 8.5,
    m4: 8.5,
    m5: 8.5,
    m6: 8.4,
    m7: 8.3,
    m8: 8.2,
    m9: 8.2,
    tail: 2.5,
  };
  const labelWidth = 128;
  const minGapX = 8;

  for (const [viewMin, viewMax] of [
    [2.0, 9.2],
    [8.0, 8.9],
  ]) {
    const layout = layoutHorizontalAxis({
      order,
      scores,
      viewMin,
      viewMax,
      plotWidth: 1000,
      labelWidth,
      minGapX,
    });

    // All ties at 8.5 share exact x and distinct contiguous lanes.
    const tied85 = layout.items.filter((item) => item.score === 8.5);
    assert.equal(tied85.length, 3);
    assert.equal(new Set(tied85.map((item) => item.x)).size, 1);
    assert.equal(new Set(tied85.map((item) => item.lane)).size, 3);

    // Every pair of items on the same lane has strict horizontal separation >= minGapX.
    for (let i = 0; i < layout.items.length; i += 1) {
      for (let j = i + 1; j < layout.items.length; j += 1) {
        const a = layout.items[i];
        const b = layout.items[j];
        if (a.lane !== b.lane) continue;
        const dist = Math.abs(a.x - b.x);
        assert.ok(
          dist >= labelWidth + minGapX - 1e-6,
          `overlap on lane ${a.lane} between ${a.slug} (${a.x}) and ${b.slug} (${b.x})`,
        );
      }
    }

    if (viewMin === 8.0) {
      assert.equal(layout.offscreenLeft.length, 1);
      assert.equal(layout.offscreenLeft[0].slug, "tail");
      assert.equal(layout.offscreenRight.length, 0);
    }
  }
});

test("computeSkipMedianRawScore and pickAxisTicks convert accurately", () => {
  assert.equal(computeSkipMedianRawScore(80, 12.5), 10);
  assert.equal(computeSkipMedianRawScore(null, 10), null);
  const ticks = pickAxisTicks(8.0, 8.5, 6);
  assert.equal(ticks.step, 0.1);
  assert.deepEqual(ticks.major, [8, 8.1, 8.2, 8.3, 8.4, 8.5]);
});
