package api

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"llmrank/internal/domain"
	"llmrank/internal/store"
)

type modelResponse struct {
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

type modelListItem struct {
	Slug             string  `json:"slug"`
	Name             string  `json:"name"`
	Vendor           string  `json:"vendor"`
	Notes            *string `json:"notes,omitempty"`
	ArchivedAt       *string `json:"archivedAt"`
	Commentary       *string `json:"commentary,omitempty"`
	CommentaryPublic *bool   `json:"commentaryPublic,omitempty"`
	CommentaryAt     *string `json:"commentaryAt,omitempty"`
	EditionCount     int     `json:"editionCount"`
	ScoreCount       int     `json:"scoreCount"`
	ScoredDimensions int     `json:"scoredDimensions"`
	UpdatedAt        string  `json:"updatedAt"`
}

type modelDetailResponse struct {
	Slug             string            `json:"slug"`
	Name             string            `json:"name"`
	Vendor           string            `json:"vendor"`
	Notes            *string           `json:"notes,omitempty"`
	Hidden           bool              `json:"hidden"`
	Edition          *editionResponse  `json:"edition"`
	Editions         []editionResponse `json:"editions"`
	Commentary       *string           `json:"commentary,omitempty"`
	CommentaryPublic *bool             `json:"commentaryPublic,omitempty"`
	CommentaryAt     *string           `json:"commentaryAt,omitempty"`
	Score            *float64          `json:"score"`
	Rank             *int              `json:"rank"`
	Dimensions       []modelDimension  `json:"dimensions"`
	ScoredCount      int               `json:"scoredCount"`
	DimensionCount   int               `json:"dimensionCount"`
	// Skips lists the dimensions this model does not use.
	Skips     []int64 `json:"skips"`
	UpdatedAt string  `json:"updatedAt"`
}

type modelDimension struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Weight   int    `json:"weight"`
	TextMode bool   `json:"textMode"`
	// GroupName bundles dimensions into one board column; empty means no group.
	GroupName string   `json:"groupName"`
	Value     *float64 `json:"value"`
	// BaselineMax is the configured fixed baseline; null means automatic.
	BaselineMax *float64 `json:"baselineMax"`
	// EffectiveBaselineMax is the baseline behind this model's composite score.
	EffectiveBaselineMax *float64 `json:"effectiveBaselineMax"`
	// SkipMedian is the converted value a skip contributes to the composite, or null when excluded.
	SkipMedian *float64 `json:"skipMedian"`
	// UnratedValue is the converted value an unrated dimension contributes for a participating model, or null when excluded.
	UnratedValue *float64 `json:"unratedValue"`
	Text         *string  `json:"text,omitempty"`
	Note         *string  `json:"note,omitempty"`
}

func stampString(t *time.Time) *string {
	if t == nil {
		return nil
	}
	value := formatTimeRFC3339(*t)
	return &value
}

func toModelResponse(m store.Model) modelResponse {
	return modelResponse{
		Slug:             m.Slug,
		Name:             m.Name,
		Vendor:           m.Vendor,
		Notes:            m.Notes,
		ArchivedAt:       stampString(m.ArchivedAt),
		Commentary:       m.Commentary,
		CommentaryPublic: m.CommentaryPublic,
		CommentaryAt:     m.CommentaryAt,
		CreatedAt:        formatTimeRFC3339(m.CreatedAt),
		UpdatedAt:        formatTimeRFC3339(m.UpdatedAt),
	}
}

