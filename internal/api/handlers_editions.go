package api

import (
	"errors"
	"math"
	"net/http"
	"strings"
	"unicode/utf8"

	"llmrank/internal/domain"
	"llmrank/internal/store"
)

const rankingNotesLimit = 20000

type editionResponse struct {
	ID             int64   `json:"id"`
	Slug           string  `json:"slug"`
	Name           string  `json:"name"`
	Published      bool    `json:"published"`
	IsDefault      bool    `json:"isDefault"`
	Position       int     `json:"position"`
	RankingNotes   string  `json:"rankingNotes"`
	SkipPolicy     string  `json:"skipPolicy"`
	SkipPercent    float64 `json:"skipPercent"`
	UnratedPolicy  string  `json:"unratedPolicy"`
	UnratedPercent float64 `json:"unratedPercent"`
	CreatedAt      string  `json:"createdAt"`
	UpdatedAt      string  `json:"updatedAt"`
}

type editionSummaryResponse struct {
	editionResponse
	DimensionCount int `json:"dimensionCount"`
	ModelCount     int `json:"modelCount"`
}

type editionModelResponse struct {
	ModelSlug        string `json:"modelSlug"`
	Name             string `json:"name"`
	Vendor           string `json:"vendor"`
	Joined           bool   `json:"joined"`
	Hidden           bool   `json:"hidden"`
	ScoreCount       int    `json:"scoreCount"`
	ScoredDimensions int    `json:"scoredDimensions"`
}

func toEditionResponse(e store.Edition) editionResponse {
	return editionResponse{
		ID:             e.ID,
		Slug:           e.Slug,
		Name:           e.Name,
		Published:      e.Published,
		IsDefault:      e.IsDefault,
		Position:       e.Position,
		RankingNotes:   e.RankingNotes,
		SkipPolicy:     e.SkipPolicy,
		SkipPercent:    e.SkipPercent,
		UnratedPolicy:  e.UnratedPolicy,
		UnratedPercent: e.UnratedPercent,
		CreatedAt:      formatTimeRFC3339(e.CreatedAt),
		UpdatedAt:      formatTimeRFC3339(e.UpdatedAt),
	}
}

func toEditionSummaryResponse(e store.EditionSummary) editionSummaryResponse {
	return editionSummaryResponse{
		editionResponse: toEditionResponse(e.Edition),
		DimensionCount:  e.DimensionCount,
		ModelCount:      e.ModelCount,
	}
}

func toEditionModelResponses(entries []store.EditionModelEntry) []editionModelResponse {
	out := make([]editionModelResponse, 0, len(entries))
	for _, entry := range entries {
		out = append(out, editionModelResponse{
			ModelSlug:        entry.ModelSlug,
			Name:             entry.Name,
			Vendor:           entry.Vendor,
			Joined:           entry.Joined,
			Hidden:           entry.Hidden,
			ScoreCount:       entry.ScoreCount,
			ScoredDimensions: entry.ScoredDimensions,
		})
	}
	return out
}

func validEditionSlug(slug string) bool {
	return slug != "order" && validSlug(slug)
}

func validateEditionFields(name, slug, rankingNotes string, checkSlug bool) map[string]string {
	fields := map[string]string{}
	if length := utf8.RuneCountInString(name); length < 1 || length > 60 {
		fields["name"] = "名称需为 1–60 个字符"
	}
	if checkSlug {
		if slug == "" {
			fields["slug"] = "请填写 slug"
		} else if slug == "order" {
			fields["slug"] = "slug 不能使用保留词 order"
		} else if !validEditionSlug(slug) {
			fields["slug"] = "slug 只能包含小写字母、数字与连字符，且不能以连字符开头或结尾"
		}
	}
	if utf8.RuneCountInString(rankingNotes) > rankingNotesLimit {
		fields["rankingNotes"] = "榜单备注不能超过 20000 个字符"
	}
	if len(fields) == 0 {
		return nil
	}
	return fields
}

func (s *Server) handleListEditions(w http.ResponseWriter, r *http.Request) {
	admin := s.auth.Authenticated(r)
	editions, err := s.store.ListEditions(r.Context(), admin)
	if err != nil {
		s.internalError(w, err)
		return
	}
	def, err := s.store.ResolveEdition(r.Context(), "", admin)
	if err != nil {
		s.internalError(w, err)
		return
	}
	var defaultSlug *string
	if def != nil {
		value := def.Slug
		defaultSlug = &value
	}
	out := make([]editionSummaryResponse, 0, len(editions))
	for _, e := range editions {
		out = append(out, toEditionSummaryResponse(e))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"editions":           out,
		"defaultEditionSlug": defaultSlug,
	})
}

