package domain

import (
	"math"
	"testing"
)

func dims(weights ...int) []Dimension {
	out := make([]Dimension, len(weights))
	for i, w := range weights {
		out[i] = Dimension{ID: int64(i + 1), Name: "d", Weight: w}
	}
	return out
}

func fixedDims(baseline float64, weights ...int) []Dimension {
	out := dims(weights...)
	for i := range out {
		out[i].BaselineMax = ptrFloat(baseline)
	}
	return out
}

func ptrFloat(value float64) *float64 { return &value }

func scores(modelID int64, values ...float64) []Score {
	out := make([]Score, len(values))
	for i, v := range values {
		out[i] = Score{ModelID: modelID, DimensionID: int64(i + 1), Value: v}
	}
	return out
}

func closeEnough(got, want float64) bool {
	return math.Abs(got-want) < 1e-9
}

func TestComputeWeightedAverage(t *testing.T) {
	// Fixed baselines isolate the weighting rules from the baseline source.
	in := Input{
		Dimensions: fixedDims(10, 25, 25, 25, 25),
		Models:     []Model{{ID: 1, Slug: "a", Name: "Alpha"}, {ID: 2, Slug: "b", Name: "Beta"}},
		Scores:     append(scores(1, 8, 9, 10, 7), scores(2, 8)...),
	}
	result := Compute(in)
	if result.TotalWeight != 100 {
		t.Fatalf("totalWeight = %d", result.TotalWeight)
	}
	full := result.Rows[0]
	if full.Slug != "a" || full.Score == nil || !closeEnough(*full.Score, 85) {
		t.Fatalf("full row wrong: %+v", full)
	}
	partial := result.Rows[1]
	if partial.Score == nil || !closeEnough(*partial.Score, 80) {
		t.Fatalf("partial row wrong: %+v", partial)
	}
	if full.Rank != 1 || partial.Rank != 2 {
		t.Fatalf("ranks: %d %d", full.Rank, partial.Rank)
	}
}

func TestComputeZeroWeights(t *testing.T) {
	result := Compute(Input{
		Dimensions: dims(0, 0),
		Models:     []Model{{ID: 1, Slug: "a", Name: "A"}},
		Scores:     scores(1, 10, 10),
	})
	if result.TotalWeight != 0 || result.Rows[0].Score != nil || result.Rows[0].Rank != 0 {
		t.Fatalf("zero-weight result must stay empty: %+v", result)
	}
}

func TestComputeUnscoredRowsLast(t *testing.T) {
	result := Compute(Input{
		Dimensions: dims(100),
		Models: []Model{
			{ID: 1, Slug: "unscored", Name: "A Unscored"},
			{ID: 2, Slug: "low", Name: "B Low"},
			{ID: 3, Slug: "high", Name: "C High"},
		},
		Scores: append(scores(2, 2), scores(3, 9)...),
	})
	got := []string{result.Rows[0].Slug, result.Rows[1].Slug, result.Rows[2].Slug}
	want := []string{"high", "low", "unscored"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order = %v, want %v", got, want)
		}
	}
	if result.Rows[2].Score != nil || result.Rows[2].Rank != 0 {
		t.Fatalf("unscored row must have no score/rank")
	}
}

func TestComputeTieBreakByName(t *testing.T) {
	result := Compute(Input{
		Dimensions: dims(50, 50),
		Models: []Model{
			{ID: 1, Slug: "full", Name: "Zeta"},
			{ID: 2, Slug: "partial", Name: "Alpha"},
			{ID: 3, Slug: "partial-b", Name: "Beta"},
		},
		Scores: []Score{
			{ModelID: 1, DimensionID: 1, Value: 8}, {ModelID: 1, DimensionID: 2, Value: 8},
			{ModelID: 2, DimensionID: 1, Value: 8}, {ModelID: 3, DimensionID: 1, Value: 8},
		},
	})
	if result.Rows[0].Slug != "partial" || result.Rows[1].Slug != "partial-b" || result.Rows[2].Slug != "full" {
		t.Fatalf("name tie-break wrong: %+v", result.Rows)
	}
}

