import type { RankingModel } from "../api/types";

export const MAX_SCORECARD_MODELS = 5;

export type BoardExportMode = "board" | "scorecard";

export interface BoardExportState {
  selectedSlugs: string[];
  focusSlug: string | null;
  focusClearedByUser: boolean;
}

/**
 * Seeds the scorecard comparison selection from the table view's checked compare
 * models in display order, capped at MAX_SCORECARD_MODELS, placing the initial focus
 * column at index 0.
 */
export function createInitialScorecardSelection(
  models: readonly RankingModel[],
  compareSlugs: readonly string[],
): BoardExportState {
  const available = new Set(models.map((model) => model.slug));
  const seen = new Set<string>();
  const selectedSlugs: string[] = [];

  for (const slug of compareSlugs) {
    if (!available.has(slug) || seen.has(slug)) continue;
    seen.add(slug);
    selectedSlugs.push(slug);
    if (selectedSlugs.length >= MAX_SCORECARD_MODELS) break;
  }

  return {
    selectedSlugs,
    focusSlug: selectedSlugs.length > 0 ? selectedSlugs[0] : null,
    focusClearedByUser: false,
  };
}

/**
 * Toggles a model in the SSOT selectedSlugs list. Adding beyond MAX_SCORECARD_MODELS
 * is ignored; clearing all selections resets focusClearedByUser so the next pick
 * regains default focus.
 */
export function toggleScorecardModel(state: BoardExportState, slug: string): BoardExportState {
  if (state.selectedSlugs.includes(slug)) {
    const selectedSlugs = state.selectedSlugs.filter((item) => item !== slug);
    if (selectedSlugs.length === 0) {
      return {
        selectedSlugs: [],
        focusSlug: null,
        focusClearedByUser: false,
      };
    }
    const focusSlug =
      state.focusSlug === slug ? (state.focusClearedByUser ? null : selectedSlugs[0]) : state.focusSlug;
    return {
      selectedSlugs,
      focusSlug,
      focusClearedByUser: state.focusClearedByUser,
    };
  }

  if (state.selectedSlugs.length >= MAX_SCORECARD_MODELS) {
    return state;
  }

  const selectedSlugs = [...state.selectedSlugs, slug];
  const focusSlug =
    state.selectedSlugs.length === 0 && !state.focusClearedByUser ? slug : state.focusSlug;
  return {
    selectedSlugs,
    focusSlug,
    focusClearedByUser: state.focusClearedByUser,
  };
}

/**
 * Assigns an optional focus model (moving it to column index 0 in selectedSlugs),
 * or clears focus to enter equal-weight mode without changing column order.
 */
export function setScorecardFocus(state: BoardExportState, slug: string | null): BoardExportState {
  if (slug === null || slug === state.focusSlug) {
    return {
      selectedSlugs: [...state.selectedSlugs],
      focusSlug: null,
      focusClearedByUser: true,
    };
  }

  if (!state.selectedSlugs.includes(slug)) {
    return state;
  }

  return {
    selectedSlugs: [slug, ...state.selectedSlugs.filter((item) => item !== slug)],
    focusSlug: slug,
    focusClearedByUser: false,
  };
}

/**
 * Moves a selected model left (-1) or right (+1) in column order. When a focus
 * model exists, index 0 remains locked and only non-focus columns (1..n-1) shift.
 */
export function moveScorecardModel(
  state: BoardExportState,
  slug: string,
  direction: -1 | 1,
): BoardExportState {
  const index = state.selectedSlugs.indexOf(slug);
  if (index === -1) return state;

  const hasFocus = state.focusSlug !== null && state.selectedSlugs.includes(state.focusSlug);
  if (hasFocus && slug === state.focusSlug) return state;

  const minIndex = hasFocus ? 1 : 0;
  const target = index + direction;
  if (target < minIndex || target >= state.selectedSlugs.length) {
    return state;
  }

  const selectedSlugs = [...state.selectedSlugs];
  [selectedSlugs[index], selectedSlugs[target]] = [selectedSlugs[target], selectedSlugs[index]];
  return {
    selectedSlugs,
    focusSlug: state.focusSlug,
    focusClearedByUser: state.focusClearedByUser,
  };
}
