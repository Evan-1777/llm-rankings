// Package domain contains pure scoring and ranking rules.
package domain

import (
	"math"
	"sort"
	"strings"
)

// Dimension is an enabled scoring axis with its global weight.
type Dimension struct {
	ID     int64
	Name   string
	Weight int
	// BaselineMax converts scores into percentages. Nil derives the baseline
	// from the highest valid score inside the ranking snapshot.
	BaselineMax *float64
}

// Model is the minimal model identity needed for ranking.
type Model struct {
	ID     int64
	Slug   string
	Name   string
	Vendor string
	Hidden bool
}

// Score is a stored rating.
type Score struct {
	ModelID     int64
	DimensionID int64
	Value       float64
}

// ImputationMode determines how skipped or unrated dimensions are converted.
type ImputationMode string

const (
	ImputeExclude   ImputationMode = "exclude"
	ImputeMedianPct ImputationMode = "median_pct"
	ImputeMeanPct   ImputationMode = "mean_pct"
)

// ImputationPolicy configures an imputation mode and its 0–100 percentage multiplier.
type ImputationPolicy struct {
	Mode    ImputationMode
	Percent float64
}

// DefaultSkipPolicy returns the legacy default skip policy (60th percentile, matching legacy P60).
func DefaultSkipPolicy() ImputationPolicy {
	return ImputationPolicy{Mode: ImputeMedianPct, Percent: 60}
}

// DefaultUnratedPolicy returns the default unrated policy (excluded from denominator).
func DefaultUnratedPolicy() ImputationPolicy {
	return ImputationPolicy{Mode: ImputeExclude, Percent: 0}
}

// ValidImputationMode reports whether mode is one of the supported imputation modes.
func ValidImputationMode(mode string) bool {
	switch ImputationMode(mode) {
	case ImputeExclude, ImputeMedianPct, ImputeMeanPct:
		return true
	default:
		return false
	}
}

func normalizePolicy(p, def ImputationPolicy) ImputationPolicy {
	if p.Mode == "" {
		return def
	}
	if !ValidImputationMode(string(p.Mode)) {
		return def
	}
	if p.Mode == ImputeExclude {
		return ImputationPolicy{Mode: ImputeExclude, Percent: 0}
	}
	pct := p.Percent
	if math.IsNaN(pct) || math.IsInf(pct, 0) || pct < 0 {
		pct = 0
	} else if pct > 100 {
		pct = 100
	}
	return ImputationPolicy{Mode: p.Mode, Percent: pct}
}

// Skip marks a dimension a model does not use. Its composite contribution is
// governed by the edition's SkipPolicy.
type Skip struct {
	ModelID     int64
	DimensionID int64
}

// Input is the complete snapshot used for one ranking calculation.
type Input struct {
	Dimensions    []Dimension
	Models        []Model
	Scores        []Score
	Skips         []Skip
	SkipPolicy    ImputationPolicy
	UnratedPolicy ImputationPolicy
}

// Row is one model's computed result. DimensionScores keeps every stored
// rating, including on skipped dimensions, so the editor can restore a value
// after a skip is cleared; ScoredCount only counts the dimensions that carry
// weight and are actually rated.
type Row struct {
	Model
	Score           *float64
	Rank            int
	ScoredCount     int
	DimensionScores map[int64]float64
}

// Result is the ordered ranking.
type Result struct {
	Rows        []Row
	TotalWeight int
	// EffectiveBaselines maps every dimension with a usable baseline to the
	// value used for conversion. Dimensions without a fixed baseline and
	// without any valid score are absent.
	EffectiveBaselines map[int64]float64
	// SkipMedians maps every numeric dimension to the converted value a skipped
	// dimension contributes to a composite score; omitted when SkipPolicy is exclude.
	SkipMedians map[int64]float64
	// UnratedValues maps every numeric dimension to the converted value an unrated
	// dimension contributes to a participating model; omitted when UnratedPolicy is exclude.
	UnratedValues map[int64]float64
}