func TestComputeTieBreakUnicodeNames(t *testing.T) {
	// Lowercased UTF-8 byte order puts 张 before 李; the frontend compareNames
	// mirrors this so the score preview cannot disagree with the saved rank.
	result := Compute(Input{
		Dimensions: dims(100),
		Models:     []Model{{ID: 1, Slug: "li", Name: "李"}, {ID: 2, Slug: "zhang", Name: "张"}},
		Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 9}, {ModelID: 2, DimensionID: 1, Value: 9}},
	})
	if result.Rows[0].Slug != "zhang" || result.Rows[1].Slug != "li" {
		t.Fatalf("unicode tie order = %s, %s", result.Rows[0].Slug, result.Rows[1].Slug)
	}
	if result.Rows[0].Rank != 1 || result.Rows[1].Rank != 2 {
		t.Fatalf("ranks = %d, %d", result.Rows[0].Rank, result.Rows[1].Rank)
	}
}

func TestComputeAutoBaselineKeepsConversionBounded(t *testing.T) {
	// With no fixed baseline the highest score becomes the baseline, so even
	// extreme inputs convert into the bounded 0–100 range.
	result := Compute(Input{
		Dimensions: dims(50, 50),
		Models:     []Model{{ID: 1, Slug: "a", Name: "A"}},
		Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 1e308}, {ModelID: 1, DimensionID: 2, Value: 1e308}},
	})
	score := *result.Rows[0].Score
	if math.IsInf(score, 0) || math.IsNaN(score) {
		t.Fatalf("weighted average overflowed: %v", score)
	}
	if !closeEnough(score, 100) {
		t.Fatalf("score = %v, want 100", score)
	}
}

func TestComputeIgnoresInvalidInput(t *testing.T) {
	result := Compute(Input{
		Dimensions: dims(50, 50),
		Models:     []Model{{ID: 1, Slug: "a", Name: "A"}},
		Scores: []Score{
			{ModelID: 1, DimensionID: 1, Value: math.NaN()},
			{ModelID: 1, DimensionID: 2, Value: 8},
			{ModelID: 1, DimensionID: 99, Value: 10},
			{ModelID: 2, DimensionID: 1, Value: 10},
		},
	})
	if !closeEnough(*result.Rows[0].Score, 100) {
		t.Fatalf("invalid inputs leaked into score: %+v", result.Rows[0])
	}
}

