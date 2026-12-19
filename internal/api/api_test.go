package api_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"llmrank/internal/api"
	"llmrank/internal/auth"
	"llmrank/internal/store"

	"golang.org/x/crypto/bcrypt"
)

const testPassword = "correct horse battery"

type env struct {
	server        *httptest.Server
	admin         *http.Client
	anon          *http.Client
	store         *store.Store
	seededDefault bool
}

func newEnv(t *testing.T) *env {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { st.Close() })
	hash, err := bcrypt.GenerateFromPassword([]byte(testPassword), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	manager, err := auth.New(string(hash), strings.Repeat("s", 32), false)
	if err != nil {
		t.Fatal(err)
	}
	assets := fstest.MapFS{
		"dist/index.html":        {Data: []byte("<!doctype html><title>LLM Rank</title>")},
		"dist/assets/app-abc.js": {Data: []byte("console.log(1)")},
	}
	handler := api.New(st, manager, slog.New(slog.NewTextHandler(io.Discard, nil)), assets, false)
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	jar, _ := cookiejar.New(nil)
	return &env{
		server: srv,
		admin:  &http.Client{Jar: jar},
		anon:   &http.Client{},
		store:  st,
	}
}

func (e *env) do(t *testing.T, client *http.Client, method, path string, body any, headers map[string]string) (int, []byte, http.Header) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequest(method, e.server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, data, resp.Header
}

func (e *env) login(t *testing.T) {
	t.Helper()
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/auth/login", map[string]string{"password": testPassword}, nil)
	if code != http.StatusOK {
		t.Fatalf("login = %d %s", code, body)
	}
}

func (e *env) ensureDefaultEdition(t *testing.T) string {
	t.Helper()
	if e.seededDefault {
		return "v1"
	}
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/editions", map[string]any{
		"name": "第 1 期", "slug": "v1", "rankingNotes": "",
	}, nil)
	if code != http.StatusCreated && code != http.StatusConflict {
		t.Fatalf("seed v1 edition = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/v1", map[string]any{
		"published": true, "isDefault": true,
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("publish v1 edition = %d %s", code, body)
	}
	e.seededDefault = true
	return "v1"
}

func createEdition(t *testing.T, e *env, slug, name string, published, isDefault bool) int64 {
	t.Helper()
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/editions", map[string]any{
		"name": name, "slug": slug, "rankingNotes": "",
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create edition %s = %d %s", slug, code, body)
	}
	var out struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if published || isDefault {
		code, body, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/"+slug, map[string]any{
			"published": published, "isDefault": isDefault,
		}, nil)
		if code != http.StatusOK {
			t.Fatalf("publish edition %s = %d %s", slug, code, body)
		}
	}
	return out.ID
}

func createDimension(t *testing.T, e *env, name string, weight int) int64 {
	t.Helper()
	edSlug := e.ensureDefaultEdition(t)
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": edSlug, "name": name, "description": "", "weight": weight,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create dimension = %d %s", code, body)
	}
	var out struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	return out.ID
}

func createTextDimension(t *testing.T, e *env, name string) int64 {
	t.Helper()
	edSlug := e.ensureDefaultEdition(t)
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": edSlug, "name": name, "description": "", "weight": 0, "textMode": true,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create text dimension = %d %s", code, body)
	}
	var out struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	return out.ID
}

func createModel(t *testing.T, e *env, slug, name string) {
	t.Helper()
	edSlug := e.ensureDefaultEdition(t)
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/models", map[string]any{
		"name": name, "slug": slug, "vendor": "Vendor", "notes": "private note", "editionSlug": edSlug,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create model = %d %s", code, body)
	}
}

type rankingOutput struct {
	TotalWeight int     `json:"totalWeight"`
	UpdatedAt   *string `json:"updatedAt"`
	Dimensions  []struct {
		ID                   int64    `json:"id"`
		Weight               int      `json:"weight"`
		Name                 string   `json:"name"`
		GroupName            string   `json:"groupName"`
		BaselineMax          *float64 `json:"baselineMax"`
		EffectiveBaselineMax *float64 `json:"effectiveBaselineMax"`
		SkipMedian           *float64 `json:"skipMedian"`
		UnratedValue         *float64 `json:"unratedValue"`
	} `json:"dimensions"`
	Models []struct {
		Slug        string             `json:"slug"`
		Hidden      bool               `json:"hidden"`
		Score       *float64           `json:"score"`
		Rank        *int               `json:"rank"`
		ScoredCount int                `json:"scoredCount"`
		Scores      map[string]float64 `json:"scores"`
		Skips       []int64            `json:"skips"`
	} `json:"models"`
}

func (e *env) rankings(t *testing.T, client *http.Client) rankingOutput {
	t.Helper()
	code, body, _ := e.do(t, client, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("rankings = %d %s", code, body)
	}
	var out rankingOutput
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestRankingFlowAndPrivacy(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	createDimension(t, e, "Reasoning", 50)
	createDimension(t, e, "Coding", 30)
	createDimension(t, e, "Writing", 20)
	createDimension(t, e, "Unused", 0)
	createModel(t, e, "gpt-5", "GPT-5")
	createModel(t, e, "unscored", "Unscored")

	dims := e.rankings(t, e.admin).Dimensions
	if len(dims) != 4 {
		t.Fatalf("zero-weight dimension must stay visible in rankings: %+v", dims)
	}
	byName := map[string]int64{}
	for _, d := range dims {
		byName[d.Name] = d.ID
	}
	scores := []struct {
		dim   int64
		value float64
		note  string
	}{
		{byName["Reasoning"], 12.5, "long context"},
		{byName["Coding"], 8, ""},
		{byName["Writing"], 0, ""},
	}
	for _, sc := range scores {
		code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/models/gpt-5/scores/"+itoa(sc.dim), map[string]any{
			"value": sc.value, "note": sc.note,
		}, nil)
		if code != http.StatusOK {
			t.Fatalf("score = %d %s", code, body)
		}
	}

	anonRanking := e.rankings(t, e.anon)
	if anonRanking.TotalWeight != 100 || len(anonRanking.Models) != 2 {
		t.Fatalf("ranking summary = %+v", anonRanking)
	}
	first := anonRanking.Models[0]
	// Baselines are the snapshot maximums (12.5, 8, 0), so every dimension
	// converts to 100, 100 and 0 before weighting: 0.5*100 + 0.3*100.
	if first.Slug != "gpt-5" || first.Score == nil || math.Abs(*first.Score-80) > 1e-9 {
		t.Fatalf("weighted score = %+v", first)
	}
	if first.Rank == nil || *first.Rank != 1 || len(first.Skips) != 0 || first.ScoredCount != 3 {
		t.Fatalf("rank/skips/scoredCount = %+v", first)
	}
	if anonRanking.UpdatedAt == nil {
		t.Fatal("updatedAt must be set when data exists")
	}
	last := anonRanking.Models[1]
	if last.Slug != "unscored" || last.Score != nil || last.Rank != nil || last.ScoredCount != 0 {
		t.Fatalf("unscored row = %+v", last)
	}
	for _, dimension := range anonRanking.Dimensions {
		if dimension.BaselineMax != nil {
			t.Fatalf("unconfigured baseline must be null: %+v", dimension)
		}
		switch dimension.Name {
		case "Reasoning", "Coding", "Writing":
			if dimension.EffectiveBaselineMax == nil {
				t.Fatalf("%s must expose its automatic baseline: %+v", dimension.Name, dimension)
			}
		case "Unused":
			if dimension.EffectiveBaselineMax != nil {
				t.Fatalf("unscored dimension must have no effective baseline: %+v", dimension)
			}
		}
	}

	code, publicDetail, _ := e.do(t, e.anon, http.MethodGet, "/api/models/gpt-5", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("detail = %d", code)
	}
	if strings.Contains(string(publicDetail), `"notes"`) || strings.Contains(string(publicDetail), `"note"`) {
		t.Fatalf("public detail leaked private fields: %s", publicDetail)
	}
	code, adminDetail, _ := e.do(t, e.admin, http.MethodGet, "/api/models/gpt-5", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(adminDetail), "private note") || !strings.Contains(string(adminDetail), "long context") {
		t.Fatalf("admin detail missing private data: %d %s", code, adminDetail)
	}
	code, publicModels, _ := e.do(t, e.anon, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || strings.Contains(string(publicModels), "private note") {
		t.Fatalf("public model list leaked notes: %s", publicModels)
	}
}

