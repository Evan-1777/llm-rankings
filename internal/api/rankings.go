package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"llmrank/internal/domain"
	"llmrank/internal/store"
)

type rankingSnapshot struct {
	edition    store.Edition
	result     domain.Result
	dimensions []store.Dimension
	skips      []store.Skip
	updatedAt  *time.Time
}

// loadRanking computes one edition's full board in memory for each request.
func (s *Server) loadRanking(ctx context.Context, ed store.Edition) (rankingSnapshot, error) {
	dims, err := s.store.ListDimensions(ctx, ed.ID, false)
	if err != nil {
		return rankingSnapshot{}, err
	}
	models, err := s.store.ListModelsForEdition(ctx, ed.ID)
	if err != nil {
		return rankingSnapshot{}, err
	}
	scores, err := s.store.ScoresForEdition(ctx, ed.ID)
	if err != nil {
		return rankingSnapshot{}, err
	}
	skips, err := s.store.SkipsForEdition(ctx, ed.ID)
	if err != nil {
		return rankingSnapshot{}, err
	}
	result := domain.Compute(domain.Input{
		Dimensions:    toDomainDimensions(dims),
		Models:        toDomainModels(models),
		Scores:        toDomainScores(scores),
		Skips:         toDomainSkips(skips),
		SkipPolicy:    domain.ImputationPolicy{Mode: domain.ImputationMode(ed.SkipPolicy), Percent: ed.SkipPercent},
		UnratedPolicy: domain.ImputationPolicy{Mode: domain.ImputationMode(ed.UnratedPolicy), Percent: ed.UnratedPercent},
	})
	updatedAt, err := s.store.MaxUpdatedAtForEdition(ctx, ed.ID)
	if err != nil {
		return rankingSnapshot{}, err
	}
	return rankingSnapshot{edition: ed, result: result, dimensions: dims, skips: skips, updatedAt: updatedAt}, nil
}

type rankingsResponse struct {
	Edition     *editionResponse   `json:"edition"`
	TotalWeight int                `json:"totalWeight"`
	UpdatedAt   *string            `json:"updatedAt"`
	Dimensions  []rankingDimension `json:"dimensions"`
	Models      []rankingModel     `json:"models"`
}

type rankingDimension struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Weight int    `json:"weight"`
	// GroupName bundles dimensions into one board column; empty means no group.
	GroupName string `json:"groupName"`
	// BaselineMax is the configured fixed baseline; null means automatic.
	BaselineMax *float64 `json:"baselineMax"`
	// EffectiveBaselineMax is the baseline used for this snapshot.
	EffectiveBaselineMax *float64 `json:"effectiveBaselineMax"`
	// SkipMedian is the converted value a skip contributes to the composite, or null when excluded.
	SkipMedian *float64 `json:"skipMedian"`
	// UnratedValue is the converted value an unrated dimension contributes for a participating model, or null when excluded.
	UnratedValue *float64 `json:"unratedValue"`
}

type rankingModel struct {
	Slug   string   `json:"slug"`
	Name   string   `json:"name"`
	Vendor string   `json:"vendor"`
	Hidden bool     `json:"hidden"`
	Score  *float64 `json:"score"`
	Rank   *int     `json:"rank"`
	// ScoredCount is the rated, weighted, non-skipped dimension count.
	ScoredCount int                `json:"scoredCount"`
	Scores      map[string]float64 `json:"scores"`
	// Skips lists the dimensions this model does not use.
	Skips []int64 `json:"skips"`
}