func TestComputeEmpty(t *testing.T) {
	result := Compute(Input{})
	if len(result.Rows) != 0 || result.TotalWeight != 0 {
		t.Fatalf("empty input = %+v", result)
	}
}
func TestComputeKeepsScoresAndRanksAcrossDisplayOrder(t *testing.T) {
	dimensions := fixedDims(10, 1, 1, 1)
	models := []Model{{ID: 1, Slug: "alpha", Name: "Alpha"}, {ID: 2, Slug: "zeta", Name: "Zeta"}}
	allScores := []Score{
		{ModelID: 1, DimensionID: 1, Value: 1},
		{ModelID: 1, DimensionID: 2, Value: 1},
		{ModelID: 1, DimensionID: 3, Value: 4},
		{ModelID: 2, DimensionID: 1, Value: 1},
		{ModelID: 2, DimensionID: 2, Value: 1},
		{ModelID: 2, DimensionID: 3, Value: 4},
	}
	rawAlphaSum := func(order []Dimension) float64 {
		sum := 0.0
		for _, dimension := range order {
			for _, sc := range allScores {
				if sc.ModelID == 1 && sc.DimensionID == dimension.ID {
					sum += (float64(dimension.Weight) / 3) * sc.Value
				}
			}
		}
		return sum
	}
	natural := []Dimension{dimensions[0], dimensions[1], dimensions[2]}
	swapped := []Dimension{dimensions[0], dimensions[2], dimensions[1]}
	if rawAlphaSum(natural) == rawAlphaSum(swapped) {
		t.Fatal("fixture must expose order-dependent summation")
	}
	snapshot := append([]Dimension(nil), natural...)

	for _, result := range []Result{
		Compute(Input{Dimensions: natural, Models: models, Scores: allScores}),
		Compute(Input{Dimensions: swapped, Models: models, Scores: allScores}),
	} {
		if len(result.Rows) != 2 {
			t.Fatalf("rows = %d", len(result.Rows))
		}
		alpha, zeta := result.Rows[0], result.Rows[1]
		if alpha.Slug != "alpha" || zeta.Slug != "zeta" {
			t.Fatalf("order = %s, %s", alpha.Slug, zeta.Slug)
		}
		if alpha.Score == nil || zeta.Score == nil || !closeEnough(*alpha.Score, 20) || !closeEnough(*zeta.Score, 20) {
			t.Fatalf("scores changed: %+v %+v", alpha, zeta)
		}
		if alpha.Rank != 1 || zeta.Rank != 2 {
			t.Fatalf("rank changed: %+v %+v", alpha, zeta)
		}
	}
	for i := range snapshot {
		if natural[i] != snapshot[i] {
			t.Fatalf("input dimensions mutated: %+v", natural)
		}
	}
}
func TestComputeHiddenModelsStayLastAndUnranked(t *testing.T) {
	visibleOnly := Compute(Input{
		Dimensions: fixedDims(10, 100),
		Models:     []Model{{ID: 1, Slug: "a", Name: "Alpha"}, {ID: 2, Slug: "b", Name: "Beta"}},
		Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 9}, {ModelID: 2, DimensionID: 1, Value: 8}},
	})
	withHidden := Compute(Input{
		Dimensions: fixedDims(10, 100),
		Models: []Model{
			{ID: 1, Slug: "a", Name: "Alpha"},
			{ID: 2, Slug: "b", Name: "Beta"},
			{ID: 3, Slug: "h", Name: "Hidden", Hidden: true},
		},
		Scores: []Score{
			{ModelID: 1, DimensionID: 1, Value: 9},
			{ModelID: 2, DimensionID: 1, Value: 8},
			{ModelID: 3, DimensionID: 1, Value: 10},
		},
	})
	if len(withHidden.Rows) != 3 || withHidden.Rows[2].Slug != "h" {
		t.Fatalf("hidden row must sort last: %+v", withHidden.Rows)
	}
	if withHidden.Rows[0].Rank != 1 || withHidden.Rows[1].Rank != 2 || withHidden.Rows[2].Rank != 0 {
		t.Fatalf("hidden row took a rank: %+v", withHidden.Rows)
	}
	for i := 0; i < 2; i++ {
		if visibleOnly.Rows[i].Rank != withHidden.Rows[i].Rank || *visibleOnly.Rows[i].Score != *withHidden.Rows[i].Score {
			t.Fatalf("visible rows changed when hiding a model: %+v vs %+v", visibleOnly.Rows[i], withHidden.Rows[i])
		}
	}
	if withHidden.Rows[2].Score == nil {
		t.Fatal("hidden model must still be scored")
	}
}

func TestComputeAutoBaselineIncludesHiddenModels(t *testing.T) {
	result := Compute(Input{
		Dimensions: dims(100),
		Models: []Model{
			{ID: 1, Slug: "a", Name: "Alpha"},
			{ID: 2, Slug: "b", Name: "Beta"},
			{ID: 3, Slug: "h", Name: "Hidden", Hidden: true},
		},
		Scores: []Score{
			{ModelID: 1, DimensionID: 1, Value: 9},
			{ModelID: 2, DimensionID: 1, Value: 8},
			{ModelID: 3, DimensionID: 1, Value: 10},
		},
	})
	if !closeEnough(result.EffectiveBaselines[1], 10) {
		t.Fatalf("hidden model must set the baseline: %+v", result.EffectiveBaselines)
	}
	bySlug := make(map[string]Row, len(result.Rows))
	for _, row := range result.Rows {
		bySlug[row.Slug] = row
	}
	if !closeEnough(*bySlug["a"].Score, 90) || !closeEnough(*bySlug["b"].Score, 80) {
		t.Fatalf("visible scores must use the hidden maximum: %+v", bySlug)
	}
}

func TestComputeZeroWeightDimensionStaysVisibleOnly(t *testing.T) {
	result := Compute(Input{
		Dimensions: fixedDims(10, 100, 0),
		Models:     []Model{{ID: 1, Slug: "a", Name: "A"}},
		Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 9}, {ModelID: 1, DimensionID: 2, Value: 10}},
	})
	row := result.Rows[0]
	if row.Score == nil || !closeEnough(*row.Score, 90) || row.Rank != 1 || result.TotalWeight != 100 {
		t.Fatalf("zero-weight dimension changed scoring: %+v", row)
	}
	if row.DimensionScores[2] != 10 {
		t.Fatalf("zero-weight value missing from the display snapshot: %+v", row.DimensionScores)
	}
}