func TestAuthWriteProtectionOriginAndLimiter(t *testing.T) {
	e := newEnv(t)
	code, _, _ := e.do(t, e.anon, http.MethodPost, "/api/dimensions", map[string]any{"name": "X", "weight": 10}, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous write = %d, want 401", code)
	}

	host := strings.TrimPrefix(e.server.URL, "http://")
	code, _, _ = e.do(t, e.anon, http.MethodPost, "/api/dimensions", map[string]any{"name": "X", "weight": 10}, map[string]string{"Origin": "https://" + host})
	if code != http.StatusUnauthorized {
		t.Fatalf("same-host origin should pass origin guard, got %d", code)
	}
	code, _, _ = e.do(t, e.anon, http.MethodPost, "/api/dimensions", map[string]any{"name": "X", "weight": 10}, map[string]string{"Origin": "https://evil.test"})
	if code != http.StatusForbidden {
		t.Fatalf("cross-host origin = %d, want 403", code)
	}
	code, _, _ = e.do(t, e.anon, http.MethodPost, "/api/dimensions", map[string]any{"name": "X", "weight": 10}, map[string]string{"Origin": "not a url"})
	if code != http.StatusForbidden {
		t.Fatalf("malformed origin = %d, want 403", code)
	}

	for i := 0; i < 5; i++ {
		code, _, _ = e.do(t, e.anon, http.MethodPost, "/api/auth/login", map[string]string{"password": "wrong"}, nil)
		if code != http.StatusUnauthorized {
			t.Fatalf("failed login %d = %d", i+1, code)
		}
	}
	code, _, header := e.do(t, e.anon, http.MethodPost, "/api/auth/login", map[string]string{"password": "wrong"}, nil)
	if code != http.StatusTooManyRequests || header.Get("Retry-After") == "" {
		t.Fatalf("rate limit = %d retry=%q", code, header.Get("Retry-After"))
	}
}

func TestValidationConflictsAndArchive(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	dimID := createDimension(t, e, "Reasoning", 50)

	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{"editionSlug": "v1", "name": "Reasoning", "weight": 10}, nil)
	if code != http.StatusConflict {
		t.Fatalf("duplicate dimension = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{"editionSlug": "v1", "name": "X", "weight": 101}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "weight") {
		t.Fatalf("weight validation = %d %s", code, body)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{"editionSlug": "v1", "name": "X", "weight": 10, "unknown": true}, nil)
	if code != http.StatusBadRequest {
		t.Fatalf("unknown field = %d, want 400", code)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/models", map[string]any{"name": "纯中文", "slug": ""}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "slug") {
		t.Fatalf("empty slug = %d %s", code, body)
	}
	createModel(t, e, "model-a", "Model A")
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/model-a/scores/"+itoa(dimID), map[string]any{"value": -1}, nil)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("negative score = %d %s", code, body)
	}

	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions/"+itoa(dimID)+"/archive", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("archive = %d", code)
	}
	if got := e.rankings(t, e.anon); len(got.Dimensions) != 0 {
		t.Fatalf("archived dimension leaked into rankings: %+v", got.Dimensions)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/dimensions?includeArchived=1", nil, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous includeArchived = %d, want 401", code)
	}
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/dimensions?includeArchived=1", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), "archivedAt") {
		t.Fatalf("admin archived list = %d %s", code, body)
	}

	code, _, _ = e.do(t, e.admin, http.MethodPatch, "/api/dimensions/"+itoa(dimID), map[string]any{"name": "推理", "description": "updated", "weight": 100}, nil)
	if code != http.StatusOK {
		t.Fatalf("patch = %d", code)
	}
}

func TestZeroWeightRankingAndUpdatedAt(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	dimID := createDimension(t, e, "Idle", 0)
	createModel(t, e, "m", "Model")
	code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/models/m/scores/"+itoa(dimID), map[string]any{"value": 9}, nil)
	if code != http.StatusOK {
		t.Fatalf("score on zero-weight dimension = %d %s", code, body)
	}
	ranking := e.rankings(t, e.anon)
	if ranking.TotalWeight != 0 || len(ranking.Models) != 1 || len(ranking.Dimensions) != 1 || ranking.Dimensions[0].Weight != 0 {
		t.Fatalf("zero-weight ranking = %+v", ranking)
	}
	if ranking.Models[0].Score != nil || ranking.Models[0].Rank != nil {
		t.Fatalf("zero-weight row = %+v", ranking.Models[0])
	}
	if ranking.Models[0].Scores[itoa(dimID)] != 9 {
		t.Fatalf("zero-weight value must stay visible: %+v", ranking.Models[0].Scores)
	}
	if ranking.UpdatedAt == nil {
		t.Fatal("updatedAt should reflect the stored score")
	}
}

func TestDeleteScoreIsIdempotent(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	dimID := createDimension(t, e, "Reasoning", 50)
	createModel(t, e, "m", "Model")
	path := "/api/models/m/scores/" + itoa(dimID)
	code, body, _ := e.do(t, e.admin, http.MethodPut, path, map[string]any{"value": 9, "note": "n"}, nil)
	if code != http.StatusOK {
		t.Fatalf("put score = %d %s", code, body)
	}
	for i := 0; i < 2; i++ {
		code, body, _ = e.do(t, e.admin, http.MethodDelete, path, nil, nil)
		if code != http.StatusNoContent {
			t.Fatalf("delete #%d = %d %s", i+1, code, body)
		}
	}
	code, body, _ = e.do(t, e.admin, http.MethodDelete, "/api/models/missing/scores/"+itoa(dimID), nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("unknown model delete = %d %s", code, body)
	}
}