func validateImputationFields(
	base store.EditionImputation,
	skipPolicy, unratedPolicy *string,
	skipPercent, unratedPercent *float64,
	isCreate bool,
) (store.EditionImputation, map[string]string) {
	fields := map[string]string{}
	out := base

	resolveOne := func(policyKey, percentKey string, curPolicy string, curPercent float64, polPtr *string, pctPtr *float64) (string, float64) {
		policy := curPolicy
		percent := curPercent
		if polPtr != nil {
			trimmed := strings.TrimSpace(*polPtr)
			if !domain.ValidImputationMode(trimmed) {
				fields[policyKey] = "折算策略不合法"
				return policy, percent
			}
			policy = trimmed
		}
		if pctPtr != nil {
			if math.IsNaN(*pctPtr) || math.IsInf(*pctPtr, 0) || *pctPtr < 0 || *pctPtr > 100 {
				fields[percentKey] = "折算比例须在 0–100 之间"
			} else {
				percent = *pctPtr
			}
		} else if policy == string(domain.ImputeExclude) {
			percent = 0
		} else if isCreate && polPtr != nil {
			fields[percentKey] = "请填写 0–100 的折算比例"
		}
		return policy, percent
	}

	out.SkipPolicy, out.SkipPercent = resolveOne("skipPolicy", "skipPercent", base.SkipPolicy, base.SkipPercent, skipPolicy, skipPercent)
	out.UnratedPolicy, out.UnratedPercent = resolveOne("unratedPolicy", "unratedPercent", base.UnratedPolicy, base.UnratedPercent, unratedPolicy, unratedPercent)
	if len(fields) == 0 {
		return out, nil
	}
	return out, fields
}

type editionCreateInput struct {
	Name           string   `json:"name"`
	Slug           string   `json:"slug"`
	RankingNotes   string   `json:"rankingNotes"`
	SkipPolicy     *string  `json:"skipPolicy"`
	SkipPercent    *float64 `json:"skipPercent"`
	UnratedPolicy  *string  `json:"unratedPolicy"`
	UnratedPercent *float64 `json:"unratedPercent"`
}

func (s *Server) handleCreateEdition(w http.ResponseWriter, r *http.Request) {
	var input editionCreateInput
	if !s.readJSON(w, r, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Slug = strings.ToLower(strings.TrimSpace(input.Slug))
	fields := validateEditionFields(input.Name, input.Slug, input.RankingNotes, true)
	imp, impFields := validateImputationFields(store.DefaultEditionImputation(), input.SkipPolicy, input.UnratedPolicy, input.SkipPercent, input.UnratedPercent, true)
	for k, v := range impFields {
		if fields == nil {
			fields = map[string]string{}
		}
		fields[k] = v
	}
	if fields != nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查期次信息", fields)
		return
	}
	e, err := s.store.CreateEdition(r.Context(), input.Slug, input.Name, input.RankingNotes, imp)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeFields(w, http.StatusConflict, "conflict", "slug 已存在", map[string]string{"slug": "slug 已存在"})
			return
		}
		s.internalError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusCreated, toEditionResponse(e))
}

type editionOrderInput struct {
	IDs *[]int64 `json:"ids"`
}

func (s *Server) handleReorderEditions(w http.ResponseWriter, r *http.Request) {
	var input editionOrderInput
	if !s.readJSON(w, r, &input) {
		return
	}
	if input.IDs == nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查期次顺序", map[string]string{"ids": "请提供完整的期次顺序"})
		return
	}
	ids := *input.IDs
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		if id <= 0 {
			writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查期次顺序", map[string]string{"ids": "期次 ID 必须为正整数"})
			return
		}
		if seen[id] {
			writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查期次顺序", map[string]string{"ids": "期次顺序不能重复"})
			return
		}
		seen[id] = true
	}
	if err := s.store.ReorderEditions(r.Context(), ids); err != nil {
		if errors.Is(err, store.ErrOrderMismatch) {
			writeError(w, http.StatusConflict, "conflict", "期次列表已变化，请重新加载")
			return
		}
		s.internalError(w, err)
		return
	}
	s.invalidateCache()
	w.WriteHeader(http.StatusNoContent)
}

type editionPatch struct {
	Name           *string  `json:"name"`
	RankingNotes   *string  `json:"rankingNotes"`
	Published      *bool    `json:"published"`
	IsDefault      *bool    `json:"isDefault"`
	SkipPolicy     *string  `json:"skipPolicy"`
	SkipPercent    *float64 `json:"skipPercent"`
	UnratedPolicy  *string  `json:"unratedPolicy"`
	UnratedPercent *float64 `json:"unratedPercent"`
}