func (s *Server) handleListModels(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	admin := s.auth.Authenticated(r)
	includeArchived := r.URL.Query().Get("includeArchived") == "1"
	if includeArchived && !admin {
		writeError(w, http.StatusUnauthorized, "unauthorized", "请先登录")
		return
	}
	if admin {
		models, err := s.store.ListGlobalModels(ctx, includeArchived)
		if err != nil {
			s.internalError(w, err)
			return
		}
		out := make([]modelListItem, 0, len(models))
		for _, m := range models {
			notes := m.Notes
			commentary := m.Commentary
			commentaryPublic := m.CommentaryPublic
			commentaryAt := m.CommentaryAt
			out = append(out, modelListItem{
				Slug:             m.Slug,
				Name:             m.Name,
				Vendor:           m.Vendor,
				Notes:            &notes,
				ArchivedAt:       stampString(m.ArchivedAt),
				Commentary:       &commentary,
				CommentaryPublic: &commentaryPublic,
				CommentaryAt:     &commentaryAt,
				EditionCount:     m.EditionCount,
				ScoreCount:       m.ScoreCount,
				ScoredDimensions: m.ScoredDimensions,
				UpdatedAt:        m.UpdatedAt.UTC().Format(time.RFC3339),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"models": out})
		return
	}

	ed, err := s.store.ResolveEdition(ctx, "", false)
	if err != nil {
		s.internalError(w, err)
		return
	}
	if ed == nil {
		writeJSON(w, http.StatusOK, map[string]any{"models": []modelListItem{}})
		return
	}
	models, err := s.store.ListModelsForEdition(ctx, ed.ID)
	if err != nil {
		s.internalError(w, err)
		return
	}
	out := make([]modelListItem, 0, len(models))
	for _, m := range models {
		if m.Hidden {
			continue
		}
		out = append(out, modelListItem{
			Slug:             m.Slug,
			Name:             m.Name,
			Vendor:           m.Vendor,
			ArchivedAt:       stampString(m.ArchivedAt),
			ScoreCount:       m.ScoreCount,
			ScoredDimensions: m.ScoredDimensions,
			UpdatedAt:        m.UpdatedAt.UTC().Format(time.RFC3339),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"models": out})
}

type modelCreateInput struct {
	Name        string `json:"name"`
	Slug        string `json:"slug"`
	Vendor      string `json:"vendor"`
	Notes       string `json:"notes"`
	EditionSlug string `json:"editionSlug"`
}

type modelPatch struct {
	Name             *string `json:"name"`
	Vendor           *string `json:"vendor"`
	Notes            *string `json:"notes"`
	Commentary       *string `json:"commentary"`
	CommentaryPublic *bool   `json:"commentaryPublic"`
	CommentaryAt     *string `json:"commentaryAt"`
}

func validateModel(name, slug, vendor, notes string) map[string]string {
	fields := map[string]string{}
	if length := utf8.RuneCountInString(name); length < 1 || length > 80 {
		fields["name"] = "名称需为 1–80 个字符"
	}
	if slug != "" && !validSlug(slug) {
		fields["slug"] = "slug 只能包含小写字母、数字与连字符，且不能以连字符开头或结尾"
	}
	if length := utf8.RuneCountInString(vendor); length > 80 {
		fields["vendor"] = "厂商不能超过 80 个字符"
	}
	if utf8.RuneCountInString(notes) > 2000 {
		fields["notes"] = "备注不能超过 2000 个字符"
	}
	if len(fields) == 0 {
		return nil
	}
	return fields
}

func validateCommentary(commentary, at string) map[string]string {
	fields := map[string]string{}
	if utf8.RuneCountInString(commentary) > 500 {
		fields["commentary"] = "评语不能超过 500 个字符"
	}
	if at != "" {
		if _, err := time.Parse("2006-01-02", at); err != nil {
			fields["commentaryAt"] = "评语时间需为 YYYY-MM-DD"
		}
	}
	if len(fields) == 0 {
		return nil
	}
	return fields
}

func validSlug(slug string) bool {
	if len(slug) < 1 || len(slug) > 64 {
		return false
	}
	previousHyphen := true
	for _, r := range slug {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			previousHyphen = false
		case r == '-':
			if previousHyphen {
				return false
			}
			previousHyphen = true
		default:
			return false
		}
	}
	return !previousHyphen
}

func (s *Server) handleCreateModel(w http.ResponseWriter, r *http.Request) {
	var input modelCreateInput
	if !s.readJSON(w, r, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Slug = strings.ToLower(strings.TrimSpace(input.Slug))
	input.Vendor = strings.TrimSpace(input.Vendor)
	input.EditionSlug = strings.ToLower(strings.TrimSpace(input.EditionSlug))
	fields := validateModel(input.Name, input.Slug, input.Vendor, input.Notes)
	if input.Slug == "" {
		if fields == nil {
			fields = map[string]string{}
		}
		fields["slug"] = "请填写 slug"
	}
	if fields != nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查模型信息", fields)
		return
	}
	var editionID *int64
	if input.EditionSlug != "" {
		ed, err := s.store.EditionBySlug(r.Context(), input.EditionSlug)
		if err != nil {
			s.writeStoreError(w, err)
			return
		}
		editionID = &ed.ID
	}
	m, err := s.store.CreateModel(r.Context(), input.Slug, input.Name, input.Vendor, input.Notes, editionID)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeFields(w, http.StatusConflict, "conflict", "slug 已存在", map[string]string{"slug": "slug 已存在"})
			return
		}
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusCreated, toModelResponse(m))
}