func TestPutScoreKeepsNoteWhenOmitted(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	dimID := createDimension(t, e, "Reasoning", 50)
	createModel(t, e, "m", "Model")
	path := "/api/models/m/scores/" + itoa(dimID)

	noteOf := func(body []byte) string {
		t.Helper()
		var out struct {
			Note string `json:"note"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			t.Fatalf("decode score response: %v (%s)", err, body)
		}
		return out.Note
	}

	code, body, _ := e.do(t, e.admin, http.MethodPut, path, map[string]any{"value": 8, "note": "keep me"}, nil)
	if code != http.StatusOK || noteOf(body) != "keep me" {
		t.Fatalf("initial put = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, path, map[string]any{"value": 9}, nil)
	if code != http.StatusOK || noteOf(body) != "keep me" {
		t.Fatalf("omitted note must keep the stored note: %d %s", code, body)
	}
	code, detail, _ := e.do(t, e.admin, http.MethodGet, "/api/models/m", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detail), "keep me") {
		t.Fatalf("admin detail lost the note: %d %s", code, detail)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, path, map[string]any{"value": 9, "note": ""}, nil)
	if code != http.StatusOK || noteOf(body) != "" {
		t.Fatalf("explicit empty note must clear: %d %s", code, body)
	}

	createModel(t, e, "fresh", "Fresh")
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/fresh/scores/"+itoa(dimID), map[string]any{"value": 7}, nil)
	if code != http.StatusOK || noteOf(body) != "" {
		t.Fatalf("new score without note must start empty: %d %s", code, body)
	}
}

func TestDisplaySettingsEndpoint(t *testing.T) {
	e := newEnv(t)
	path := "/api/display-settings"
	settings := func(percentage, percentageMax, maintenance bool) map[string]any {
		return map[string]any{
			"scorePercentageMode":    percentage,
			"scorePercentageMaxMode": percentageMax,
			"maintenanceMode":        maintenance,
		}
	}

	code, body, header := e.do(t, e.anon, http.MethodGet, path, nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"scorePercentageMode":false`) || !strings.Contains(string(body), `"scorePercentageMaxMode":false`) || !strings.Contains(string(body), `"maintenanceMode":false`) {
		t.Fatalf("anonymous default = %d %s", code, body)
	}
	if header.Get("Cache-Control") != "no-store" {
		t.Fatalf("GET cache-control = %q", header.Get("Cache-Control"))
	}

	code, _, _ = e.do(t, e.anon, http.MethodPut, path, settings(true, false, true), nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous put = %d, want 401", code)
	}

	e.login(t)
	code, _, _ = e.do(t, e.admin, http.MethodPut, path, map[string]any{}, nil)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("missing fields = %d, want 422", code)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, path, map[string]any{"scorePercentageMode": true, "maintenanceMode": true}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "scorePercentageMaxMode") {
		t.Fatalf("missing max share = %d %s, want 422", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, path, map[string]any{"scorePercentageMode": true, "scorePercentageMaxMode": true}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "maintenanceMode") {
		t.Fatalf("missing maintenance = %d %s, want 422", code, body)
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, path, nil, nil)
	if code != http.StatusOK || strings.Contains(string(body), `"scorePercentageMode":true`) {
		t.Fatalf("failed validation changed settings = %d %s", code, body)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, path, map[string]any{
		"scorePercentageMode":    true,
		"scorePercentageMaxMode": false,
		"maintenanceMode":        true,
		"unknown":                1,
	}, nil)
	if code != http.StatusBadRequest {
		t.Fatalf("unknown field = %d, want 400", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, path, settings(true, false, true), map[string]string{"Origin": "https://evil.test"})
	if code != http.StatusForbidden {
		t.Fatalf("cross-origin put = %d, want 403", code)
	}

	code, body, header = e.do(t, e.admin, http.MethodPut, path, settings(true, true, false), nil)
	if code != http.StatusOK ||
		!strings.Contains(string(body), `"scorePercentageMode":true`) ||
		!strings.Contains(string(body), `"scorePercentageMaxMode":true`) ||
		!strings.Contains(string(body), `"maintenanceMode":false`) {
		t.Fatalf("admin put = %d %s", code, body)
	}
	if header.Get("Cache-Control") != "no-store" {
		t.Fatalf("PUT cache-control = %q", header.Get("Cache-Control"))
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, path, nil, nil)
	if code != http.StatusOK ||
		!strings.Contains(string(body), `"scorePercentageMode":true`) ||
		!strings.Contains(string(body), `"scorePercentageMaxMode":true`) ||
		!strings.Contains(string(body), `"maintenanceMode":false`) {
		t.Fatalf("anonymous read after write = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, path, settings(false, false, false), nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"maintenanceMode":false`) {
		t.Fatalf("clear settings = %d %s", code, body)
	}
}

func TestAPIResponsesAreNotCacheable(t *testing.T) {
	e := newEnv(t)
	code, _, headers := e.do(t, e.anon, http.MethodGet, "/api/bootstrap", nil, nil)
	if code != http.StatusOK || headers.Get("Cache-Control") != "no-store" {
		t.Fatalf("anonymous bootstrap cache = %d %q", code, headers.Get("Cache-Control"))
	}
	e.login(t)
	code, _, headers = e.do(t, e.admin, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || headers.Get("Cache-Control") != "no-store" {
		t.Fatalf("admin models cache = %d %q", code, headers.Get("Cache-Control"))
	}
	code, _, headers = e.do(t, e.anon, http.MethodGet, "/", nil, nil)
	if code != http.StatusOK || headers.Get("Cache-Control") == "no-store" {
		t.Fatalf("static index must keep its own cache policy: %d %q", code, headers.Get("Cache-Control"))
	}
}

func TestMaintenanceGate(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	settingsPath := "/api/display-settings"
	update := func(percentage, maintenance bool) {
		t.Helper()
		code, body, _ := e.do(t, e.admin, http.MethodPut, settingsPath, map[string]any{
			"scorePercentageMode":    percentage,
			"scorePercentageMaxMode": false,
			"maintenanceMode":        maintenance,
		}, nil)
		if code != http.StatusOK {
			t.Fatalf("set maintenance=%v = %d %s", maintenance, code, body)
		}
	}

	update(false, true)

	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/rankings"},
		{http.MethodGet, "/api/bootstrap"},
		{http.MethodGet, "/api/models"},
		{http.MethodGet, "/api/export"},
		{http.MethodPost, "/api/dimensions"},
	} {
		code, body, _ := e.do(t, e.anon, tc.method, tc.path, nil, nil)
		if code != http.StatusServiceUnavailable || !strings.Contains(string(body), `"maintenance"`) {
			t.Fatalf("%s %s = %d %s, want 503 maintenance", tc.method, tc.path, code, body)
		}
	}

	// Authentication, health and the public settings stay reachable.
	code, body, _ := e.do(t, e.anon, http.MethodPost, "/api/auth/login", map[string]string{"password": "wrong"}, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("login during maintenance = %d %s, want 401 from the handler", code, body)
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, "/api/health", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("health during maintenance = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.anon, http.MethodPost, "/api/auth/logout", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"authenticated":false`) {
		t.Fatalf("logout during maintenance = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, settingsPath, nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"maintenanceMode":true`) {
		t.Fatalf("public settings during maintenance = %d %s", code, body)
	}
	for _, path := range []string{"/", "/login"} {
		code, body, _ = e.do(t, e.anon, http.MethodGet, path, nil, nil)
		if code != http.StatusOK || !strings.Contains(string(body), "LLM Rank") {
			t.Fatalf("SPA %s during maintenance = %d %s", path, code, body)
		}
	}

	// The administrator keeps full access.
	e.ensureDefaultEdition(t)
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("admin rankings during maintenance = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{"editionSlug": "v1", "name": "D", "description": "", "weight": 10}, nil)
	if code != http.StatusCreated {
		t.Fatalf("admin write during maintenance = %d %s", code, body)
	}

	update(false, false)
	code, body, _ = e.do(t, e.anon, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("anonymous access after disabling maintenance = %d %s", code, body)
	}
}

func TestExportAndStatic(t *testing.T) {
	e := newEnv(t)
	code, _, _ := e.do(t, e.anon, http.MethodGet, "/api/export", nil, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous export = %d", code)
	}
	e.login(t)
	dimID := createDimension(t, e, "D", 10)
	createModel(t, e, "m", "Model")
	code, body, header := e.do(t, e.admin, http.MethodGet, "/api/export", nil, nil)
	if code != http.StatusOK || !strings.Contains(header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("export = %d %s", code, header)
	}
	var snapshot map[string]any
	if err := json.Unmarshal(body, &snapshot); err != nil {
		t.Fatalf("export is not JSON: %v", err)
	}
	if snapshot["version"] != float64(2) {
		t.Fatalf("export version = %v, want 2", snapshot["version"])
	}
	for _, key := range []string{"version", "exportedAt", "models", "editions"} {
		if _, ok := snapshot[key]; !ok {
			t.Fatalf("export missing %q", key)
		}
	}
	editionsList, ok := snapshot["editions"].([]any)
	if !ok || len(editionsList) != 1 {
		t.Fatalf("export editions = %#v", snapshot["editions"])
	}
	firstEd, ok := editionsList[0].(map[string]any)
	if !ok {
		t.Fatalf("export edition item = %#v", editionsList[0])
	}
	// A payload without skips still holds an empty array, never null.
	if skips, ok := firstEd["skips"].([]any); !ok || len(skips) != 0 {
		t.Fatalf("empty export skips = %#v", firstEd["skips"])
	}

	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/m/skips/"+itoa(dimID), nil, nil)
	if code != http.StatusNoContent {
		t.Fatalf("seed skip = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/export", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("export after skip = %d %s", code, body)
	}
	if err := json.Unmarshal(body, &snapshot); err != nil {
		t.Fatalf("export after skip is not JSON: %v", err)
	}
	editionsList = snapshot["editions"].([]any)
	firstEd = editionsList[0].(map[string]any)
	skips, ok := firstEd["skips"].([]any)
	if !ok || len(skips) != 1 {
		t.Fatalf("export skips = %#v", firstEd["skips"])
	}
	if entry, ok := skips[0].(map[string]any); !ok || entry["modelSlug"] != "m" || entry["dimensionId"] != float64(dimID) {
		t.Fatalf("export skip entry = %#v", skips[0])
	}

	code, body, _ = e.do(t, e.anon, http.MethodGet, "/api/unknown", nil, nil)
	if code != http.StatusNotFound || !strings.Contains(string(body), `"not_found"`) {
		t.Fatalf("API 404 = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, "/api", nil, nil)
	if code != http.StatusNotFound || !strings.Contains(string(body), `"not_found"`) {
		t.Fatalf("API root 404 = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, "/models/gpt-5", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), "LLM Rank") {
		t.Fatalf("SPA fallback = %d %s", code, body)
	}
	code, _, header = e.do(t, e.anon, http.MethodGet, "/assets/app-abc.js", nil, nil)
	if code != http.StatusOK || !strings.Contains(header.Get("Cache-Control"), "immutable") {
		t.Fatalf("asset = %d %q", code, header.Get("Cache-Control"))
	}
	code, _, header = e.do(t, e.anon, http.MethodGet, "/", nil, nil)
	if code != http.StatusOK || header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("index = %d %q", code, header.Get("Cache-Control"))
	}
}

func itoa(value int64) string {
	return strconv.FormatInt(value, 10)
}

type dimensionSummary struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Weight    int    `json:"weight"`
	UpdatedAt string `json:"updatedAt"`
}

func (e *env) dimensionList(t *testing.T, client *http.Client, path string) []dimensionSummary {
	t.Helper()
	code, body, _ := e.do(t, client, http.MethodGet, path, nil, nil)
	if code != http.StatusOK {
		t.Fatalf("GET %s = %d %s", path, code, body)
	}
	if path == "/api/export" {
		var out struct {
			Editions []struct {
				Dimensions []dimensionSummary `json:"dimensions"`
			} `json:"editions"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			t.Fatalf("parse %s: %v", path, err)
		}
		if len(out.Editions) == 0 {
			return nil
		}
		return out.Editions[0].Dimensions
	}
	var out struct {
		Dimensions []dimensionSummary `json:"dimensions"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	return out.Dimensions
}

func dimensionIDs(list []dimensionSummary) []int64 {
	out := make([]int64, len(list))
	for i, dimension := range list {
		out[i] = dimension.ID
	}
	return out
}

func TestReorderDimensionsFlow(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	e.ensureDefaultEdition(t)

	code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/dimensions/order", map[string]any{"editionSlug": "v1", "ids": []int64{}}, nil)
	if code != http.StatusNoContent {
		t.Fatalf("empty library order = %d %s", code, body)
	}

	first := createDimension(t, e, "First", 10)
	second := createDimension(t, e, "Second", 20)
	third := createDimension(t, e, "Third", 30)
	createModel(t, e, "model-a", "Model A")

	want := []int64{third, first, second}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/dimensions/order", map[string]any{"editionSlug": "v1", "ids": want}, nil)
	if code != http.StatusNoContent {
		t.Fatalf("reorder = %d %s", code, body)
	}

	for _, path := range []string{
		"/api/bootstrap",
		"/api/dimensions?includeArchived=1",
		"/api/rankings",
		"/api/models/model-a",
		"/api/export",
	} {
		got := dimensionIDs(e.dimensionList(t, e.admin, path))
		if len(got) != len(want) {
			t.Fatalf("%s dimensions = %v", path, got)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s order = %v, want %v", path, got, want)
			}
		}
	}

	before := e.dimensionList(t, e.admin, "/api/dimensions?includeArchived=1")
	for name, payload := range map[string]any{
		"missing":      map[string]any{"editionSlug": "v1"},
		"null":         map[string]any{"editionSlug": "v1", "ids": nil},
		"short":        map[string]any{"editionSlug": "v1", "ids": []int64{third, first}},
		"unknown":      map[string]any{"editionSlug": "v1", "ids": []int64{third, first, second, 999}},
		"duplicate":    map[string]any{"editionSlug": "v1", "ids": []int64{third, third, first}},
		"non-positive": map[string]any{"editionSlug": "v1", "ids": []int64{third, first, 0}},
	} {
		code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/dimensions/order", payload, nil)
		wantStatus := http.StatusUnprocessableEntity
		if name == "short" || name == "unknown" {
			wantStatus = http.StatusConflict
		}
		if code != wantStatus {
			t.Fatalf("%s order = %d %s, want %d", name, code, body, wantStatus)
		}
		if wantStatus == http.StatusUnprocessableEntity && !strings.Contains(string(body), `"ids"`) {
			t.Fatalf("%s order missing fields.ids: %s", name, body)
		}
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/dimensions/order", map[string]any{"editionSlug": "v1", "ids": "broken"}, nil)
	if code != http.StatusBadRequest {
		t.Fatalf("type error order = %d %s, want 400", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/dimensions/order", map[string]any{"editionSlug": "v1", "ids": []int64{}}, nil)
	if code != http.StatusConflict {
		t.Fatalf("empty order on non-empty library = %d %s, want 409", code, body)
	}
	after := e.dimensionList(t, e.admin, "/api/dimensions?includeArchived=1")
	if len(after) != len(before) {
		t.Fatalf("failed orders changed dimensions: %v", after)
	}
	for i := range before {
		if after[i].ID != before[i].ID || after[i].UpdatedAt != before[i].UpdatedAt {
			t.Fatalf("failed order changed dimension %d: %+v -> %+v", before[i].ID, before[i], after[i])
		}
	}

	code, _, _ = e.do(t, e.anon, http.MethodPut, "/api/dimensions/order", map[string]any{"ids": want}, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous reorder = %d, want 401", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/dimensions/order", map[string]any{"ids": want}, map[string]string{"Origin": "https://evil.test"})
	if code != http.StatusForbidden {
		t.Fatalf("cross-origin reorder = %d, want 403", code)
	}
}
func TestModelCommentaryVisibilityAndValidation(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	createDimension(t, e, "Quality", 50)
	createModel(t, e, "voice", "Voice")
	path := "/api/models/voice"

	code, body, _ := e.do(t, e.admin, http.MethodPatch, path, map[string]any{
		"commentary": "第一段\nsecond line",
	}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"commentary":"第一段\nsecond line"`) ||
		!strings.Contains(string(body), `"commentaryPublic":false`) || !strings.Contains(string(body), `"name":"Voice"`) ||
		!strings.Contains(string(body), `"vendor":"Vendor"`) || !strings.Contains(string(body), "private note") {
		t.Fatalf("commentary-only patch = %d %s", code, body)
	}

	code, detail, _ := e.do(t, e.anon, http.MethodGet, path, nil, nil)
	if code != http.StatusOK || strings.Contains(string(detail), "commentary") || strings.Contains(string(detail), "second line") {
		t.Fatalf("anonymous detail leaked private commentary: %d %s", code, detail)
	}
	code, detail, _ = e.do(t, e.admin, http.MethodGet, path, nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detail), "second line") || !strings.Contains(string(detail), `"commentaryPublic":false`) {
		t.Fatalf("admin detail missing private commentary: %d %s", code, detail)
	}

	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{
		"commentaryPublic": true,
		"commentaryAt":     "2026-10-23",
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("publish commentary = %d %s", code, body)
	}
	code, detail, _ = e.do(t, e.anon, http.MethodGet, path, nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detail), "second line") ||
		!strings.Contains(string(detail), `"commentaryPublic":true`) || !strings.Contains(string(detail), `"commentaryAt":"2026-10-23"`) {
		t.Fatalf("public commentary missing from anonymous detail: %d %s", code, detail)
	}

	code, models, _ := e.do(t, e.anon, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || strings.Contains(string(models), "commentary") {
		t.Fatalf("anonymous list leaked commentary: %d %s", code, models)
	}
	code, models, _ = e.do(t, e.admin, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(models), "second line") || !strings.Contains(string(models), `"commentaryPublic":true`) {
		t.Fatalf("admin list missing commentary: %d %s", code, models)
	}

	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"commentary": strings.Repeat("字", 501)}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "评语不能超过 500 个字符") ||
		!strings.Contains(string(body), `"fields":{"commentary"`) {
		t.Fatalf("oversized commentary = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"commentaryAt": "2026-13-01"}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "评语时间需为 YYYY-MM-DD") ||
		!strings.Contains(string(body), `"fields":{"commentaryAt"`) {
		t.Fatalf("invalid commentary date = %d %s", code, body)
	}

	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/export", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"commentary": "第一段`) ||
		!strings.Contains(string(body), `"commentaryPublic": true`) || !strings.Contains(string(body), `"commentaryAt": "2026-10-23"`) {
		t.Fatalf("export missing commentary: %d %s", code, body)
	}

	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{
		"commentary": "", "commentaryAt": "", "commentaryPublic": false,
	}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"commentary":""`) ||
		!strings.Contains(string(body), `"commentaryAt":""`) || !strings.Contains(string(body), `"commentaryPublic":false`) {
		t.Fatalf("clear commentary = %d %s", code, body)
	}
	code, detail, _ = e.do(t, e.anon, http.MethodGet, path, nil, nil)
	if code != http.StatusOK || strings.Contains(string(detail), "commentary") {
		t.Fatalf("cleared public commentary still visible: %d %s", code, detail)
	}
}

func TestModelVisibilityArchiveAndText(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	numericID := createDimension(t, e, "Reasoning", 50)
	textID := createTextDimension(t, e, "Notes")
	createModel(t, e, "visible", "Visible")
	createModel(t, e, "hidden", "Hidden")
	createModel(t, e, "archived", "Archived")

	code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/editions/v1/models", map[string]any{
		"hidden": map[string]bool{"hidden": true},
	}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"hidden":true`) {
		t.Fatalf("hide model in edition = %d %s", code, body)
	}
	code, detail, _ := e.do(t, e.admin, http.MethodGet, "/api/models/hidden", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detail), `"name":"Hidden"`) || !strings.Contains(string(detail), `"vendor":"Vendor"`) || !strings.Contains(string(detail), "private note") {
		t.Fatalf("hidden detail = %d %s", code, detail)
	}

	code, models, _ := e.do(t, e.anon, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || strings.Contains(string(models), `"slug":"hidden"`) {
		t.Fatalf("anonymous list must exclude hidden models: %d %s", code, models)
	}
	code, models, _ = e.do(t, e.admin, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(models), `"slug":"hidden"`) || !strings.Contains(string(models), `"editionCount":1`) {
		t.Fatalf("admin global list must include models with editionCount: %d %s", code, models)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/models/hidden", nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("anonymous hidden detail = %d, want 404", code)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/models?includeArchived=1", nil, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous includeArchived = %d, want 401", code)
	}

	public := e.rankings(t, e.anon)
	for _, model := range public.Models {
		if model.Slug == "hidden" {
			t.Fatalf("hidden model leaked into public rankings: %+v", public.Models)
		}
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/rankings?includeHidden=1", nil, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous includeHidden = %d, want 401", code)
	}
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/rankings?includeHidden=1", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"slug":"hidden"`) || !strings.Contains(string(body), `"hidden":true`) {
		t.Fatalf("admin includeHidden = %d %s", code, body)
	}
	var adminRanking rankingOutput
	if err := json.Unmarshal(body, &adminRanking); err != nil {
		t.Fatal(err)
	}
	for _, model := range adminRanking.Models {
		if model.Slug == "hidden" && model.Rank != nil {
			t.Fatalf("hidden model must not receive a rank: %+v", model)
		}
	}

	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/models/archived/archive", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), "archivedAt") {
		t.Fatalf("archive model = %d %s", code, body)
	}
	code, models, _ = e.do(t, e.anon, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || strings.Contains(string(models), `"slug":"archived"`) {
		t.Fatalf("archived model still listed: %s", models)
	}
	code, models, _ = e.do(t, e.admin, http.MethodGet, "/api/models?includeArchived=1", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(models), `"archivedAt":"`) {
		t.Fatalf("admin archived list = %d %s", code, models)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/models/archived", nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("archived detail = %d, want 404", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/archived/scores/"+itoa(numericID), map[string]any{"value": 8}, nil)
	if code != http.StatusNotFound {
		t.Fatalf("archived model score = %d, want 404", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPatch, "/api/models/archived", map[string]any{"name": "Renamed"}, nil)
	if code != http.StatusNotFound {
		t.Fatalf("archived model patch = %d, want 404", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/models/archived/restore", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("restore model = %d", code)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/models/archived", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("restored detail = %d", code)
	}

	textPath := "/api/models/hidden/texts/" + itoa(textID)
	code, body, _ = e.do(t, e.admin, http.MethodPut, textPath, map[string]any{"text": "第一条\nsecond line"}, nil)
	if code != http.StatusOK {
		t.Fatalf("put text = %d %s", code, body)
	}
	code, detail, _ = e.do(t, e.admin, http.MethodGet, "/api/models/hidden", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detail), `"textMode":true`) || !strings.Contains(string(detail), "second line") {
		t.Fatalf("admin detail missing text: %d %s", code, detail)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, textPath, map[string]any{"text": strings.Repeat("字", 2001)}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "text") {
		t.Fatalf("oversized text = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/hidden/texts/"+itoa(numericID), map[string]any{"text": "wrong"}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "dimensionId") {
		t.Fatalf("text on numeric dimension = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/hidden/scores/"+itoa(textID), map[string]any{"value": 8}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "dimensionId") {
		t.Fatalf("score on text dimension = %d %s", code, body)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, textPath, map[string]any{"text": ""}, nil)
	if code != http.StatusNoContent {
		t.Fatalf("clear text = %d", code)
	}
	code, detail, _ = e.do(t, e.admin, http.MethodGet, "/api/models/hidden", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detail), `"text":""`) {
		t.Fatalf("cleared text not empty: %d %s", code, detail)
	}

	// Text dimensions reject text writes once archived, and scores on them never count.
	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions/"+itoa(textID)+"/archive", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("archive text dimension = %d", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, textPath, map[string]any{"text": "late"}, nil)
	if code != http.StatusNotFound {
		t.Fatalf("archived text dimension write = %d, want 404", code)
	}

	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/export", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"hidden": true`) || !strings.Contains(string(body), `"texts": [`) {
		t.Fatalf("export missing new fields: %d", code)
	}
}

type baselineDimension struct {
	ID                   int64    `json:"id"`
	Name                 string   `json:"name"`
	Weight               int      `json:"weight"`
	BaselineMax          *float64 `json:"baselineMax"`
	EffectiveBaselineMax *float64 `json:"effectiveBaselineMax"`
}

func (e *env) dimensionBaselines(t *testing.T, client *http.Client, path string) []baselineDimension {
	t.Helper()
	code, body, _ := e.do(t, client, http.MethodGet, path, nil, nil)
	if code != http.StatusOK {
		t.Fatalf("GET %s = %d %s", path, code, body)
	}
	if path == "/api/export" {
		var out struct {
			Editions []struct {
				Dimensions []baselineDimension `json:"dimensions"`
			} `json:"editions"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			t.Fatalf("parse %s: %v", path, err)
		}
		if len(out.Editions) == 0 {
			return nil
		}
		return out.Editions[0].Dimensions
	}
	var out struct {
		Dimensions []baselineDimension `json:"dimensions"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	return out.Dimensions
}

func TestEffectiveBaselineNullKeys(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	e.ensureDefaultEdition(t)
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": "v1", "name": "Empty", "description": "", "weight": 10,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create unscored dimension = %d %s", code, body)
	}
	var created map[string]any
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	if _, ok := created["effectiveBaselineMax"]; ok {
		t.Fatalf("write response must omit the effective baseline: %s", body)
	}

	for _, path := range []string{"/api/dimensions", "/api/export"} {
		code, body, _ := e.do(t, e.admin, http.MethodGet, path, nil, nil)
		if code != http.StatusOK {
			t.Fatalf("GET %s = %d %s", path, code, body)
		}
		var dims []map[string]any
		if path == "/api/export" {
			var payload struct {
				Editions []struct {
					Dimensions []map[string]any `json:"dimensions"`
				} `json:"editions"`
			}
			if err := json.Unmarshal(body, &payload); err != nil {
				t.Fatalf("parse %s: %v", path, err)
			}
			dims = payload.Editions[0].Dimensions
		} else {
			var payload struct {
				Dimensions []map[string]any `json:"dimensions"`
			}
			if err := json.Unmarshal(body, &payload); err != nil {
				t.Fatalf("parse %s: %v", path, err)
			}
			dims = payload.Dimensions
		}
		found := false
		for _, dimension := range dims {
			if dimension["name"] != "Empty" {
				continue
			}
			found = true
			value, ok := dimension["effectiveBaselineMax"]
			if !ok || value != nil {
				t.Fatalf("%s must return a null effective baseline, got %+v", path, dimension)
			}
		}
		if !found {
			t.Fatalf("%s missing the unscored dimension", path)
		}
	}

	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/bootstrap", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("bootstrap = %d %s", code, body)
	}
	var bootstrap struct {
		Dimensions []map[string]any `json:"dimensions"`
	}
	if err := json.Unmarshal(body, &bootstrap); err != nil {
		t.Fatal(err)
	}
	for _, dimension := range bootstrap.Dimensions {
		if _, ok := dimension["effectiveBaselineMax"]; ok {
			t.Fatalf("bootstrap must omit the effective baseline: %+v", dimension)
		}
	}
}

func scoreOfSlug(ranking rankingOutput, slug string) *float64 {
	for _, model := range ranking.Models {
		if model.Slug == slug {
			return model.Score
		}
	}
	return nil
}

func TestDimensionBaselineFlow(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	e.ensureDefaultEdition(t)
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": "v1", "name": "Quality", "description": "", "weight": 100, "baselineMax": 10,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create with baseline = %d %s", code, body)
	}
	if strings.Contains(string(body), "effectiveBaselineMax") {
		t.Fatalf("write response must not invent an effective baseline: %s", body)
	}
	var created baselineDimension
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	if created.BaselineMax == nil || *created.BaselineMax != 10 {
		t.Fatalf("created baseline = %+v", created.BaselineMax)
	}
	createModel(t, e, "low", "Low")
	createModel(t, e, "high", "High")
	for slug, value := range map[string]float64{"low": 8, "high": 12} {
		code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/models/"+slug+"/scores/"+itoa(created.ID), map[string]any{"value": value}, nil)
		if code != http.StatusOK {
			t.Fatalf("score %s = %d %s", slug, code, body)
		}
	}

	ranking := e.rankings(t, e.anon)
	if got := scoreOfSlug(ranking, "low"); got == nil || math.Abs(*got-80) > 1e-9 {
		t.Fatalf("fixed baseline score = %v, want 80", got)
	}
	if got := scoreOfSlug(ranking, "high"); got == nil || math.Abs(*got-120) > 1e-9 {
		t.Fatalf("above-baseline score = %v, want 120", got)
	}
	dimension := ranking.Dimensions[0]
	if dimension.BaselineMax == nil || *dimension.BaselineMax != 10 ||
		dimension.EffectiveBaselineMax == nil || *dimension.EffectiveBaselineMax != 10 {
		t.Fatalf("ranking baseline fields = %+v", dimension)
	}

	path := "/api/dimensions/" + itoa(created.ID)
	// Omitting the field keeps the stored baseline.
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"weight": 100}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"baselineMax":10`) {
		t.Fatalf("omitted baseline = %d %s", code, body)
	}
	// Explicit null restores the automatic baseline.
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"baselineMax": nil}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"baselineMax":null`) {
		t.Fatalf("clear baseline = %d %s", code, body)
	}
	ranking = e.rankings(t, e.anon)
	if got := scoreOfSlug(ranking, "low"); got == nil || math.Abs(*got-100*8.0/12.0) > 1e-9 {
		t.Fatalf("automatic baseline score = %v, want 66.67", got)
	}
	if dimension := ranking.Dimensions[0]; dimension.EffectiveBaselineMax == nil || *dimension.EffectiveBaselineMax != 12 {
		t.Fatalf("automatic baseline = %+v", dimension.EffectiveBaselineMax)
	}
	if list := e.dimensionBaselines(t, e.admin, "/api/dimensions"); list[0].EffectiveBaselineMax == nil || *list[0].EffectiveBaselineMax != 12 {
		t.Fatalf("dimension list baseline = %+v", list[0])
	}
	if exported := e.dimensionBaselines(t, e.admin, "/api/export"); exported[0].EffectiveBaselineMax == nil || *exported[0].EffectiveBaselineMax != 12 {
		t.Fatalf("export baseline = %+v", exported[0])
	}
	code, detail, _ := e.do(t, e.admin, http.MethodGet, "/api/models/low", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("detail = %d", code)
	}
	var detailOut struct {
		Score      *float64            `json:"score"`
		Dimensions []baselineDimension `json:"dimensions"`
	}
	if err := json.Unmarshal(detail, &detailOut); err != nil {
		t.Fatal(err)
	}
	if detailOut.Score == nil || math.Abs(*detailOut.Score-100*8.0/12.0) > 1e-9 {
		t.Fatalf("detail score = %v", detailOut.Score)
	}
	if detailOut.Dimensions[0].EffectiveBaselineMax == nil || *detailOut.Dimensions[0].EffectiveBaselineMax != 12 {
		t.Fatalf("detail baseline = %+v", detailOut.Dimensions[0])
	}

	for _, value := range []float64{0, -1} {
		code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"baselineMax": value}, nil)
		if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), `"baselineMax"`) {
			t.Fatalf("baseline %v = %d %s, want 422", value, code, body)
		}
	}
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": "v1", "name": "Bad", "description": "", "weight": 10, "baselineMax": 0,
	}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "baselineMax") {
		t.Fatalf("create baseline 0 = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": "v1", "name": "BadType", "description": "", "weight": 10, "baselineMax": "ten",
	}, nil)
	if code != http.StatusBadRequest {
		t.Fatalf("create baseline type error = %d %s, want 400", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"baselineMax": "ten"}, nil)
	if code != http.StatusBadRequest {
		t.Fatalf("baseline type error = %d %s, want 400", code, body)
	}

	// Text dimensions never carry a baseline, even through the write API.
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": "v1", "name": "TextFixed", "description": "", "weight": 0, "textMode": true, "baselineMax": 5,
	}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), `"baselineMax"`) {
		t.Fatalf("create text dimension with baseline = %d %s, want 422", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"textMode": true, "weight": 0}, nil)
	if code != http.StatusOK {
		t.Fatalf("switch to text = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"baselineMax": 4}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), `"baselineMax"`) {
		t.Fatalf("text dimension baseline = %d %s, want 422", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"baselineMax": nil}, nil)
	if code != http.StatusOK {
		t.Fatalf("clear text baseline = %d %s", code, body)
	}
}