func (s *Server) handleUpdateEdition(w http.ResponseWriter, r *http.Request) {
	current, err := s.store.EditionBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	var patch editionPatch
	if !s.readJSON(w, r, &patch) {
		return
	}
	if patch.Name == nil && patch.RankingNotes == nil && patch.Published == nil && patch.IsDefault == nil &&
		patch.SkipPolicy == nil && patch.SkipPercent == nil && patch.UnratedPolicy == nil && patch.UnratedPercent == nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "没有需要更新的字段", map[string]string{"_": "没有需要更新的字段"})
		return
	}
	name, rankingNotes := current.Name, current.RankingNotes
	published, isDefault := current.Published, current.IsDefault
	if patch.Name != nil {
		name = strings.TrimSpace(*patch.Name)
	}
	if patch.RankingNotes != nil {
		rankingNotes = *patch.RankingNotes
	}
	if patch.Published != nil {
		published = *patch.Published
	}
	if patch.IsDefault != nil {
		isDefault = *patch.IsDefault
	}
	fields := validateEditionFields(name, "", rankingNotes, false)
	imp, impFields := validateImputationFields(store.EditionImputation{
		SkipPolicy:     current.SkipPolicy,
		SkipPercent:    current.SkipPercent,
		UnratedPolicy:  current.UnratedPolicy,
		UnratedPercent: current.UnratedPercent,
	}, patch.SkipPolicy, patch.UnratedPolicy, patch.SkipPercent, patch.UnratedPercent, false)
	for k, v := range impFields {
		if fields == nil {
			fields = map[string]string{}
		}
		fields[k] = v
	}
	if !published {
		if patch.IsDefault != nil && *patch.IsDefault {
			if fields == nil {
				fields = map[string]string{}
			}
			fields["isDefault"] = "未公开期次不能设为默认"
		}
		isDefault = false
	}
	if fields != nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查期次信息", fields)
		return
	}
	updated, err := s.store.UpdateEdition(r.Context(), current.ID, name, rankingNotes, published, isDefault, imp)
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusOK, toEditionResponse(updated))
}

type editionCopyInput struct {
	Name           string `json:"name"`
	Slug           string `json:"slug"`
	CopyDimensions bool   `json:"copyDimensions"`
	CopyModels     bool   `json:"copyModels"`
	CopyScores     bool   `json:"copyScores"`
	CopyNotes      bool   `json:"copyNotes"`
}

func (s *Server) handleCopyEdition(w http.ResponseWriter, r *http.Request) {
	src, err := s.store.EditionBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	var input editionCopyInput
	if !s.readJSON(w, r, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Slug = strings.ToLower(strings.TrimSpace(input.Slug))
	fields := validateEditionFields(input.Name, input.Slug, "", true)
	if input.CopyScores && (!input.CopyDimensions || !input.CopyModels) {
		if fields == nil {
			fields = map[string]string{}
		}
		fields["copyScores"] = "带入评分需同时勾选带入维度配置与参评模型名单"
	}
	if fields != nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查复制参数", fields)
		return
	}
	copied, err := s.store.CopyEdition(r.Context(), src.ID, store.EditionCopyOptions{
		Name:           input.Name,
		Slug:           input.Slug,
		CopyDimensions: input.CopyDimensions,
		CopyModels:     input.CopyModels,
		CopyScores:     input.CopyScores,
		CopyNotes:      input.CopyNotes,
	})
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeFields(w, http.StatusConflict, "conflict", "slug 已存在", map[string]string{"slug": "slug 已存在"})
			return
		}
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusCreated, toEditionResponse(copied))
}

func (s *Server) handleDeleteEdition(w http.ResponseWriter, r *http.Request) {
	ed, err := s.store.EditionBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	if err := s.store.DeleteEdition(r.Context(), ed.ID); err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleListEditionModels(w http.ResponseWriter, r *http.Request) {
	ed, err := s.store.EditionBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	entries, err := s.store.ListEditionModels(r.Context(), ed.ID)
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"edition": toEditionResponse(ed),
		"models":  toEditionModelResponses(entries),
	})
}

type editionModelsSyncInput struct {
	Add    []string        `json:"add"`
	Remove []string        `json:"remove"`
	Hidden map[string]bool `json:"hidden"`
}

func (s *Server) handleSyncEditionModels(w http.ResponseWriter, r *http.Request) {
	ed, err := s.store.EditionBySlug(r.Context(), r.PathValue("slug"))
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	var input editionModelsSyncInput
	if !s.readJSON(w, r, &input) {
		return
	}
	addSlugs := make([]string, 0, len(input.Add))
	for _, raw := range input.Add {
		slug := strings.ToLower(strings.TrimSpace(raw))
		if slug == "" {
			writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查模型标识", map[string]string{"add": "模型 slug 不能为空"})
			return
		}
		addSlugs = append(addSlugs, slug)
	}
	removeSlugs := make([]string, 0, len(input.Remove))
	for _, raw := range input.Remove {
		slug := strings.ToLower(strings.TrimSpace(raw))
		if slug == "" {
			writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查模型标识", map[string]string{"remove": "模型 slug 不能为空"})
			return
		}
		removeSlugs = append(removeSlugs, slug)
	}
	hidden := make(map[string]bool, len(input.Hidden))
	for raw, value := range input.Hidden {
		slug := strings.ToLower(strings.TrimSpace(raw))
		if slug == "" {
			writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查模型标识", map[string]string{"hidden": "模型 slug 不能为空"})
			return
		}
		hidden[slug] = value
	}
	if err := s.store.SyncEditionModels(r.Context(), ed.ID, addSlugs, removeSlugs, hidden); err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	entries, err := s.store.ListEditionModels(r.Context(), ed.ID)
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"edition": toEditionResponse(ed),
		"models":  toEditionModelResponses(entries),
	})
}
