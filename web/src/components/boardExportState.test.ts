import assert from "node:assert/strict";
import test from "node:test";
import type { RankingModel } from "../api/types";
import {
  createInitialScorecardSelection,
  MAX_SCORECARD_MODELS,
  moveScorecardModel,
  setScorecardFocus,
  toggleScorecardModel,
} from "./boardExportState.ts";

function makeModels(specs: Array<{ slug: string; hidden?: boolean }>): RankingModel[] {
  return specs.map((spec, index) => ({
    slug: spec.slug,
    name: spec.slug.toUpperCase(),
    vendor: "TestVendor",
    hidden: Boolean(spec.hidden),
    score: 80 - index,
    rank: spec.hidden ? null : index + 1,
    scoredCount: 1,
    scores: { "1": 80 - index },
    skips: [],
  }));
}

test("createInitialScorecardSelection handles empty compareSlugs and caps/deduplicates up to 5 with focus at index 0", () => {
  const models = makeModels([
    { slug: "m1" },
    { slug: "m2", hidden: true },
    { slug: "m3" },
    { slug: "m4" },
    { slug: "m5" },
    { slug: "m6" },
  ]);

  const empty = createInitialScorecardSelection(models, []);
  assert.deepEqual(empty, {
    selectedSlugs: [],
    focusSlug: null,
    focusClearedByUser: false,
  });

  const compareInput = ["missing", "m2", "m1", "m2", "m3", "m4", "m5", "m6"];
  const snapshot = [...compareInput];
  const seeded = createInitialScorecardSelection(models, compareInput);
  assert.deepEqual(compareInput, snapshot, "input compareSlugs must stay immutable");
  assert.equal(seeded.selectedSlugs.length, MAX_SCORECARD_MODELS);
  assert.deepEqual(seeded.selectedSlugs, ["m2", "m1", "m3", "m4", "m5"]);
  assert.equal(seeded.focusSlug, "m2");
  assert.equal(seeded.focusClearedByUser, false);
});

test("toggleScorecardModel enforces 5-model cap, keeps immutability, and resets focusClearedByUser only when emptied", () => {
  let state = createInitialScorecardSelection(makeModels([{ slug: "a" }, { slug: "b" }]), ["a", "b"]);
  state = toggleScorecardModel(state, "c");
  state = toggleScorecardModel(state, "d");
  state = toggleScorecardModel(state, "e");
  assert.deepEqual(state.selectedSlugs, ["a", "b", "c", "d", "e"]);

  const beforeBlocked = state.selectedSlugs;
  const blocked = toggleScorecardModel(state, "f");
  assert.deepEqual(blocked.selectedSlugs, ["a", "b", "c", "d", "e"]);
  assert.strictEqual(blocked, state);
  assert.deepEqual(beforeBlocked, ["a", "b", "c", "d", "e"]);

  // Removing active focus falls back to remaining index 0 when not manually cleared.
  const withoutFocus = toggleScorecardModel(state, "a");
  assert.deepEqual(withoutFocus.selectedSlugs, ["b", "c", "d", "e"]);
  assert.equal(withoutFocus.focusSlug, "b");

  // Removing everything resets focusClearedByUser so next pick auto-focuses.
  let cleared = setScorecardFocus(withoutFocus, null);
  assert.equal(cleared.focusClearedByUser, true);
  for (const slug of ["b", "c", "d", "e"]) {
    cleared = toggleScorecardModel(cleared, slug);
  }
  assert.deepEqual(cleared, { selectedSlugs: [], focusSlug: null, focusClearedByUser: false });

  const repicked = toggleScorecardModel(cleared, "d");
  assert.deepEqual(repicked, { selectedSlugs: ["d"], focusSlug: "d", focusClearedByUser: false });
});

test("setScorecardFocus moves new focus to column 0 and clearing focus preserves column order and prevents hijacking", () => {
  const base = createInitialScorecardSelection(
    makeModels([{ slug: "a" }, { slug: "b" }, { slug: "c" }, { slug: "d" }]),
    ["a", "b", "c"],
  );

  // Move focus from "a" -> "c": "c" becomes index 0.
  const focusedC = setScorecardFocus(base, "c");
  assert.deepEqual(focusedC.selectedSlugs, ["c", "a", "b"]);
  assert.equal(focusedC.focusSlug, "c");
  assert.equal(focusedC.focusClearedByUser, false);
  assert.deepEqual(base.selectedSlugs, ["a", "b", "c"], "previous state remains immutable");

  // Reorder non-focus columns cleanly while "c" stays locked at index 0.
  const reordered = moveScorecardModel(focusedC, "a", 1);
  assert.deepEqual(reordered.selectedSlugs, ["c", "b", "a"]);

  // Clearing focus preserves ["c", "b", "a"] instead of jumping back to ["a", "b", "c"].
  const unfocused = setScorecardFocus(reordered, null);
  assert.deepEqual(unfocused.selectedSlugs, ["c", "b", "a"]);
  assert.equal(unfocused.focusSlug, null);
  assert.equal(unfocused.focusClearedByUser, true);

  // Adding another model after clearing focus does not hijack focusSlug.
  const added = toggleScorecardModel(unfocused, "d");
  assert.deepEqual(added.selectedSlugs, ["c", "b", "a", "d"]);
  assert.equal(added.focusSlug, null);
  assert.equal(added.focusClearedByUser, true);

  // Toggling same focus via setScorecardFocus(state, currentFocus) also clears focus cleanly.
  const backOn = setScorecardFocus(added, "b");
  assert.deepEqual(backOn.selectedSlugs, ["b", "c", "a", "d"]);
  const clearedViaSame = setScorecardFocus(backOn, "b");
  assert.deepEqual(clearedViaSame.selectedSlugs, ["b", "c", "a", "d"]);
  assert.equal(clearedViaSame.focusSlug, null);
});

test("moveScorecardModel locks index 0 when focused and allows full reordering when unfocused", () => {
  const focused = createInitialScorecardSelection(
    makeModels([{ slug: "a" }, { slug: "b" }, { slug: "c" }]),
    ["a", "b", "c"],
  );

  assert.deepEqual(moveScorecardModel(focused, "a", 1).selectedSlugs, ["a", "b", "c"]);
  assert.deepEqual(moveScorecardModel(focused, "b", -1).selectedSlugs, ["a", "b", "c"]);
  assert.deepEqual(moveScorecardModel(focused, "b", 1).selectedSlugs, ["a", "c", "b"]);

  const unfocused = setScorecardFocus(focused, null);
  const shiftedFirst = moveScorecardModel(unfocused, "a", 1);
  assert.deepEqual(shiftedFirst.selectedSlugs, ["b", "a", "c"]);
  const backFirst = moveScorecardModel(shiftedFirst, "c", -1);
  assert.deepEqual(backFirst.selectedSlugs, ["b", "c", "a"]);
});