func TestHiddenModelDrivesPublicBaseline(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	dimID := createDimension(t, e, "Reasoning", 100)
	createModel(t, e, "visible", "Visible")
	createModel(t, e, "secret", "Secret")
	for slug, value := range map[string]float64{"visible": 8, "secret": 10} {
		code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/models/"+slug+"/scores/"+itoa(dimID), map[string]any{"value": value}, nil)
		if code != http.StatusOK {
			t.Fatalf("score %s = %d %s", slug, code, body)
		}
	}
	code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/editions/v1/models", map[string]any{
		"hidden": map[string]bool{"secret": true},
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("hide = %d %s", code, body)
	}

	public := e.rankings(t, e.anon)
	if len(public.Models) != 1 || public.Models[0].Slug != "visible" {
		t.Fatalf("hidden model leaked into the public ranking: %+v", public.Models)
	}
	if got := scoreOfSlug(public, "visible"); got == nil || math.Abs(*got-80) > 1e-9 {
		t.Fatalf("public score = %v, want 80", got)
	}
	if dimension := public.Dimensions[0]; dimension.EffectiveBaselineMax == nil || *dimension.EffectiveBaselineMax != 10 {
		t.Fatalf("public baseline must include hidden models: %+v", dimension)
	}
	if list := e.dimensionBaselines(t, e.admin, "/api/dimensions"); list[0].EffectiveBaselineMax == nil || *list[0].EffectiveBaselineMax != 10 {
		t.Fatalf("dimension list baseline = %+v", list[0])
	}
	if exported := e.dimensionBaselines(t, e.admin, "/api/export"); exported[0].EffectiveBaselineMax == nil || *exported[0].EffectiveBaselineMax != 10 {
		t.Fatalf("export baseline = %+v", exported[0])
	}

	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/rankings?includeHidden=1", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"slug":"secret"`) {
		t.Fatalf("admin hidden ranking = %d %s", code, body)
	}
	var withHidden rankingOutput
	if err := json.Unmarshal(body, &withHidden); err != nil {
		t.Fatal(err)
	}
	if got := scoreOfSlug(withHidden, "secret"); got == nil || math.Abs(*got-100) > 1e-9 {
		t.Fatalf("hidden score = %v, want 100", got)
	}

	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/models/secret/archive", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("archive hidden model = %d %s", code, body)
	}
	public = e.rankings(t, e.anon)
	if got := scoreOfSlug(public, "visible"); got == nil || math.Abs(*got-100) > 1e-9 {
		t.Fatalf("archived model must leave the baseline: score = %v, want 100", got)
	}
	if dimension := public.Dimensions[0]; dimension.EffectiveBaselineMax == nil || *dimension.EffectiveBaselineMax != 8 {
		t.Fatalf("archived model raised the baseline: %+v", dimension)
	}
}

