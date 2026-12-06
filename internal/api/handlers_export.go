package api

import (
	"encoding/json"
	"net/http"
	"time"
)

type exportResponse struct {
	Version    int             `json:"version"`
	ExportedAt string          `json:"exportedAt"`
	Models     []exportModel   `json:"models"`
	Editions   []exportEdition `json:"editions"`
}

type exportModel struct {
	Slug             string  `json:"slug"`
	Name             string  `json:"name"`
	Vendor           string  `json:"vendor"`
	Notes            string  `json:"notes"`
	ArchivedAt       *string `json:"archivedAt"`
	Commentary       string  `json:"commentary"`
	CommentaryPublic bool    `json:"commentaryPublic"`
	CommentaryAt     string  `json:"commentaryAt"`
	CreatedAt        string  `json:"createdAt"`
	UpdatedAt        string  `json:"updatedAt"`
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

	slugByID := make(map[int64]string, len(models))
	exportModels := make([]exportModel, 0, len(models))
	for _, m := range models {
		slugByID[m.ID] = m.Slug
		exportModels = append(exportModels, exportModel{
			Slug:             m.Slug,
			Name:             m.Name,
			Vendor:           m.Vendor,
			Notes:            m.Notes,
			ArchivedAt:       stampString(m.ArchivedAt),
			Commentary:       m.Commentary,
			CommentaryPublic: m.CommentaryPublic,
			CommentaryAt:     m.CommentaryAt,
			CreatedAt:        m.CreatedAt.UTC().Format(time.RFC3339),
			UpdatedAt:        m.UpdatedAt.UTC().Format(time.RFC3339),
		})
	}

	exportEditions := make([]exportEdition, 0, len(editions))
	for _, ed := range editions {
		links, err := s.store.EditionModelLinks(ctx, ed.ID)
		if err != nil {
			s.internalError(w, err)
			return
		}
		dims, err := s.store.ListDimensions(ctx, ed.ID, true)
		if err != nil {
			s.internalError(w, err)
			return
		}
		activeModels, err := s.store.ListModelsForEdition(ctx, ed.ID)
		if err != nil {
			s.internalError(w, err)
			return
		}
		scores, err := s.store.ScoresForEdition(ctx, ed.ID)
		if err != nil {
			s.internalError(w, err)
			return
		}
		skips, err := s.store.SkipsForEdition(ctx, ed.ID)
		if err != nil {
			s.internalError(w, err)
			return
		}
		texts, err := s.store.TextsForEdition(ctx, ed.ID)
		if err != nil {
			s.internalError(w, err)
			return
		}

		edModels := make([]exportEditionModel, 0, len(links))
		for _, l := range links {
			edModels = append(edModels, exportEditionModel{
				ModelSlug: l.ModelSlug,
				Hidden:    l.Hidden,
			})
		}
		edScores := make([]exportScore, 0, len(scores))
		for _, sc := range scores {
			edScores = append(edScores, exportScore{
				ModelSlug:   slugByID[sc.ModelID],
				DimensionID: sc.DimensionID,
				Value:       sc.Value,
				Note:        sc.Note,
				UpdatedAt:   sc.UpdatedAt.UTC().Format(time.RFC3339),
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
				UpdatedAt:   text.UpdatedAt.UTC().Format(time.RFC3339),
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
			CreatedAt:      ed.CreatedAt.UTC().Format(time.RFC3339),
			UpdatedAt:      ed.UpdatedAt.UTC().Format(time.RFC3339),
			Models:         edModels,
			Dimensions:     toDimensionResponses(dims, effectiveBaselinesFor(dims, activeModels, scores)),
			Scores:         edScores,
			Skips:          edSkips,
			Texts:          edTexts,
		})
	}

	now := s.now().UTC()
	payload, err := json.MarshalIndent(exportResponse{
		Version:    2,
		ExportedAt: now.Format(time.RFC3339),
		Models:     exportModels,
		Editions:   exportEditions,
	}, "", "  ")
	if err != nil {
		s.internalError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=llm-rank-"+now.Format("2006-01-02")+".json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}
