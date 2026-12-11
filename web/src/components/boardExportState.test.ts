import assert from "node:assert/strict";
import test from "node:test";
import type { RankingModel } from "../api/types";
import {
  createInitialGeminiSelection,
  MAX_GEMINI_MODELS,
  moveGeminiModel,
  setGeminiFocus,
  toggleGeminiModel,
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

test("createInitialGeminiSelection handles empty compareSlugs and caps/deduplicates up to 5 with focus at index 0", () => {
  const models = makeModels([
    { slug: "m1" },
    { slug: "m2", hidden: true },
    { slug: "m3" },
    { slug: "m4" },
    { slug: "m5" },
    { slug: "m6" },
  ]);

  const empty = createInitialGeminiSelection(models, []);
  assert.deepEqual(empty, {
    selectedSlugs: [],
    focusSlug: null,
    focusClearedByUser: false,
  });

  const compareInput = ["missing", "m2", "m1", "m2", "m3", "m4", "m5", "m6"];
  const snapshot = [...compareInput];
  const seeded = createInitialGeminiSelection(models, compareInput);
  assert.deepEqual(compareInput, snapshot, "input compareSlugs must stay immutable");
  assert.equal(seeded.selectedSlugs.length, MAX_GEMINI_MODELS);
  assert.deepEqual(seeded.selectedSlugs, ["m2", "m1", "m3", "m4", "m5"]);
  assert.equal(seeded.focusSlug, "m2");
  assert.equal(seeded.focusClearedByUser, false);
});

test("toggleGeminiModel enforces 5-model cap, keeps immutability, and resets focusClearedByUser only when emptied", () => {
  let state = createInitialGeminiSelection(makeModels([{ slug: "a" }, { slug: "b" }]), ["a", "b"]);
  state = toggleGeminiModel(state, "c");
  state = toggleGeminiModel(state, "d");
  state = toggleGeminiModel(state, "e");
  assert.deepEqual(state.selectedSlugs, ["a", "b", "c", "d", "e"]);

  const beforeBlocked = state.selectedSlugs;
  const blocked = toggleGeminiModel(state, "f");
  assert.deepEqual(blocked.selectedSlugs, ["a", "b", "c", "d", "e"]);
  assert.strictEqual(blocked, state);
  assert.deepEqual(beforeBlocked, ["a", "b", "c", "d", "e"]);

  // Removing active focus falls back to remaining index 0 when not manually cleared.
  const withoutFocus = toggleGeminiModel(state, "a");
  assert.deepEqual(withoutFocus.selectedSlugs, ["b", "c", "d", "e"]);
  assert.equal(withoutFocus.focusSlug, "b");

  // Removing everything resets focusClearedByUser so next pick auto-focuses.
  let cleared = setGeminiFocus(withoutFocus, null);
  assert.equal(cleared.focusClearedByUser, true);
  for (const slug of ["b", "c", "d", "e"]) {
    cleared = toggleGeminiModel(cleared, slug);
  }
  assert.deepEqual(cleared, { selectedSlugs: [], focusSlug: null, focusClearedByUser: false });

  const repicked = toggleGeminiModel(cleared, "d");
  assert.deepEqual(repicked, { selectedSlugs: ["d"], focusSlug: "d", focusClearedByUser: false });
});

test("setGeminiFocus moves new focus to column 0 and clearing focus preserves column order and prevents hijacking", () => {
  const base = createInitialGeminiSelection(
    makeModels([{ slug: "a" }, { slug: "b" }, { slug: "c" }, { slug: "d" }]),
    ["a", "b", "c"],
  );

  // Move focus from "a" -> "c": "c" becomes index 0.
  const focusedC = setGeminiFocus(base, "c");
  assert.deepEqual(focusedC.selectedSlugs, ["c", "a", "b"]);
  assert.equal(focusedC.focusSlug, "c");
  assert.equal(focusedC.focusClearedByUser, false);
  assert.deepEqual(base.selectedSlugs, ["a", "b", "c"], "previous state remains immutable");

  // Reorder non-focus columns cleanly while "c" stays locked at index 0.
  const reordered = moveGeminiModel(focusedC, "a", 1);
  assert.deepEqual(reordered.selectedSlugs, ["c", "b", "a"]);

  // Clearing focus preserves ["c", "b", "a"] instead of jumping back to ["a", "b", "c"].
  const unfocused = setGeminiFocus(reordered, null);
  assert.deepEqual(unfocused.selectedSlugs, ["c", "b", "a"]);
  assert.equal(unfocused.focusSlug, null);
  assert.equal(unfocused.focusClearedByUser, true);

  // Adding another model after clearing focus does not hijack focusSlug.
  const added = toggleGeminiModel(unfocused, "d");
  assert.deepEqual(added.selectedSlugs, ["c", "b", "a", "d"]);
  assert.equal(added.focusSlug, null);
  assert.equal(added.focusClearedByUser, true);

  // Toggling same focus via setGeminiFocus(state, currentFocus) also clears focus cleanly.
  const backOn = setGeminiFocus(added, "b");
  assert.deepEqual(backOn.selectedSlugs, ["b", "c", "a", "d"]);
  const clearedViaSame = setGeminiFocus(backOn, "b");
  assert.deepEqual(clearedViaSame.selectedSlugs, ["b", "c", "a", "d"]);
  assert.equal(clearedViaSame.focusSlug, null);
});

test("moveGeminiModel locks index 0 when focused and allows full reordering when unfocused", () => {
  const focused = createInitialGeminiSelection(
    makeModels([{ slug: "a" }, { slug: "b" }, { slug: "c" }]),
    ["a", "b", "c"],
  );

  assert.deepEqual(moveGeminiModel(focused, "a", 1).selectedSlugs, ["a", "b", "c"]);
  assert.deepEqual(moveGeminiModel(focused, "b", -1).selectedSlugs, ["a", "b", "c"]);
  assert.deepEqual(moveGeminiModel(focused, "b", 1).selectedSlugs, ["a", "c", "b"]);

  const unfocused = setGeminiFocus(focused, null);
  const shiftedFirst = moveGeminiModel(unfocused, "a", 1);
  assert.deepEqual(shiftedFirst.selectedSlugs, ["b", "a", "c"]);
  const backFirst = moveGeminiModel(shiftedFirst, "c", -1);
  assert.deepEqual(backFirst.selectedSlugs, ["b", "c", "a"]);
});