func TestEffectiveBaselinesPrefersFixedAndOmitsUnscored(t *testing.T) {
	dimensions := []Dimension{
		{ID: 1, Name: "Fixed", Weight: 50, BaselineMax: ptrFloat(4)},
		{ID: 2, Name: "Auto", Weight: 50},
		{ID: 3, Name: "Idle", Weight: 0},
	}
	models := []Model{{ID: 1, Slug: "a", Name: "A"}, {ID: 2, Slug: "b", Name: "B"}}
	got := EffectiveBaselines(dimensions, models, []Score{
		{ModelID: 1, DimensionID: 1, Value: 9},
		{ModelID: 1, DimensionID: 2, Value: 3},
		{ModelID: 2, DimensionID: 2, Value: 7},
	})
	if !closeEnough(got[1], 4) {
		t.Fatalf("fixed baseline must ignore scores: %v", got[1])
	}
	if !closeEnough(got[2], 7) {
		t.Fatalf("auto baseline must take the highest score: %v", got[2])
	}
	if _, ok := got[3]; ok {
		t.Fatalf("unscored dimension must be absent: %v", got)
	}
}

func TestComputeAutoBaselineTracksHighestScore(t *testing.T) {
	build := func(highest float64) Result {
		return Compute(Input{
			Dimensions: dims(100),
			Models:     []Model{{ID: 1, Slug: "a", Name: "A"}, {ID: 2, Slug: "b", Name: "B"}},
			Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 8}, {ModelID: 2, DimensionID: 1, Value: highest}},
		})
	}
	scoreOf := func(result Result, slug string) float64 {
		for _, row := range result.Rows {
			if row.Slug == slug {
				return *row.Score
			}
		}
		t.Fatalf("missing row %s", slug)
		return 0
	}
	if got := scoreOf(build(10), "a"); !closeEnough(got, 80) {
		t.Fatalf("auto baseline 10: score = %v, want 80", got)
	}
	if got := scoreOf(build(16), "a"); !closeEnough(got, 50) {
		t.Fatalf("auto baseline 16: score = %v, want 50", got)
	}
}

func TestComputeFixedBaselineIgnoresHigherScores(t *testing.T) {
	build := func(highest float64) Result {
		return Compute(Input{
			Dimensions: fixedDims(10, 100),
			Models:     []Model{{ID: 1, Slug: "a", Name: "A"}, {ID: 2, Slug: "b", Name: "B"}},
			Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 8}, {ModelID: 2, DimensionID: 1, Value: highest}},
		})
	}
	scoreOf := func(result Result, slug string) float64 {
		for _, row := range result.Rows {
			if row.Slug == slug {
				return *row.Score
			}
		}
		t.Fatalf("missing row %s", slug)
		return 0
	}
	if got := scoreOf(build(9), "a"); !closeEnough(got, 80) {
		t.Fatalf("fixed baseline with score 9: score = %v, want 80", got)
	}
	if got := scoreOf(build(20), "a"); !closeEnough(got, 80) {
		t.Fatalf("fixed baseline with score 20: score = %v, want 80", got)
	}
}

func TestComputeScoresAboveBaselineExceedHundred(t *testing.T) {
	result := Compute(Input{
		Dimensions: fixedDims(5, 100),
		Models:     []Model{{ID: 1, Slug: "a", Name: "A"}},
		Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 8}},
	})
	if !closeEnough(*result.Rows[0].Score, 160) {
		t.Fatalf("score = %v, want 160", *result.Rows[0].Score)
	}
}

func TestComputeAllZeroDimensionScoresZero(t *testing.T) {
	result := Compute(Input{
		Dimensions: dims(100),
		Models:     []Model{{ID: 1, Slug: "a", Name: "A"}},
		Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 0}},
	})
	if baseline, ok := result.EffectiveBaselines[1]; !ok || baseline != 0 {
		t.Fatalf("all-zero dimension must have baseline 0: %+v", result.EffectiveBaselines)
	}
	if result.Rows[0].Score == nil || *result.Rows[0].Score != 0 {
		t.Fatalf("score = %+v, want 0", result.Rows[0].Score)
	}
}