func TestDimensionGroupNameFlow(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	e.ensureDefaultEdition(t)

	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": "v1", "name": "Reasoning", "description": "", "weight": 50, "groupName": "  通用能力  ",
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create with group = %d %s", code, body)
	}
	var created struct {
		ID        int64  `json:"id"`
		GroupName string `json:"groupName"`
	}
	if err := json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	if created.GroupName != "通用能力" {
		t.Fatalf("group name must be trimmed: %q", created.GroupName)
	}

	path := "/api/dimensions/" + itoa(created.ID)
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"weight": 40}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"groupName":"通用能力"`) {
		t.Fatalf("omitted group must be kept = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"groupName": nil}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"groupName":""`) {
		t.Fatalf("explicit null must clear = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"groupName": strings.Repeat("组", 21)}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), "groupName") {
		t.Fatalf("over-long group = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, path, map[string]any{"groupName": "通用能力"}, nil)
	if code != http.StatusOK {
		t.Fatalf("assign group = %d %s", code, body)
	}

	dims := e.rankings(t, e.anon).Dimensions
	if len(dims) != 1 || dims[0].GroupName != "通用能力" {
		t.Fatalf("rankings group name = %+v", dims)
	}
}

func TestScoreSkipFlowAndGuards(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	dimID := createDimension(t, e, "Reasoning", 50)
	zeroID := createDimension(t, e, "Unused", 0)
	textID := createTextDimension(t, e, "Notes")
	createModel(t, e, "m", "Model")
	skipPath := func(id int64) string { return "/api/models/m/skips/" + itoa(id) }

	code, body, _ := e.do(t, e.admin, http.MethodPut, "/api/models/m/scores/"+itoa(dimID), map[string]any{"value": 7}, nil)
	if code != http.StatusOK {
		t.Fatalf("seed score = %d %s", code, body)
	}

	code, _, _ = e.do(t, e.anon, http.MethodPut, skipPath(dimID), nil, nil)
	if code != http.StatusUnauthorized {
		t.Fatalf("anonymous skip = %d, want 401", code)
	}
	before := e.rankings(t, e.admin)
	for i := range before.Models {
		if before.Models[i].Slug == "m" && before.Models[i].ScoredCount != 1 {
			t.Fatalf("scored count before the skip = %+v", before.Models[i])
		}
	}
	for i := 0; i < 2; i++ {
		code, body, _ := e.do(t, e.admin, http.MethodPut, skipPath(dimID), nil, nil)
		if code != http.StatusNoContent {
			t.Fatalf("skip #%d = %d %s", i+1, code, body)
		}
	}
	// A zero-weight dimension keeps its weight in the denominator, so the state
	// stays writable exactly like a zero-weight rating.
	code, body, _ = e.do(t, e.admin, http.MethodPut, skipPath(zeroID), nil, nil)
	if code != http.StatusNoContent {
		t.Fatalf("zero-weight skip = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, skipPath(textID), nil, nil)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("text dimension skip = %d %s, want 422", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/missing/skips/"+itoa(dimID), nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("unknown model skip = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/m/skips/999999", nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("unknown dimension skip = %d %s", code, body)
	}

	ranking := e.rankings(t, e.admin)
	for i := range ranking.Models {
		if ranking.Models[i].Slug == "m" {
			row := ranking.Models[i]
			if len(row.Skips) != 2 || !containsID(row.Skips, dimID) || !containsID(row.Skips, zeroID) {
				t.Fatalf("ranking skips = %+v", row)
			}
			// A skipped dimension keeps its stored rating but leaves the count.
			if row.Scores[""+itoa(dimID)] != 7 || row.ScoredCount != 0 {
				t.Fatalf("skip must keep the rating and drop the count: %+v", row)
			}
		}
	}
	for _, dimension := range ranking.Dimensions {
		if dimension.SkipMedian == nil {
			t.Fatalf("every numeric dimension must expose skipMedian: %+v", dimension)
		}
	}
	code, detail, _ := e.do(t, e.admin, http.MethodGet, "/api/models/m", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detail), `"skips":[`+itoa(dimID)) {
		t.Fatalf("detail skips = %d %s", code, detail)
	}

	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions/"+itoa(zeroID)+"/archive", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("archive dimension = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, skipPath(zeroID), nil, nil)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("archived dimension skip = %d %s, want 422", code, body)
	}

	for i := 0; i < 2; i++ {
		code, body, _ = e.do(t, e.admin, http.MethodDelete, skipPath(dimID), nil, nil)
		if code != http.StatusNoContent {
			t.Fatalf("delete skip #%d = %d %s", i+1, code, body)
		}
	}
	ranking = e.rankings(t, e.admin)
	for i := range ranking.Models {
		if ranking.Models[i].Slug == "m" && containsID(ranking.Models[i].Skips, dimID) {
			t.Fatalf("skip survived deletion: %+v", ranking.Models[i])
		}
	}
}

func containsID(values []int64, want int64) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestEditionManagementAndIsolation(t *testing.T) {
	e := newEnv(t)

	// Anonymous access to write endpoints and edition model manager must fail with 401.
	for _, tc := range []struct{ method, path string }{
		{http.MethodPost, "/api/editions"},
		{http.MethodPut, "/api/editions/order"},
		{http.MethodPatch, "/api/editions/v1"},
		{http.MethodPost, "/api/editions/v1/copy"},
		{http.MethodDelete, "/api/editions/v1"},
		{http.MethodGet, "/api/editions/v1/models"},
		{http.MethodPut, "/api/editions/v1/models"},
	} {
		code, _, _ := e.do(t, e.anon, tc.method, tc.path, nil, nil)
		if code != http.StatusUnauthorized {
			t.Fatalf("anon %s %s = %d, want 401", tc.method, tc.path, code)
		}
	}

	// Empty state returns safe null edition for anonymous rankings.
	code, body, _ := e.do(t, e.anon, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"edition":null`) {
		t.Fatalf("empty anon rankings = %d %s", code, body)
	}

	e.login(t)
	// Reserved slug "order" rejected.
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/editions", map[string]any{
		"name": "Order", "slug": "order", "rankingNotes": "",
	}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), `"slug"`) {
		t.Fatalf("reserved slug order = %d %s", code, body)
	}

	// Create draft v1 -> anon sees 0 editions, admin sees 1 draft; setting draft default -> 422.
	v1ID := createEdition(t, e, "v1", "第 1 期", false, false)
	code, body, _ = e.do(t, e.anon, http.MethodGet, "/api/editions", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"editions":[]`) {
		t.Fatalf("anon leaked draft edition = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/v1", map[string]any{"isDefault": true}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), `"isDefault"`) {
		t.Fatalf("draft as default = %d %s", code, body)
	}

	// Publish v1 as default and populate dimension + models.
	code, body, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/v1", map[string]any{
		"published": true, "isDefault": true, "rankingNotes": "v1 notes",
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("publish v1 = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
		"editionSlug": "v1", "name": "Reasoning", "description": "", "weight": 100,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create dim v1 = %d %s", code, body)
	}
	var d1 struct {
		ID int64 `json:"id"`
	}
	_ = json.Unmarshal(body, &d1)

	// Create m1 in v1, m2 unjoined.
	for _, m := range []struct {
		slug, name, ed string
	}{
		{"m1", "Model 1", "v1"},
		{"m2", "Model 2", ""},
	} {
		code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/models", map[string]any{
			"slug": m.slug, "name": m.name, "vendor": "V", "notes": "private", "editionSlug": m.ed,
		}, nil)
		if code != http.StatusCreated {
			t.Fatalf("create %s = %d %s", m.slug, code, body)
		}
	}
	// Unjoined model m2 detail: 404 anon, 200 (edition: null) admin!
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/models/m2", nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("unjoined model anon detail = %d, want 404", code)
	}
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/models/m2", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"edition":null`) || !strings.Contains(string(body), `"dimensions":[]`) {
		t.Fatalf("unjoined model admin detail = %d %s", code, body)
	}
	// Scoring unjoined m2 -> 422 ErrNotInEdition.
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/models/m2/scores/"+itoa(d1.ID), map[string]any{"value": 8}, nil)
	if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), `"modelSlug"`) {
		t.Fatalf("score unjoined model = %d %s", code, body)
	}

	// Score m1, join m2 + score m2, then remove m2 (score retained) -> excluded from baseline/rankings.
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/m1/scores/"+itoa(d1.ID), map[string]any{"value": 8}, nil)
	if code != http.StatusOK {
		t.Fatal("score m1")
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/editions/v1/models", map[string]any{"add": []string{"m2"}}, nil)
	if code != http.StatusOK {
		t.Fatal("add m2")
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/m2/scores/"+itoa(d1.ID), map[string]any{"value": 10}, nil)
	if code != http.StatusOK {
		t.Fatal("score m2")
	}
	code, body, _ = e.do(t, e.admin, http.MethodPut, "/api/editions/v1/models", map[string]any{"remove": []string{"m2"}}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"joined":false`) || !strings.Contains(string(body), `"scoreCount":1`) {
		t.Fatalf("remove m2 keeping retained score = %d %s", code, body)
	}
	r1 := e.rankings(t, e.anon)
	if len(r1.Models) != 1 || *r1.Dimensions[0].EffectiveBaselineMax != 8 {
		t.Fatalf("removed model affected ranking/baseline: %+v", r1)
	}

	// Copy validation: copyScores without copyModels -> 422, reserved slug order -> 422.
	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/editions/v1/copy", map[string]any{
		"name": "Bad", "slug": "v2", "copyDimensions": true, "copyModels": false, "copyScores": true,
	}, nil)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("copy invalid deps = %d, want 422", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/editions/v1/copy", map[string]any{
		"name": "Bad", "slug": "order", "copyDimensions": true, "copyModels": true, "copyScores": true,
	}, nil)
	if code != http.StatusUnprocessableEntity {
		t.Fatalf("copy reserved slug order = %d, want 422", code)
	}

	// Copy v1 -> v2 (draft, position 1). Removed m2 retained score does not leak into v2.
	code, body, _ = e.do(t, e.admin, http.MethodPost, "/api/editions/v1/copy", map[string]any{
		"name": "第 2 期", "slug": "v2", "copyDimensions": true, "copyModels": true, "copyScores": true, "copyNotes": true,
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("copy v2 = %d %s", code, body)
	}
	var v2 struct {
		ID        int64 `json:"id"`
		Published bool  `json:"published"`
		Position  int   `json:"position"`
	}
	_ = json.Unmarshal(body, &v2)
	if v2.Published || v2.Position != 1 {
		t.Fatalf("copied v2 = %+v", v2)
	}
	// Anon access to draft v2 returns 404; admin reads v2 and resolves v2 via dimensionId.
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/rankings?edition=v2", nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("anon draft rankings = %d, want 404", code)
	}
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/dimensions?edition=v2", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("admin v2 dims = %d %s", code, body)
	}
	var v2Dims struct {
		Dimensions []struct {
			ID int64 `json:"id"`
		} `json:"dimensions"`
	}
	_ = json.Unmarshal(body, &v2Dims)
	v2DimID := v2Dims.Dimensions[0].ID

	// Resolve edition by dimensionId cleanly locates draft v2!
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/rankings?includeHidden=1&dimensionId="+itoa(v2DimID), nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"slug":"v2"`) {
		t.Fatalf("rankings by dimensionId = %d %s", code, body)
	}

	// Publish v2, hide m1 only in v2, share global commentary on m1 -> cross-edition isolation!
	code, _, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/v2", map[string]any{"published": true}, nil)
	if code != http.StatusOK {
		t.Fatal("publish v2")
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/editions/v2/models", map[string]any{"hidden": map[string]bool{"m1": true}}, nil)
	if code != http.StatusOK {
		t.Fatal("hide m1 in v2")
	}
	code, _, _ = e.do(t, e.admin, http.MethodPatch, "/api/models/m1", map[string]any{"commentary": "global review", "commentaryPublic": true}, nil)
	if code != http.StatusOK {
		t.Fatal("update commentary")
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, "/api/models/m1?edition=v1", nil, nil)
	if code != http.StatusOK || strings.Contains(string(body), `"slug":"v2"`) || !strings.Contains(string(body), "global review") {
		t.Fatalf("anon m1 v1 detail = %d %s", code, body)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/models/m1?edition=v2", nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("anon m1 hidden in v2 = %d, want 404", code)
	}
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/models/m1?edition=v2", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"hidden":true`) || !strings.Contains(string(body), "global review") {
		t.Fatalf("admin m1 v2 detail = %d %s", code, body)
	}

	// Reorder editions -> v1 first, v2 second; unpublishing default v1 auto-clears default and falls back to v2!
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/editions/order", map[string]any{"ids": []int64{v1ID, v2.ID}}, nil)
	if code != http.StatusNoContent {
		t.Fatal("reorder editions")
	}
	code, body, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/v1", map[string]any{"published": false}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"isDefault":false`) {
		t.Fatalf("unpublish default must clear isDefault = %d %s", code, body)
	}
	code, body, _ = e.do(t, e.anon, http.MethodGet, "/api/editions", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"defaultEditionSlug":"v2"`) {
		t.Fatalf("fallback default edition = %d %s", code, body)
	}

	// Delete v1 -> global models m1, m2 remain intact.
	code, _, _ = e.do(t, e.admin, http.MethodDelete, "/api/editions/v1", nil, nil)
	if code != http.StatusNoContent {
		t.Fatal("delete v1")
	}
	code, body, _ = e.do(t, e.admin, http.MethodGet, "/api/models", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"slug":"m1"`) || !strings.Contains(string(body), `"slug":"m2"`) {
		t.Fatalf("deleting edition must keep global models = %d %s", code, body)
	}
}