// Compute ranks models with the edition's dimension weights and imputation policies.
// Dimensions with weight 0 keep their stored values in DimensionScores but stay
// out of the composite score and ordering. Completely unparticipating models
// (no rated or skipped positive-weight dimension) never receive a score or rank
// under any unrated policy. Hidden models are scored the same way, sorted after
// every visible model and never receive a rank.
func Compute(in Input) Result {
	weights := make(map[int64]int, len(in.Dimensions))
	known := make(map[int64]bool, len(in.Dimensions))
	totalWeight := 0
	for _, d := range in.Dimensions {
		known[d.ID] = true
		if d.Weight > 0 {
			weights[d.ID] = d.Weight
			totalWeight += d.Weight
		}
	}

	skipPolicy := normalizePolicy(in.SkipPolicy, DefaultSkipPolicy())
	unratedPolicy := normalizePolicy(in.UnratedPolicy, DefaultUnratedPolicy())
	baselines := EffectiveBaselines(in.Dimensions, in.Models, in.Scores)
	skips := skipIndex(in.Skips)
	skipMedians := imputedValues(in.Dimensions, in.Models, in.Scores, skips, baselines, skipPolicy)
	unratedValues := imputedValues(in.Dimensions, in.Models, in.Scores, skips, baselines, unratedPolicy)

	scoresByModel := make(map[int64]map[int64]float64, len(in.Models))
	for _, sc := range in.Scores {
		if !known[sc.DimensionID] || !validScore(sc.Value) {
			continue
		}
		if scoresByModel[sc.ModelID] == nil {
			scoresByModel[sc.ModelID] = make(map[int64]float64)
		}
		scoresByModel[sc.ModelID][sc.DimensionID] = sc.Value
	}

	// Accumulate in stable id order so the display order never changes the
	// floating-point result.
	ordered := make([]Dimension, len(in.Dimensions))
	copy(ordered, in.Dimensions)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].ID < ordered[j].ID })

	visible := make([]Row, 0, len(in.Models))
	hidden := make([]Row, 0, len(in.Models))
	for _, m := range in.Models {
		row := Row{Model: m, DimensionScores: map[int64]float64{}}
		participating := false
		for _, dimension := range ordered {
			value, scored := scoresByModel[m.ID][dimension.ID]
			skipped := skips[m.ID][dimension.ID]
			if scored {
				row.DimensionScores[dimension.ID] = value
			}
			if _, weighted := weights[dimension.ID]; weighted && (scored || skipped) {
				participating = true
			}
		}

		scoredWeight := 0
		weightedSum := 0.0
		if totalWeight > 0 && participating {
			for _, dimension := range ordered {
				weight, weighted := weights[dimension.ID]
				if !weighted {
					continue
				}
				value, scored := scoresByModel[m.ID][dimension.ID]
				skipped := skips[m.ID][dimension.ID]

				var converted float64
				var include bool
				switch {
				case skipped:
					converted, include = skipMedians[dimension.ID]
				case scored:
					include = true
					if baselines[dimension.ID] > 0 {
						converted = value / baselines[dimension.ID] * 100
					}
					row.ScoredCount++
				default:
					converted, include = unratedValues[dimension.ID]
				}
				if !include {
					continue
				}
				scoredWeight += weight
				// Normalize before multiplying so finite extreme values cannot overflow.
				weightedSum += (float64(weight) / float64(totalWeight)) * converted
			}
		}
		if totalWeight > 0 && scoredWeight > 0 {
			score := weightedSum / (float64(scoredWeight) / float64(totalWeight))
			row.Score = &score
		}
		if m.Hidden {
			hidden = append(hidden, row)
		} else {
			visible = append(visible, row)
		}
	}

	sortRows(visible)
	sortRows(hidden)
	rows := append(visible, hidden...)

	rank := 0
	for i := range rows {
		if rows[i].Hidden || rows[i].Score == nil {
			continue
		}
		rank++
		rows[i].Rank = rank
	}

	return Result{
		Rows:               rows,
		TotalWeight:        totalWeight,
		EffectiveBaselines: baselines,
		SkipMedians:        skipMedians,
		UnratedValues:      unratedValues,
	}
}