func TestEffectiveBaselinesIgnoresScoresOutsideSnapshot(t *testing.T) {
	got := EffectiveBaselines(
		dims(100),
		[]Model{{ID: 1, Slug: "a", Name: "A"}},
		[]Score{{ModelID: 1, DimensionID: 1, Value: 8}, {ModelID: 2, DimensionID: 1, Value: 20}},
	)
	if !closeEnough(got[1], 8) {
		t.Fatalf("archived model score must not raise the baseline: %v", got[1])
	}
}

/* ---------------------- 维度组与跳过共享夹具（TASK-006） ---------------------- */

// skipFixture is the hand table shared with web/src/domain/ranking.test.ts:
// dimension 1 Reasoning (w40) and 2 Coding (w20) form the display group "Core",
// 3 Writing (w30) is "Craft" and 4 Speed (w10) stays ungrouped; groups are a
// display concern and live only in TS, so Go pins the values it owns while the
// frontend fixture carries the same ratings, skips and skip medians.
// Skip medians (60th percentile P60) d1..d4 = 80/60/90/70 give the
// composites charlie 79 (4 rated), delta 78 (every dimension skipped),
// alpha 67 (d2 skipped inside Core), bravo 63 (d1 skipped while holding that
// dimension's highest rating), and the hidden echo 87, whose rating decides
// d1's skip median.
func skipFixture() Input {
	return Input{
		Dimensions: fixedDims(10, 40, 20, 30, 10),
		Models: []Model{
			{ID: 1, Slug: "alpha", Name: "Alpha"},
			{ID: 2, Slug: "bravo", Name: "Bravo"},
			{ID: 3, Slug: "charlie", Name: "Charlie"},
			{ID: 4, Slug: "delta", Name: "Delta"},
			{ID: 5, Slug: "echo", Name: "Echo", Hidden: true},
		},
		Scores: []Score{
			{ModelID: 1, DimensionID: 1, Value: 6},
			{ModelID: 1, DimensionID: 2, Value: 5},
			{ModelID: 1, DimensionID: 3, Value: 9},
			{ModelID: 1, DimensionID: 4, Value: 4},
			{ModelID: 2, DimensionID: 1, Value: 10},
			{ModelID: 2, DimensionID: 2, Value: 4},
			{ModelID: 2, DimensionID: 3, Value: 6},
			{ModelID: 2, DimensionID: 4, Value: 5},
			{ModelID: 3, DimensionID: 1, Value: 9},
			{ModelID: 3, DimensionID: 2, Value: 6},
			{ModelID: 3, DimensionID: 3, Value: 8},
			{ModelID: 3, DimensionID: 4, Value: 7},
			{ModelID: 4, DimensionID: 1, Value: 7},
			{ModelID: 4, DimensionID: 2, Value: 3},
			{ModelID: 4, DimensionID: 3, Value: 5},
			{ModelID: 4, DimensionID: 4, Value: 2},
			{ModelID: 5, DimensionID: 1, Value: 8},
			{ModelID: 5, DimensionID: 2, Value: 8},
			{ModelID: 5, DimensionID: 3, Value: 10},
			{ModelID: 5, DimensionID: 4, Value: 9},
		},
		Skips: []Skip{
			{ModelID: 1, DimensionID: 2},
			{ModelID: 2, DimensionID: 1},
			{ModelID: 4, DimensionID: 1},
			{ModelID: 4, DimensionID: 2},
			{ModelID: 4, DimensionID: 3},
			{ModelID: 4, DimensionID: 4},
		},
	}
}

func skipRow(t *testing.T, result Result, slug string) Row {
	t.Helper()
	for _, row := range result.Rows {
		if row.Slug == slug {
			return row
		}
	}
	t.Fatalf("missing row %q", slug)
	return Row{}
}

