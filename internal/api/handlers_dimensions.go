package api

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"llmrank/internal/store"
)

type dimensionResponse struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Weight      int    `json:"weight"`
	TextMode    bool   `json:"textMode"`
	// BaselineMax is the configured fixed baseline; null means automatic.
	BaselineMax *float64 `json:"baselineMax"`
	// GroupName bundles dimensions that share a display name; empty means no group.
	GroupName  string  `json:"groupName"`
	ArchivedAt *string `json:"archivedAt"`
	CreatedAt  string  `json:"createdAt"`
	UpdatedAt  string  `json:"updatedAt"`
}

// dimensionSnapshotResponse adds the baseline resolved from the current
// snapshot. Read endpoints that expose it always include the key, null when the
// dimension has no valid score yet; write responses keep the plain payload.
type dimensionSnapshotResponse struct {
	dimensionResponse
	EffectiveBaselineMax *float64 `json:"effectiveBaselineMax"`
}

type bootstrapResponse struct {
	Authenticated      bool                     `json:"authenticated"`
	Editions           []editionSummaryResponse `json:"editions"`
	DefaultEditionSlug *string                  `json:"defaultEditionSlug"`
	Dimensions         []dimensionResponse      `json:"dimensions"`
	Counts             countsResponse           `json:"counts"`
	TotalWeight        int                      `json:"totalWeight"`
	Now                string                   `json:"now"`
}

type countsResponse struct {
	Models       int `json:"models"`
	ScoredModels int `json:"scoredModels"`
	Dimensions   int `json:"dimensions"`
}

func toDimensionResponse(d store.Dimension) dimensionResponse {
	var archived *string
	if d.ArchivedAt != nil {
		value := formatTimeRFC3339(*d.ArchivedAt)
		archived = &value
	}
	return dimensionResponse{
		ID:          d.ID,
		Name:        d.Name,
		Description: d.Description,
		Weight:      d.Weight,
		TextMode:    d.TextMode,
		BaselineMax: d.BaselineMax,
		GroupName:   d.GroupName,
		ArchivedAt:  archived,
		CreatedAt:   formatTimeRFC3339(d.CreatedAt),
		UpdatedAt:   formatTimeRFC3339(d.UpdatedAt),
	}
}

func toDimensionResponses(dims []store.Dimension, effective map[int64]float64) []dimensionSnapshotResponse {
	out := make([]dimensionSnapshotResponse, 0, len(dims))
	for _, d := range dims {
		item := dimensionSnapshotResponse{dimensionResponse: toDimensionResponse(d)}
		if baseline, ok := effective[d.ID]; ok {
			value := baseline
			item.EffectiveBaselineMax = &value
		}
		out = append(out, item)
	}
	return out
}

func (s *Server) handleListDimensions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	admin := s.auth.Authenticated(r)
	includeArchived := r.URL.Query().Get("includeArchived") == "1"
	if includeArchived && !admin {
		writeError(w, http.StatusUnauthorized, "unauthorized", "请先登录")
		return
	}
	ed, err := s.store.ResolveEdition(ctx, strings.TrimSpace(r.URL.Query().Get("edition")), admin)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "期次不存在或未公开")
			return
		}
		s.internalError(w, err)
		return
	}
	if ed == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"edition":    nil,
			"dimensions": []dimensionSnapshotResponse{},
		})
		return
	}
	dims, err := s.store.ListDimensions(ctx, ed.ID, includeArchived)
	if err != nil {
		s.internalError(w, err)
		return
	}
	models, err := s.store.ListRankingModelsForEdition(ctx, ed.ID)
	if err != nil {
		s.internalError(w, err)
		return
	}
	scores, err := s.store.ScoresForEdition(ctx, ed.ID)
	if err != nil {
		s.internalError(w, err)
		return
	}
	edResp := toEditionResponse(*ed)
	out := toDimensionResponses(dims, effectiveBaselinesFor(dims, models, scores))
	writeJSON(w, http.StatusOK, map[string]any{
		"edition":    &edResp,
		"dimensions": out,
	})
}