func (s *Server) handleRankings(w http.ResponseWriter, r *http.Request) {
	admin := s.auth.Authenticated(r)
	includeHidden := r.URL.Query().Get("includeHidden") == "1"
	if includeHidden && !admin {
		writeError(w, http.StatusUnauthorized, "unauthorized", "请先登录")
		return
	}

	requestedEdition := strings.TrimSpace(r.URL.Query().Get("edition"))
	dimensionIDRaw := strings.TrimSpace(r.URL.Query().Get("dimensionId"))

	var ed *store.Edition
	if requestedEdition == "" && dimensionIDRaw != "" {
		if !admin {
			writeError(w, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		dimID, err := strconv.ParseInt(dimensionIDRaw, 10, 64)
		if err != nil || dimID <= 0 {
			writeError(w, http.StatusBadRequest, "malformed", "维度 ID 不正确")
			return
		}
		resolved, err := s.store.EditionByDimensionID(r.Context(), dimID)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeError(w, http.StatusNotFound, "not_found", "维度不存在")
				return
			}
			s.internalError(w, err)
			return
		}
		ed = &resolved
	} else {
		var err error
		ed, err = s.store.ResolveEdition(r.Context(), requestedEdition, admin)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeError(w, http.StatusNotFound, "not_found", "期次不存在或未公开")
				return
			}
			s.internalError(w, err)
			return
		}
	}

	if ed == nil {
		writeJSON(w, http.StatusOK, rankingsResponse{
			Edition:     nil,
			TotalWeight: 0,
			UpdatedAt:   nil,
			Dimensions:  []rankingDimension{},
			Models:      []rankingModel{},
		})
		return
	}

	snapshot, err := s.loadRanking(r.Context(), *ed)
	if err != nil {
		s.internalError(w, err)
		return
	}

	// Text dimensions never hold numeric scores, so they stay out of this table.
	dimensions := make([]rankingDimension, 0, len(snapshot.dimensions))
	for _, d := range snapshot.dimensions {
		if d.TextMode {
			continue
		}
		item := rankingDimension{ID: d.ID, Name: d.Name, Weight: d.Weight, GroupName: d.GroupName, BaselineMax: d.BaselineMax}
		if baseline, ok := snapshot.result.EffectiveBaselines[d.ID]; ok {
			value := baseline
			item.EffectiveBaselineMax = &value
		}
		if median, ok := snapshot.result.SkipMedians[d.ID]; ok {
			value := median
			item.SkipMedian = &value
		}
		if unrated, ok := snapshot.result.UnratedValues[d.ID]; ok {
			value := unrated
			item.UnratedValue = &value
		}
		dimensions = append(dimensions, item)
	}

	skipsByModel := make(map[int64][]int64, len(snapshot.skips))
	for _, skip := range snapshot.skips {
		skipsByModel[skip.ModelID] = append(skipsByModel[skip.ModelID], skip.DimensionID)
	}

	models := make([]rankingModel, 0, len(snapshot.result.Rows))
	for _, row := range snapshot.result.Rows {
		if row.Hidden && !includeHidden {
			continue
		}
		var rank *int
		if row.Rank > 0 {
			value := row.Rank
			rank = &value
		}
		scores := make(map[string]float64, len(row.DimensionScores))
		for id, value := range row.DimensionScores {
			scores[strconv.FormatInt(id, 10)] = value
		}
		skips := skipsByModel[row.ID]
		if skips == nil {
			skips = []int64{}
		}
		models = append(models, rankingModel{
			Slug:        row.Slug,
			Name:        row.Name,
			Vendor:      row.Vendor,
			Hidden:      row.Hidden,
			Score:       row.Score,
			Rank:        rank,
			ScoredCount: row.ScoredCount,
			Scores:      scores,
			Skips:       skips,
		})
	}

	var updatedAt *string
	if snapshot.updatedAt != nil {
		value := snapshot.updatedAt.UTC().Format(time.RFC3339)
		updatedAt = &value
	}

	edResp := toEditionResponse(snapshot.edition)
	writeJSON(w, http.StatusOK, rankingsResponse{
		Edition:     &edResp,
		TotalWeight: snapshot.result.TotalWeight,
		UpdatedAt:   updatedAt,
		Dimensions:  dimensions,
		Models:      models,
	})
}

func toDomainDimensions(dims []store.Dimension) []domain.Dimension {
	out := make([]domain.Dimension, 0, len(dims))
	for _, d := range dims {
		out = append(out, domain.Dimension{ID: d.ID, Name: d.Name, Weight: d.Weight, BaselineMax: d.BaselineMax})
	}
	return out
}

func toDomainModels(models []store.ModelSummary) []domain.Model {
	out := make([]domain.Model, 0, len(models))
	for _, m := range models {
		out = append(out, domain.Model{ID: m.ID, Slug: m.Slug, Name: m.Name, Vendor: m.Vendor, Hidden: m.Hidden})
	}
	return out
}

func toDomainScores(scores []store.Score) []domain.Score {
	out := make([]domain.Score, 0, len(scores))
	for _, sc := range scores {
		out = append(out, domain.Score{ModelID: sc.ModelID, DimensionID: sc.DimensionID, Value: sc.Value})
	}
	return out
}

func toDomainSkips(skips []store.Skip) []domain.Skip {
	out := make([]domain.Skip, 0, len(skips))
	for _, skip := range skips {
		out = append(out, domain.Skip{ModelID: skip.ModelID, DimensionID: skip.DimensionID})
	}
	return out
}

// effectiveBaselinesFor resolves the baselines exposed by the dimension list
// and the export. Archived models are not part of the ranking snapshot, so
// their scores never raise an automatic baseline.
func effectiveBaselinesFor(dims []store.Dimension, models []store.ModelSummary, scores []store.Score) map[int64]float64 {
	active := make([]store.ModelSummary, 0, len(models))
	for _, m := range models {
		if m.ArchivedAt == nil {
			active = append(active, m)
		}
	}
	return domain.EffectiveBaselines(toDomainDimensions(dims), toDomainModels(active), toDomainScores(scores))
}