func TestComputeSkipMediansUseUnskippedCandidates(t *testing.T) {
	result := Compute(skipFixture())
	want := map[int64]float64{1: 80, 2: 60, 3: 90, 4: 70}
	for id, value := range want {
		if !closeEnough(result.SkipMedians[id], value) {
			t.Fatalf("skip median of dimension %d = %v, want %v", id, result.SkipMedians[id], value)
		}
	}

	// bravo holds dimension 1's highest rating (10) and skips it; the rating
	// stays out of the candidates, so the 60th percentile stays 80 instead of 90.
	rated := skipFixture()
	kept := make([]Skip, 0, len(rated.Skips))
	for _, skip := range rated.Skips {
		if skip.ModelID == 2 && skip.DimensionID == 1 {
			continue
		}
		kept = append(kept, skip)
	}
	rated.Skips = kept
	if got := Compute(rated).SkipMedians[1]; !closeEnough(got, 90) {
		t.Fatalf("skipped rating leaked into the candidates: d1 = %v, want 90", got)
	}

	// The hidden model decides the median: without echo d1 has [60, 90] and P60 picks 90.
	visible := skipFixture()
	visible.Models = visible.Models[:4]
	scores := make([]Score, 0, len(visible.Scores))
	for _, score := range visible.Scores {
		if score.ModelID != 5 {
			scores = append(scores, score)
		}
	}
	visible.Scores = scores
	if got := Compute(visible).SkipMedians[1]; !closeEnough(got, 90) {
		t.Fatalf("hidden model must set the median: d1 = %v, want 90", got)
	}
}

func TestComputeSkipReplacesRatingAndKeepsWeight(t *testing.T) {
	rated := skipFixture()
	rated.Skips = nil
	plain := Compute(rated)
	skipped := Compute(skipFixture())

	// alpha rates d2 at 5 (50%) and skips it, taking the 60th percentile 60 instead:
	// 65 -> 67 while the weight denominator stays untouched.
	if got := skipRow(t, plain, "alpha"); got.Score == nil || !closeEnough(*got.Score, 65) {
		t.Fatalf("unskipped alpha = %+v, want 65", got)
	}
	if got := skipRow(t, skipped, "alpha"); got.Score == nil || !closeEnough(*got.Score, 67) {
		t.Fatalf("skipped alpha = %+v, want 67", got)
	}
	if skipped.TotalWeight != 100 {
		t.Fatalf("skip must not shrink the weight denominator: %d", skipped.TotalWeight)
	}
}

func TestComputeSkipFixtureOrdering(t *testing.T) {
	result := Compute(skipFixture())
	want := []struct {
		slug  string
		score float64
	}{
		{"charlie", 79}, // every dimension rated
		{"delta", 78},   // every dimension skipped, still scored from P60 medians
		{"alpha", 67},   // d2 skipped inside the Core group
		{"bravo", 63},   // d1 skipped while holding its highest rating
	}
	for i, expected := range want {
		row := result.Rows[i]
		if row.Slug != expected.slug || row.Rank != i+1 || row.Score == nil || !closeEnough(*row.Score, expected.score) {
			t.Fatalf("row %d = %+v, want %s at %.2f", i, row, expected.slug, expected.score)
		}
	}
	hidden := result.Rows[4]
	if !hidden.Hidden || hidden.Slug != "echo" || hidden.Rank != 0 || hidden.Score == nil || !closeEnough(*hidden.Score, 87) {
		t.Fatalf("hidden row = %+v", hidden)
	}
}

func TestComputeScoredCountDropsSkippedDimensions(t *testing.T) {
	result := Compute(skipFixture())
	want := map[string]int{"alpha": 3, "bravo": 3, "charlie": 4, "delta": 0, "echo": 4}
	for slug, count := range want {
		if got := skipRow(t, result, slug).ScoredCount; got != count {
			t.Fatalf("%s scored count = %d, want %d", slug, got, count)
		}
	}
}