// imputedValues resolves per-dimension imputed values using monotonic four-anchor
// percentile interpolation (ImputeMedianPct) or arithmetic mean multiplied by
// policy.Percent / 100 (ImputeMeanPct) over valid unskipped ratings.
// Returns an empty map when policy.Mode is ImputeExclude.
func imputedValues(dimensions []Dimension, models []Model, scores []Score, skips map[int64]map[int64]bool, baselines map[int64]float64, policy ImputationPolicy) map[int64]float64 {
	if policy.Mode == ImputeExclude {
		return map[int64]float64{}
	}
	inSnapshot := make(map[int64]bool, len(models))
	for _, m := range models {
		inSnapshot[m.ID] = true
	}
	ratings := make(map[int64][]float64, len(dimensions))
	for _, sc := range scores {
		if !inSnapshot[sc.ModelID] || skips[sc.ModelID][sc.DimensionID] || !validScore(sc.Value) {
			continue
		}
		ratings[sc.DimensionID] = append(ratings[sc.DimensionID], sc.Value)
	}

	out := make(map[int64]float64, len(dimensions))
	for _, d := range dimensions {
		vals := ratings[d.ID]
		if len(vals) == 0 {
			out[d.ID] = 0
			continue
		}
		converted := make([]float64, 0, len(vals))
		baseline := baselines[d.ID]
		for _, value := range vals {
			if baseline > 0 {
				converted = append(converted, value/baseline*100)
			} else {
				converted = append(converted, 0)
			}
		}
		var imputed float64
		switch policy.Mode {
		case ImputeMedianPct:
			sort.Float64s(converted)
			imputed = percentileValue(converted, policy.Percent)
		case ImputeMeanPct:
			sum := 0.0
			for _, v := range converted {
				sum += v
			}
			imputed = (sum / float64(len(converted))) * (policy.Percent / 100)
		}
		if math.IsNaN(imputed) || math.IsInf(imputed, 0) {
			imputed = 0
		}
		out[d.ID] = imputed
	}
	return out
}

// percentileValue interpolates monotonically across four percentile anchors on
// ascending values: 0% -> min, 50% -> standard median, 60% -> sorted[(n*6)/10]
// (preserving legacy P60), and 100% -> max.
func percentileValue(sorted []float64, pct float64) float64 {
	n := len(sorted)
	if n == 0 {
		return 0
	}
	if math.IsNaN(pct) {
		return sorted[0]
	}
	if n == 1 || pct <= 0 {
		return sorted[0]
	}
	if pct >= 100 {
		return sorted[n-1]
	}
	pos50 := float64(n-1) / 2
	pos60 := float64((n * 6) / 10)
	pos100 := float64(n - 1)
	var pos float64
	switch {
	case pct <= 50:
		pos = (pct / 50) * pos50
	case pct <= 60:
		pos = pos50 + ((pct-50)/10)*(pos60-pos50)
	default:
		pos = pos60 + ((pct-60)/40)*(pos100-pos60)
	}
	lo := int(math.Floor(pos))
	if lo >= n-1 {
		return sorted[n-1]
	}
	frac := pos - float64(lo)
	return sorted[lo] + frac*(sorted[lo+1]-sorted[lo])
}

// skipIndex groups skips by model for the composite loop.
func skipIndex(skips []Skip) map[int64]map[int64]bool {
	out := make(map[int64]map[int64]bool, len(skips))
	for _, skip := range skips {
		if out[skip.ModelID] == nil {
			out[skip.ModelID] = make(map[int64]bool)
		}
		out[skip.ModelID][skip.DimensionID] = true
	}
	return out
}

// EffectiveBaselines resolves the baseline of every dimension: the configured
// value wins; otherwise the highest valid score inside the snapshot is used.
// Hidden models participate, scores from models outside the snapshot (archived
// ones in practice) are ignored, and the result never contains a dimension
// without a usable baseline.
func EffectiveBaselines(dimensions []Dimension, models []Model, scores []Score) map[int64]float64 {
	known := make(map[int64]bool, len(dimensions))
	for _, d := range dimensions {
		known[d.ID] = true
	}
	inSnapshot := make(map[int64]bool, len(models))
	for _, m := range models {
		inSnapshot[m.ID] = true
	}
	highest := make(map[int64]float64, len(dimensions))
	scored := make(map[int64]bool, len(dimensions))
	for _, sc := range scores {
		if !known[sc.DimensionID] || !inSnapshot[sc.ModelID] || !validScore(sc.Value) {
			continue
		}
		if !scored[sc.DimensionID] || sc.Value > highest[sc.DimensionID] {
			highest[sc.DimensionID] = sc.Value
		}
		scored[sc.DimensionID] = true
	}

	out := make(map[int64]float64, len(dimensions))
	for _, d := range dimensions {
		if d.BaselineMax != nil && validBaseline(*d.BaselineMax) {
			out[d.ID] = *d.BaselineMax
			continue
		}
		if scored[d.ID] {
			out[d.ID] = highest[d.ID]
		}
	}
	return out
}

func validScore(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 0
}

func validBaseline(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value > 0
}

func sortRows(rows []Row) {
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if (a.Score == nil) != (b.Score == nil) {
			return a.Score != nil
		}
		if a.Score != nil && *a.Score != *b.Score {
			return *a.Score > *b.Score
		}
		an, bn := strings.ToLower(a.Name), strings.ToLower(b.Name)
		if an != bn {
			return an < bn
		}
		return a.Slug < b.Slug
	})
}