type dimensionInput struct {
	EditionSlug string   `json:"editionSlug"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Weight      int      `json:"weight"`
	TextMode    bool     `json:"textMode"`
	BaselineMax *float64 `json:"baselineMax"`
	GroupName   *string  `json:"groupName"`
}

// optionalFloat distinguishes an absent field from an explicit null, so a
// partial update can keep the stored baseline untouched or clear it.
type optionalFloat struct {
	Set   bool
	Value *float64
}

func (o *optionalFloat) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Value = nil
		return nil
	}
	var value float64
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	o.Value = &value
	return nil
}

// optionalString distinguishes an absent field from an explicit null, so a
// partial update can keep the stored group name or clear it.
type optionalString struct {
	Set   bool
	Value *string
}

func (o *optionalString) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Value = nil
		return nil
	}
	var value string
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	o.Value = &value
	return nil
}

type dimensionPatch struct {
	Name        *string        `json:"name"`
	Description *string        `json:"description"`
	Weight      *int           `json:"weight"`
	TextMode    *bool          `json:"textMode"`
	BaselineMax optionalFloat  `json:"baselineMax"`
	GroupName   optionalString `json:"groupName"`
}

func validateDimension(name, description string, weight int, textMode bool, baselineMax *float64, groupName string) map[string]string {
	fields := map[string]string{}
	if length := utf8.RuneCountInString(name); length < 1 || length > 40 {
		fields["name"] = "名称需为 1–40 个字符"
	}
	if utf8.RuneCountInString(groupName) > 20 {
		fields["groupName"] = "维度组名不能超过 20 个字符"
	}
	if utf8.RuneCountInString(description) > 500 {
		fields["description"] = "说明不能超过 500 个字符"
	}
	if weight < 0 || weight > 100 {
		fields["weight"] = "权重需为 0–100 的整数"
	} else if textMode && weight != 0 {
		fields["weight"] = "文字维度的权重固定为 0"
	}
	if baselineMax != nil {
		if math.IsNaN(*baselineMax) || math.IsInf(*baselineMax, 0) || *baselineMax <= 0 {
			fields["baselineMax"] = "基准最大值需为大于 0 的数"
		} else if textMode {
			fields["baselineMax"] = "文字维度不使用基准最大值"
		}
	}
	if len(fields) == 0 {
		return nil
	}
	return fields
}

type dimensionOrderInput struct {
	EditionSlug string   `json:"editionSlug"`
	IDs         *[]int64 `json:"ids"`
}

func (s *Server) handleReorderDimensions(w http.ResponseWriter, r *http.Request) {
	var input dimensionOrderInput
	if !s.readJSON(w, r, &input) {
		return
	}
	input.EditionSlug = strings.ToLower(strings.TrimSpace(input.EditionSlug))
	fields := map[string]string{}
	if input.EditionSlug == "" {
		fields["editionSlug"] = "请指定所属期次"
	}
	if input.IDs == nil {
		fields["ids"] = "请提供完整的维度顺序"
	} else {
		ids := *input.IDs
		seen := make(map[int64]bool, len(ids))
		for _, id := range ids {
			if id <= 0 {
				fields["ids"] = "维度 ID 必须为正整数"
				break
			}
			if seen[id] {
				fields["ids"] = "维度顺序不能重复"
				break
			}
			seen[id] = true
		}
	}
	if len(fields) > 0 {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查维度顺序", fields)
		return
	}
	ed, err := s.store.EditionBySlug(r.Context(), input.EditionSlug)
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	if err := s.store.ReorderDimensions(r.Context(), ed.ID, *input.IDs); err != nil {
		if errors.Is(err, store.ErrOrderMismatch) {
			writeError(w, http.StatusConflict, "conflict", "维度列表已变化，请重新加载")
			return
		}
		s.internalError(w, err)
		return
	}
	s.invalidateCache()
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleCreateDimension(w http.ResponseWriter, r *http.Request) {
	var input dimensionInput
	if !s.readJSON(w, r, &input) {
		return
	}
	input.EditionSlug = strings.ToLower(strings.TrimSpace(input.EditionSlug))
	input.Name = strings.TrimSpace(input.Name)
	groupName := trimGroupName(input.GroupName)
	fields := validateDimension(input.Name, input.Description, input.Weight, input.TextMode, input.BaselineMax, groupName)
	if input.EditionSlug == "" {
		if fields == nil {
			fields = map[string]string{}
		}
		fields["editionSlug"] = "请指定所属期次"
	}
	if fields != nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查维度信息", fields)
		return
	}
	ed, err := s.store.EditionBySlug(r.Context(), input.EditionSlug)
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	d, err := s.store.CreateDimension(r.Context(), ed.ID, input.Name, input.Description, input.Weight, input.TextMode, input.BaselineMax, groupName)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeFields(w, http.StatusConflict, "conflict", "维度名称已存在", map[string]string{"name": "维度名称已存在"})
			return
		}
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusCreated, toDimensionResponse(d))
}

func (s *Server) handleUpdateDimension(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "id")
	if !ok {
		return
	}
	var patch dimensionPatch
	if !s.readJSON(w, r, &patch) {
		return
	}
	if patch.Name == nil && patch.Description == nil && patch.Weight == nil && patch.TextMode == nil && !patch.BaselineMax.Set && !patch.GroupName.Set {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "没有需要更新的字段", map[string]string{"_": "没有需要更新的字段"})
		return
	}
	current, err := s.store.DimensionByID(r.Context(), id)
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	name, description, weight, textMode := current.Name, current.Description, current.Weight, current.TextMode
	baselineMax := current.BaselineMax
	groupName := current.GroupName
	if patch.BaselineMax.Set {
		baselineMax = patch.BaselineMax.Value
	}
	if patch.GroupName.Set {
		groupName = trimGroupName(patch.GroupName.Value)
	}
	if patch.Name != nil {
		name = strings.TrimSpace(*patch.Name)
	}
	if patch.Description != nil {
		description = *patch.Description
	}
	if patch.Weight != nil {
		weight = *patch.Weight
	}
	if patch.TextMode != nil {
		textMode = *patch.TextMode
	}
	if fields := validateDimension(name, description, weight, textMode, baselineMax, groupName); fields != nil {
		writeFields(w, http.StatusUnprocessableEntity, "validation", "请检查维度信息", fields)
		return
	}
	updated, err := s.store.UpdateDimension(r.Context(), id, name, description, weight, textMode, baselineMax, groupName)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeFields(w, http.StatusConflict, "conflict", "维度名称已存在", map[string]string{"name": "维度名称已存在"})
			return
		}
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusOK, toDimensionResponse(updated))
}

func (s *Server) handleArchiveDimension(w http.ResponseWriter, r *http.Request) {
	s.setDimensionArchived(w, r, true)
}

func (s *Server) handleRestoreDimension(w http.ResponseWriter, r *http.Request) {
	s.setDimensionArchived(w, r, false)
}

func (s *Server) setDimensionArchived(w http.ResponseWriter, r *http.Request, archived bool) {
	id, ok := parseID(w, r, "id")
	if !ok {
		return
	}
	d, err := s.store.SetDimensionArchived(r.Context(), id, archived)
	if err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	writeJSON(w, http.StatusOK, toDimensionResponse(d))
}

func (s *Server) handleDeleteDimension(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r, "id")
	if !ok {
		return
	}
	if err := s.store.DeleteDimension(r.Context(), id); err != nil {
		s.writeStoreError(w, err)
		return
	}
	s.invalidateCache()
	w.WriteHeader(http.StatusNoContent)
}

// trimGroupName normalizes a nullable group name; an absent or empty value
// means the dimension belongs to no group.
func trimGroupName(value *string) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}

func parseID(w http.ResponseWriter, r *http.Request, name string) (int64, bool) {
	raw := r.PathValue(name)
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "malformed", "路径参数不正确")
		return 0, false
	}
	return id, true
}

func (s *Server) writeStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "对象不存在")
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, "conflict", "对象已存在")
	case errors.Is(err, store.ErrArchived):
		writeFields(w, http.StatusUnprocessableEntity, "validation", "维度已归档", map[string]string{"dimensionId": "维度已归档"})
	case errors.Is(err, store.ErrTextDimension):
		writeFields(w, http.StatusUnprocessableEntity, "validation", "维度不接受数值评分", map[string]string{"dimensionId": "文字维度不接受数值评分"})
	case errors.Is(err, store.ErrNumericDimension):
		writeFields(w, http.StatusUnprocessableEntity, "validation", "维度不接受文字", map[string]string{"dimensionId": "数值维度不接受文字，请填写评分"})
	case errors.Is(err, store.ErrNotInEdition):
		writeFields(w, http.StatusUnprocessableEntity, "validation", "模型未加入该维度所属期次", map[string]string{"modelSlug": "模型未加入该维度所属期次"})
	case errors.Is(err, store.ErrInvalid):
		writeFields(w, http.StatusUnprocessableEntity, "validation", "评分不合法", map[string]string{"value": "评分需为有限且不小于 0 的数"})
	default:
		s.internalError(w, err)
	}
}