func TestImputationModesAndUnratedAntiPollution(t *testing.T) {
	// Odd [65, 80, 95] (6.5–9.5 band) across 0 / 50 / 60 / 100 percentiles and monotonic range.
	for _, tc := range []struct {
		pct  float64
		want float64
	}{
		{0, 65},
		{25, 72.5},
		{50, 80},
		{60, 80},
		{80, 87.5},
		{100, 95},
	} {
		odd := Compute(Input{
			Dimensions: fixedDims(10, 100),
			Models:     []Model{{ID: 1, Slug: "m1", Name: "M1"}, {ID: 2, Slug: "m2", Name: "M2"}, {ID: 3, Slug: "m3", Name: "M3"}},
			Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 6.5}, {ModelID: 2, DimensionID: 1, Value: 8.0}, {ModelID: 3, DimensionID: 1, Value: 9.5}},
			SkipPolicy: ImputationPolicy{Mode: ImputeMedianPct, Percent: tc.pct},
		})
		if !closeEnough(odd.SkipMedians[1], tc.want) {
			t.Fatalf("odd [65,80,95] at %.0f%% = %v, want %v", tc.pct, odd.SkipMedians[1], tc.want)
		}
	}
	// Even [10, 20, 40, 90]: 0% -> 10, 50% -> 30, 60% -> 40, 100% -> 90.
	for _, tc := range []struct {
		pct  float64
		want float64
	}{
		{0, 10},
		{50, 30},
		{60, 40},
		{100, 90},
	} {
		even := Compute(Input{
			Dimensions: fixedDims(100, 100),
			Models: []Model{
				{ID: 1, Slug: "m1", Name: "M1"}, {ID: 2, Slug: "m2", Name: "M2"},
				{ID: 3, Slug: "m3", Name: "M3"}, {ID: 4, Slug: "m4", Name: "M4"},
			},
			Scores: []Score{
				{ModelID: 1, DimensionID: 1, Value: 10}, {ModelID: 2, DimensionID: 1, Value: 20},
				{ModelID: 3, DimensionID: 1, Value: 40}, {ModelID: 4, DimensionID: 1, Value: 90},
			},
			SkipPolicy: ImputationPolicy{Mode: ImputeMedianPct, Percent: tc.pct},
		})
		if !closeEnough(even.SkipMedians[1], tc.want) {
			t.Fatalf("even [10,20,40,90] at %.0f%% = %v, want %v", tc.pct, even.SkipMedians[1], tc.want)
		}
	}
	// Single candidate [100] stays 100 across 0..100 percentiles, and mean_pct scales linearly.
	for _, pct := range []float64{0, 50, 60, 100} {
		single := Compute(Input{
			Dimensions: fixedDims(100, 100),
			Models:     []Model{{ID: 1, Slug: "m1", Name: "M1"}},
			Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 100}},
			SkipPolicy: ImputationPolicy{Mode: ImputeMedianPct, Percent: pct},
		})
		if !closeEnough(single.SkipMedians[1], 100) {
			t.Fatalf("single [100] at %.0f%% = %v, want 100", pct, single.SkipMedians[1])
		}
	}
	for _, tc := range []struct {
		pct  float64
		want float64
	}{
		{100, 80},
		{80, 64},
	} {
		mean := Compute(Input{
			Dimensions: fixedDims(10, 100),
			Models:     []Model{{ID: 1, Slug: "m1", Name: "M1"}, {ID: 2, Slug: "m2", Name: "M2"}},
			Scores:     []Score{{ModelID: 1, DimensionID: 1, Value: 6}, {ModelID: 2, DimensionID: 1, Value: 10}},
			SkipPolicy: ImputationPolicy{Mode: ImputeMeanPct, Percent: tc.pct},
		})
		if !closeEnough(mean.SkipMedians[1], tc.want) {
			t.Fatalf("mean_pct %.0f%% = %v, want %v", tc.pct, mean.SkipMedians[1], tc.want)
		}
	}

	// Mean policy, exclude skip, and unrated anti-pollution (including zero-weight-only model).
	res := Compute(Input{
		Dimensions: fixedDims(10, 60, 40, 0),
		Models: []Model{
			{ID: 1, Slug: "full", Name: "Full"},
			{ID: 2, Slug: "partial", Name: "Partial"},
			{ID: 3, Slug: "unrated", Name: "Unrated"},
			{ID: 4, Slug: "zero-only", Name: "ZeroOnly"},
		},
		Scores: []Score{
			{ModelID: 1, DimensionID: 1, Value: 8}, {ModelID: 1, DimensionID: 2, Value: 10},
			{ModelID: 2, DimensionID: 1, Value: 6},
			{ModelID: 4, DimensionID: 3, Value: 9},
		},
		Skips:         []Skip{{ModelID: 2, DimensionID: 3}},
		SkipPolicy:    ImputationPolicy{Mode: ImputeExclude},
		UnratedPolicy: ImputationPolicy{Mode: ImputeMeanPct, Percent: 60},
	})
	if _, ok := res.SkipMedians[1]; ok {
		t.Fatalf("exclude skip policy must omit SkipMedians key: %+v", res.SkipMedians)
	}
	if !closeEnough(res.UnratedValues[2], 60) {
		t.Fatalf("unrated 60%% mean of d2(100) = %v, want 60", res.UnratedValues[2])
	}
	// partial: d1=60 (w60), d2 unrated=60 (w40) => composite 60; unrated & zero-only stay nil/0!
	if r := skipRow(t, res, "partial"); r.Score == nil || !closeEnough(*r.Score, 60) || r.Rank != 2 {
		t.Fatalf("partial = %+v", r)
	}
	for _, slug := range []string{"unrated", "zero-only"} {
		if r := skipRow(t, res, slug); r.Score != nil || r.Rank != 0 {
			t.Fatalf("%s must remain unranked/nil under unrated imputation: %+v", slug, r)
		}
	}

	// No candidates and all-zero dimension impute 0 without NaN/Inf.
	zeroRes := Compute(Input{
		Dimensions:    dims(100),
		Models:        []Model{{ID: 1, Slug: "a", Name: "A"}, {ID: 2, Slug: "b", Name: "B"}},
		Scores:        []Score{{ModelID: 1, DimensionID: 1, Value: 0}},
		Skips:         []Skip{{ModelID: 2, DimensionID: 1}},
		SkipPolicy:    ImputationPolicy{Mode: ImputeMeanPct, Percent: 80},
		UnratedPolicy: ImputationPolicy{Mode: ImputeMedianPct, Percent: 50},
	})
	if zeroRes.SkipMedians[1] != 0 || zeroRes.UnratedValues[1] != 0 {
		t.Fatalf("all-zero dimension must impute 0: skip=%v unrated=%v", zeroRes.SkipMedians[1], zeroRes.UnratedValues[1])
	}
	empty := Compute(Input{
		Dimensions: fixedDims(100, 100),
		Models:     []Model{{ID: 1, Slug: "a", Name: "A"}},
		Skips:      []Skip{{ModelID: 1, DimensionID: 1}},
	})
	if empty.SkipMedians[1] != 0 || empty.Rows[0].Score == nil || *empty.Rows[0].Score != 0 {
		t.Fatalf("skip without candidates = %+v", empty)
	}
}