func TestPerEditionImputationPolicyIsolationCopyAndExport(t *testing.T) {
	e := newEnv(t)
	e.login(t)

	// Validation: invalid mode, out-of-range percent, and POST pct mode missing percent.
	for _, tc := range []struct {
		payload map[string]any
		wantKey string
	}{
		{map[string]any{"name": "Bad1", "slug": "bad1", "skipPolicy": "bogus", "skipPercent": 60}, `"skipPolicy"`},
		{map[string]any{"name": "Bad2", "slug": "bad2", "unratedPolicy": "mean_pct", "unratedPercent": 101}, `"unratedPercent"`},
		{map[string]any{"name": "Bad3", "slug": "bad3", "unratedPolicy": "mean_pct"}, `"unratedPercent"`},
	} {
		code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/editions", tc.payload, nil)
		if code != http.StatusUnprocessableEntity || !strings.Contains(string(body), tc.wantKey) {
			t.Fatalf("post validation %+v = %d %s, want 422 %s", tc.payload, code, body, tc.wantKey)
		}
	}

	// Create v1 (default 60% median skip, exclude unrated) and v2 (80% mean skip, 50% median unrated).
	createEdition(t, e, "v1", "第 1 期", true, true)
	code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/editions", map[string]any{
		"name": "第 2 期", "slug": "v2", "skipPolicy": "exclude", "unratedPolicy": "exclude",
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create v2 = %d %s", code, body)
	}
	// Policy-only PATCH must pass empty-patch guard and apply new rules.
	code, body, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/v2", map[string]any{
		"published": true, "skipPolicy": "mean_pct", "skipPercent": 80, "unratedPolicy": "median_pct", "unratedPercent": 50,
	}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"skipPolicy":"mean_pct"`) {
		t.Fatalf("patch v2 policy = %d %s", code, body)
	}

	// Seed identical dimensions & scores in v1 and v2; include an unrated model + zero-weight-only model.
	for _, m := range []struct{ slug, name string }{{"a", "Alpha"}, {"b", "Beta"}, {"u", "Unrated"}, {"z", "ZeroOnly"}} {
		createModel(t, e, m.slug, m.name)
	}
	seedEdition := func(slug string) {
		var d1, d2, d0 int64
		for _, spec := range []struct {
			name   string
			weight int
			out    *int64
		}{
			{"Reasoning", 60, &d1}, {"Coding", 40, &d2}, {"Notes", 0, &d0},
		} {
			code, body, _ := e.do(t, e.admin, http.MethodPost, "/api/dimensions", map[string]any{
				"editionSlug": slug, "name": spec.name, "weight": spec.weight, "baselineMax": 10,
			}, nil)
			if code != http.StatusCreated {
				t.Fatalf("create dim %s/%s = %d %s", slug, spec.name, code, body)
			}
			var d struct {
				ID int64 `json:"id"`
			}
			_ = json.Unmarshal(body, &d)
			*spec.out = d.ID
		}
		_, _, _ = e.do(t, e.admin, http.MethodPut, "/api/editions/"+slug+"/models", map[string]any{
			"add": []string{"a", "b", "u", "z"},
		}, nil)
		_, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/a/scores/"+itoa(d1), map[string]any{"value": 8}, nil)
		_, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/a/scores/"+itoa(d2), map[string]any{"value": 10}, nil)
		_, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/b/scores/"+itoa(d1), map[string]any{"value": 6}, nil)
		_, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/b/skips/"+itoa(d2), nil, nil)
		_, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/z/scores/"+itoa(d0), map[string]any{"value": 9}, nil)
	}
	seedEdition("v1")
	seedEdition("v2")

	// v1: d2 single-candidate P60 skipMedian=100, unratedValue=null; Beta = (0.6*60 + 0.4*100) = 76.
	code, body1, _ := e.do(t, e.anon, http.MethodGet, "/api/rankings?edition=v1", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(body1), `"unratedValue":null`) {
		t.Fatalf("v1 rankings = %d %s", code, body1)
	}
	var r1 rankingOutput
	_ = json.Unmarshal(body1, &r1)
	// v2: d2 mean 100 * 80% = 80; Beta = (0.6*60 + 0.4*80) = 68; u & z remain unranked!
	code, body2, _ := e.do(t, e.anon, http.MethodGet, "/api/rankings?edition=v2", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("v2 rankings = %d %s", code, body2)
	}
	var r2 rankingOutput
	_ = json.Unmarshal(body2, &r2)

	findRow := func(out rankingOutput, slug string) (float64, bool, *int) {
		for _, m := range out.Models {
			if m.Slug == slug {
				if m.Score == nil {
					return 0, false, m.Rank
				}
				return *m.Score, true, m.Rank
			}
		}
		t.Fatalf("missing %s", slug)
		return 0, false, nil
	}
	if s1, ok1, _ := findRow(r1, "b"); !ok1 || math.Abs(s1-76) > 1e-6 {
		t.Fatalf("v1 beta = %v, want 76", s1)
	}
	if s2, ok2, _ := findRow(r2, "b"); !ok2 || math.Abs(s2-68) > 1e-6 {
		t.Fatalf("v2 beta = %v, want 68", s2)
	}
	for _, slug := range []string{"u", "z"} {
		if _, ok, rank := findRow(r2, slug); ok || rank != nil {
			t.Fatalf("v2 %s must stay unrated/unranked, got ok=%v rank=%v", slug, ok, rank)
		}
	}

	// Policy-only PATCH to exclude skip -> skipMedian becomes null in rankings & model detail.
	code, body, _ = e.do(t, e.admin, http.MethodPatch, "/api/editions/v2", map[string]any{"skipPolicy": "exclude"}, nil)
	if code != http.StatusOK || !strings.Contains(string(body), `"skipPolicy":"exclude"`) {
		t.Fatalf("patch skip exclude = %d %s", code, body)
	}
	code, detailBody, _ := e.do(t, e.admin, http.MethodGet, "/api/models/b?edition=v2", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(detailBody), `"skipMedian":null`) || !strings.Contains(string(detailBody), `"unratedValue":`) {
		t.Fatalf("v2 model detail = %d %s", code, detailBody)
	}

	// Copy v2 -> v3 inherits policy, and /api/export preserves all editions' policies.
	code, copyBody, _ := e.do(t, e.admin, http.MethodPost, "/api/editions/v2/copy", map[string]any{
		"name": "第 3 期", "slug": "v3", "copyDimensions": true, "copyModels": true,
	}, nil)
	if code != http.StatusCreated || !strings.Contains(string(copyBody), `"skipPolicy":"exclude"`) || !strings.Contains(string(copyBody), `"unratedPercent":50`) {
		t.Fatalf("copy v3 policy = %d %s", code, copyBody)
	}
	code, expBody, _ := e.do(t, e.admin, http.MethodGet, "/api/export", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(expBody), `"unratedPolicy": "median_pct"`) || !strings.Contains(string(expBody), `"skipPercent": 60`) {
		t.Fatalf("export policies = %d %s", code, expBody)
	}
}

func TestCacheInvalidationAndIsolation(t *testing.T) {
	e := newEnv(t)
	e.login(t)
	e.ensureDefaultEdition(t)

	d1 := createDimension(t, e, "Logic", 100)
	createModel(t, e, "a", "Alpha")
	createModel(t, e, "b", "Beta")

	// Hide "b" so anonymous and admin+includeHidden stay strictly isolated.
	code, _, _ := e.do(t, e.admin, http.MethodPut, "/api/editions/v1/models", map[string]any{
		"hidden": map[string]bool{"b": true},
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("hide b = %d", code)
	}
	// Create an unpublished draft edition.
	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/editions", map[string]any{
		"name": "Draft", "slug": "draft-1",
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create draft = %d", code)
	}

	// Score put invalidates cache.
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/a/scores/"+itoa(d1), map[string]any{"value": 80}, nil)
	if code != http.StatusOK {
		t.Fatalf("put score = %d", code)
	}
	// Warm anonymous cache and verify no-store header.
	code, pubBody, hdr := e.do(t, e.anon, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK || hdr.Get("Cache-Control") != "no-store" || strings.Contains(string(pubBody), `"slug":"b"`) {
		t.Fatalf("anon rankings = %d cc=%q body=%s", code, hdr.Get("Cache-Control"), pubBody)
	}
	// Admin includeHidden sees "b" without polluting anon cache.
	code, adminBody, _ := e.do(t, e.admin, http.MethodGet, "/api/rankings?includeHidden=1", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(adminBody), `"slug":"b"`) {
		t.Fatalf("admin rankings = %d %s", code, adminBody)
	}
	// Draft edition 404 for anonymous even after admin accesses it.
	code, _, _ = e.do(t, e.admin, http.MethodGet, "/api/rankings?edition=draft-1", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("admin draft = %d", code)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/rankings?edition=draft-1", nil, nil)
	if code != http.StatusNotFound {
		t.Fatalf("anon draft = %d, want 404", code)
	}
	// Skip invalidates cache immediately.
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/models/a/skips/"+itoa(d1), nil, nil)
	if code != http.StatusNoContent {
		t.Fatalf("put skip = %d", code)
	}
	code, afterSkip, _ := e.do(t, e.anon, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK || !strings.Contains(string(afterSkip), `"skips":[`+itoa(d1)+`]`) {
		t.Fatalf("rankings after skip = %d %s", code, afterSkip)
	}
	// Archive model invalidates cache.
	code, _, _ = e.do(t, e.admin, http.MethodPost, "/api/models/a/archive", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("archive a = %d", code)
	}
	code, afterArchive, _ := e.do(t, e.anon, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK || strings.Contains(string(afterArchive), `"slug":"a"`) {
		t.Fatalf("rankings after archive = %d %s", code, afterArchive)
	}
	// Maintenance toggle invalidates displaySettings cache.
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/display-settings", map[string]any{
		"scorePercentageMode": false, "scorePercentageMaxMode": false, "maintenanceMode": true,
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("enable maintenance = %d", code)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusServiceUnavailable {
		t.Fatalf("rankings under maintenance = %d, want 503", code)
	}
	code, _, _ = e.do(t, e.admin, http.MethodPut, "/api/display-settings", map[string]any{
		"scorePercentageMode": false, "scorePercentageMaxMode": false, "maintenanceMode": false,
	}, nil)
	if code != http.StatusOK {
		t.Fatalf("disable maintenance = %d", code)
	}
	code, _, _ = e.do(t, e.anon, http.MethodGet, "/api/rankings", nil, nil)
	if code != http.StatusOK {
		t.Fatalf("rankings after maintenance off = %d, want 200", code)
	}
}
