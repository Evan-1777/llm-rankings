package api

import (
	"bufio"
	"encoding/json"
	"net/http"

	"llmrank/internal/store"
)

type exportResponse struct {
	Version    int             `json:"version"`
	ExportedAt string          `json:"exportedAt"`
	Models     []modelResponse `json:"models"`
	Editions   []exportEdition `json:"editions"`
}

type exportEdition struct {
	ID             int64                       `json:"id"`
	Slug           string                      `json:"slug"`
	Name           string                      `json:"name"`
	Published      bool                        `json:"published"`
	IsDefault      bool                        `json:"isDefault"`
	Position       int                         `json:"position"`
	RankingNotes   string                      `json:"rankingNotes"`
	SkipPolicy     string                      `json:"skipPolicy"`
	SkipPercent    float64                     `json:"skipPercent"`
	UnratedPolicy  string                      `json:"unratedPolicy"`
	UnratedPercent float64                     `json:"unratedPercent"`
	CreatedAt      string                      `json:"createdAt"`
	UpdatedAt      string                      `json:"updatedAt"`
	Models         []exportEditionModel        `json:"models"`
	Dimensions     []dimensionSnapshotResponse `json:"dimensions"`
	Scores         []exportScore               `json:"scores"`
	Skips          []exportSkip                `json:"skips"`
	Texts          []exportText                `json:"texts"`
}

type exportEditionModel struct {
	ModelSlug string `json:"modelSlug"`
	Hidden    bool   `json:"hidden"`
}

type exportScore struct {
	ModelSlug   string  `json:"modelSlug"`
	DimensionID int64   `json:"dimensionId"`
	Value       float64 `json:"value"`
	Note        string  `json:"note"`
	UpdatedAt   string  `json:"updatedAt"`
}

type exportSkip struct {
	ModelSlug   string `json:"modelSlug"`
	DimensionID int64  `json:"dimensionId"`
}

type exportText struct {
	ModelSlug   string `json:"modelSlug"`
	DimensionID int64  `json:"dimensionId"`
	Content     string `json:"content"`
	UpdatedAt   string `json:"updatedAt"`
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	models, err := s.store.ListGlobalModels(ctx, true)
	if err != nil {
		s.internalError(w, err)
		return
	}
	editions, err := s.store.ListEditions(ctx, true)
	if err != nil {
		s.internalError(w, err)
		return
	}
	allLinks, err := s.store.AllEditionModelLinks(ctx)
	if err != nil {
		s.internalError(w, err)
		return
	}
	allDims, err := s.store.ListAllDimensions(ctx)
	if err != nil {
		s.internalError(w, err)
		return
	}
	allScores, err := s.store.AllScores(ctx)
	if err != nil {
		s.internalError(w, err)
		return
	}
	allSkips, err := s.store.AllSkips(ctx)
	if err != nil {
		s.internalError(w, err)
		return
	}
	allTexts, err := s.store.AllTexts(ctx)
	if err != nil {
		s.internalError(w, err)
		return
	}

	slugByID := make(map[int64]string, len(models))
	activeByID := make(map[int64]store.ModelSummary, len(models))
	exportModels := make([]modelResponse, 0, len(models))
	for _, m := range models {
		slugByID[m.ID] = m.Slug
		if m.ArchivedAt == nil {
			activeByID[m.ID] = m
		}
		exportModels = append(exportModels, toModelResponse(m.Model))
	}

	dimsByEdition := make(map[int64][]store.Dimension, len(editions))
	for _, d := range allDims {
		dimsByEdition[d.EditionID] = append(dimsByEdition[d.EditionID], d)
	}

	exportEditions := make([]exportEdition, 0, len(editions))
	for _, ed := range editions {
		links := allLinks[ed.ID]
		dims := dimsByEdition[ed.ID]
		scores := allScores[ed.ID]
		skips := allSkips[ed.ID]
		texts := allTexts[ed.ID]

		activeModels := make([]store.ModelSummary, 0, len(links))
		edModels := make([]exportEditionModel, 0, len(links))
		for _, l := range links {
			edModels = append(edModels, exportEditionModel{
				ModelSlug: l.ModelSlug,
				Hidden:    l.Hidden,
			})
			if m, ok := activeByID[l.ModelID]; ok {
				activeModels = append(activeModels, m)
			}
		}
		edScores := make([]exportScore, 0, len(scores))
		for _, sc := range scores {
			edScores = append(edScores, exportScore{
				ModelSlug:   slugByID[sc.ModelID],
				DimensionID: sc.DimensionID,
				Value:       sc.Value,
				Note:        sc.Note,
				UpdatedAt:   formatTimeRFC3339(sc.UpdatedAt),
			})
		}
		edSkips := make([]exportSkip, 0, len(skips))
		for _, skip := range skips {
			edSkips = append(edSkips, exportSkip{
				ModelSlug:   slugByID[skip.ModelID],
				DimensionID: skip.DimensionID,
			})
		}
		edTexts := make([]exportText, 0, len(texts))
		for _, text := range texts {
			edTexts = append(edTexts, exportText{
				ModelSlug:   slugByID[text.ModelID],
				DimensionID: text.DimensionID,
				Content:     text.Content,
				UpdatedAt:   formatTimeRFC3339(text.UpdatedAt),
			})
		}
		exportEditions = append(exportEditions, exportEdition{
			ID:             ed.ID,
			Slug:           ed.Slug,
			Name:           ed.Name,
			Published:      ed.Published,
			IsDefault:      ed.IsDefault,
			Position:       ed.Position,
			RankingNotes:   ed.RankingNotes,
			SkipPolicy:     ed.SkipPolicy,
			SkipPercent:    ed.SkipPercent,
			UnratedPolicy:  ed.UnratedPolicy,
			UnratedPercent: ed.UnratedPercent,
			CreatedAt:      formatTimeRFC3339(ed.CreatedAt),
			UpdatedAt:      formatTimeRFC3339(ed.UpdatedAt),
			Models:         edModels,
			Dimensions:     toDimensionResponses(dims, effectiveBaselinesFor(dims, activeModels, scores)),
			Scores:         edScores,
			Skips:          edSkips,
			Texts:          edTexts,
		})
	}

	now := s.now().UTC()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=llm-rank-"+now.Format("2006-01-02")+".json")
	w.WriteHeader(http.StatusOK)
	bw := bufio.NewWriter(w)
	enc := json.NewEncoder(bw)
	enc.SetIndent("", "  ")
	if err := enc.Encode(exportResponse{
		Version:    2,
		ExportedAt: formatTimeRFC3339(now),
		Models:     exportModels,
		Editions:   exportEditions,
	}); err == nil {
		_ = bw.Flush()
	}
}