func (s *Server) handleUpdateModel(w http.ResponseWriter, r *http.Request) {
	current, err := s.store.ModelBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	if current.ArchivedAt != nil {
		writeError(w, http.StatusNotFound, "not_found", "对象不存在")
		return
	}
	var patch modelPatch
	if !s.readJSON(w, r, &patch) {
		return
	}
	commentaryChanged := patch.Commentary != nil || patch.CommentaryPublic != nil || patch.CommentaryAt != nil
	if patch.Name == nil && patch.Vendor == nil && patch.Notes == nil && !commentaryChanged {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "没有需要更新的字段", map[string]string{"_": "没有需要更新的字段"})
		return
	}
	name, vendor, notes := current.Name, current.Vendor, current.Notes
	if patch.Name != nil {
		name = strings.TrimSpace(*patch.Name)
	}
	if patch.Vendor != nil {
		vendor = strings.TrimSpace(*patch.Vendor)
	}
	if patch.Notes != nil {
		notes = *patch.Notes
	}
	commentary, commentaryPublic, commentaryAt := current.Commentary, current.CommentaryPublic, current.CommentaryAt
	if patch.Commentary != nil {
		commentary = *patch.Commentary
	}
	if patch.CommentaryPublic != nil {
		commentaryPublic = *patch.CommentaryPublic
	}
	if patch.CommentaryAt != nil {
		commentaryAt = strings.TrimSpace(*patch.CommentaryAt)
	}
	fields := validateModel(name, current.Slug, vendor, notes)
	if commentaryChanged {
		if commentaryFields := validateCommentary(commentary, commentaryAt); commentaryFields != nil {
			if fields == nil {
				fields = commentaryFields
			} else {
				for key, message := range commentaryFields {
					fields[key] = message
				}
			}
		}
	}
	if fields != nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查模型信息", fields)
		return
	}
	updated, err := s.store.UpdateModel(r.Context(), current.ID, store.ModelUpdate{
		Name:             name,
		Vendor:           vendor,
		Notes:            notes,
		Commentary:       commentary,
		CommentaryPublic: commentaryPublic,
		CommentaryAt:     commentaryAt,
	})
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusOK, toModelResponse(updated))
}