func BenchmarkCompute(b *testing.B) {
	const numModels, numDims = 50, 20
	dimensions := make([]Dimension, numDims)
	for di := 0; di < numDims; di++ {
		var base *float64
		if di%3 == 0 {
			v := 100.0
			base = &v
		}
		dimensions[di] = Dimension{ID: int64(di + 1), Name: "D", Weight: 5, BaselineMax: base}
	}
	models := make([]Model, numModels)
	var allScores []Score
	var allSkips []Skip
	for mi := 0; mi < numModels; mi++ {
		models[mi] = Model{ID: int64(mi + 1), Slug: "m", Name: "M", Hidden: mi%10 == 0}
		for di := 0; di < numDims; di++ {
			if (mi+di)%13 == 0 {
				allSkips = append(allSkips, Skip{ModelID: int64(mi + 1), DimensionID: int64(di + 1)})
				continue
			}
			if (mi+di)%11 == 0 {
				continue
			}
			allScores = append(allScores, Score{
				ModelID:     int64(mi + 1),
				DimensionID: int64(di + 1),
				Value:       float64(50 + (mi*7+di*3)%50),
			})
		}
	}
	in := Input{
		Dimensions:    dimensions,
		Models:        models,
		Scores:        allScores,
		Skips:         allSkips,
		SkipPolicy:    DefaultSkipPolicy(),
		UnratedPolicy: ImputationPolicy{Mode: ImputeMeanPct, Percent: 50},
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = Compute(in)
	}
}