func (s *Server) handleGetModel(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	admin := s.auth.Authenticated(r)
	model, err := s.store.ModelBySlug(ctx, r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	if model.ArchivedAt != nil {
		writeError(w, http.StatusNotFound, "not_found", "对象不存在")
		return
	}

	visibleEditions, hiddenByEdition, err := s.store.ListEditionsForModel(ctx, model.ID, admin, admin)
	if err != nil {
		s.internalError(w, err)
		return
	}
	editionsResp := make([]editionResponse, 0, len(visibleEditions))
	for _, ed := range visibleEditions {
		editionsResp = append(editionsResp, toEditionResponse(ed))
	}

	requestedEdition := strings.TrimSpace(r.URL.Query().Get("edition"))
	var activeEdition *store.Edition
	if requestedEdition != "" {
		for i := range visibleEditions {
			if strings.EqualFold(visibleEditions[i].Slug, requestedEdition) {
				activeEdition = &visibleEditions[i]
				break
			}
		}
		if activeEdition == nil {
			writeError(w, http.StatusNotFound, "not_found", "对象不存在")
			return
		}
	} else if len(visibleEditions) == 0 {
		if !admin {
			writeError(w, http.StatusNotFound, "not_found", "对象不存在")
			return
		}
		response := modelDetailResponse{
			Slug:           model.Slug,
			Name:           model.Name,
			Vendor:         model.Vendor,
			Hidden:         false,
			Edition:        nil,
			Editions:       editionsResp,
			Dimensions:     []modelDimension{},
			ScoredCount:    0,
			DimensionCount: 0,
			Skips:          []int64{},
			UpdatedAt:      formatTimeRFC3339(model.UpdatedAt),
		}
		notes := model.Notes
		response.Notes = &notes
		commentary := model.Commentary
		commentaryPublic := model.CommentaryPublic
		commentaryAt := model.CommentaryAt
		response.Commentary = &commentary
		response.CommentaryPublic = &commentaryPublic
		response.CommentaryAt = &commentaryAt
		writeJSON(w, http.StatusOK, response)
		return
	} else {
		for i := range visibleEditions {
			if visibleEditions[i].Published && visibleEditions[i].IsDefault {
				activeEdition = &visibleEditions[i]
				break
			}
		}
		if activeEdition == nil {
			defaultEd, err := s.resolveEditionCached(ctx, "", admin)
			if err != nil {
				s.internalError(w, err)
				return
			}
			if defaultEd != nil {
				for i := range visibleEditions {
					if visibleEditions[i].ID == defaultEd.ID {
						activeEdition = &visibleEditions[i]
						break
					}
				}
			}
		}
		if activeEdition == nil {
			activeEdition = &visibleEditions[0]
		}
	}

	snapshot, err := s.loadRankingCached(ctx, *activeEdition)
	if err != nil {
		s.internalError(w, err)
		return
	}
	var notesByDimension map[int64]string
	if admin {
		notesByDimension, err = s.store.ScoreNotesForModelInEdition(ctx, model.ID, activeEdition.ID)
		if err != nil {
			s.internalError(w, err)
			return
		}
	}
	texts, err := s.store.TextsForModelInEdition(ctx, model.ID, activeEdition.ID)
	if err != nil {
		s.internalError(w, err)
		return
	}
	skips := make([]int64, 0)
	for _, skip := range snapshot.skips {
		if skip.ModelID == model.ID {
			skips = append(skips, skip.DimensionID)
		}
	}

	var row *domain.Row
	for i := range snapshot.result.Rows {
		if snapshot.result.Rows[i].ID == model.ID {
			row = &snapshot.result.Rows[i]
			break
		}
	}
	if row == nil {
		s.internalError(w, errors.New("model missing from ranking snapshot"))
		return
	}

	dimensions := make([]modelDimension, 0, len(snapshot.dimensions))
	dimensionCount := 0
	for _, d := range snapshot.dimensions {
		item := modelDimension{
			ID:          d.ID,
			Name:        d.Name,
			Weight:      d.Weight,
			TextMode:    d.TextMode,
			GroupName:   d.GroupName,
			BaselineMax: d.BaselineMax,
		}
		if baseline, ok := snapshot.result.EffectiveBaselines[d.ID]; ok {
			value := baseline
			item.EffectiveBaselineMax = &value
		}
		if median, ok := snapshot.result.SkipMedians[d.ID]; ok && !d.TextMode {
			value := median
			item.SkipMedian = &value
		}
		if unrated, ok := snapshot.result.UnratedValues[d.ID]; ok && !d.TextMode {
			value := unrated
			item.UnratedValue = &value
		}
		if d.TextMode {
			text := texts[d.ID]
			item.Text = &text
			if admin {
				note := notesByDimension[d.ID]
				item.Note = &note
			}
			dimensions = append(dimensions, item)
			continue
		}
		if value, ok := row.DimensionScores[d.ID]; ok {
			v := value
			item.Value = &v
		}
		if admin {
			note := notesByDimension[d.ID]
			item.Note = &note
		}
		if d.Weight > 0 {
			dimensionCount++
		}
		dimensions = append(dimensions, item)
	}

	var rank *int
	if row.Rank > 0 {
		value := row.Rank
		rank = &value
	}
	edResp := toEditionResponse(*activeEdition)
	response := modelDetailResponse{
		Slug:           model.Slug,
		Name:           model.Name,
		Vendor:         model.Vendor,
		Hidden:         hiddenByEdition[activeEdition.ID],
		Edition:        &edResp,
		Editions:       editionsResp,
		Score:          row.Score,
		Rank:           rank,
		Dimensions:     dimensions,
		ScoredCount:    row.ScoredCount,
		DimensionCount: dimensionCount,
		Skips:          skips,
		UpdatedAt:      model.UpdatedAt.UTC().Format(time.RFC3339),
	}
	if admin {
		notes := model.Notes
		response.Notes = &notes
	}
	if admin || model.CommentaryPublic {
		commentary := model.Commentary
		commentaryPublic := model.CommentaryPublic
		commentaryAt := model.CommentaryAt
		response.Commentary = &commentary
		response.CommentaryPublic = &commentaryPublic
		response.CommentaryAt = &commentaryAt
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleArchiveModel(w http.ResponseWriter, r *http.Request) {
	s.setModelArchived(w, r, true)
}

func (s *Server) handleRestoreModel(w http.ResponseWriter, r *http.Request) {
	s.setModelArchived(w, r, false)
}

func (s *Server) setModelArchived(w http.ResponseWriter, r *http.Request, archived bool) {
	model, err := s.store.ModelBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	updated, err := s.store.SetModelArchived(r.Context(), model.ID, archived)
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusOK, toModelResponse(updated))
}

func (s *Server) handleDeleteModel(w http.ResponseWriter, r *http.Request) {
	model, err := s.store.ModelBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	if err := s.store.DeleteModel(r.Context(), model.ID); err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	w.WriteHeader(http.StatusNoContent)
}
