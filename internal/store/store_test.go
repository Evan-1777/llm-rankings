package store

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"path/filepath"
	"testing"
	"time"

	"llmrank/migrations"
)

func notePtr(value string) *string { return &value }

func ptrFloat(value float64) *float64 { return &value }

func modelUpdate(m Model) ModelUpdate {
	return ModelUpdate{
		Name:             m.Name,
		Vendor:           m.Vendor,
		Notes:            m.Notes,
		Commentary:       m.Commentary,
		CommentaryPublic: m.CommentaryPublic,
		CommentaryAt:     m.CommentaryAt,
	}
}

func mustEdition(t *testing.T, s *Store, slug string) Edition {
	t.Helper()
	e, err := s.CreateEdition(context.Background(), slug, "Edition "+slug, "", DefaultEditionImputation())
	if err != nil {
		t.Fatalf("create edition %s: %v", slug, err)
	}
	return e
}

func openTest(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test.db")
	s, err := Open(path)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { s.Close() })
	return s, path
}

func TestMigrationCreatesEmptySchema(t *testing.T) {
	s, path := openTest(t)
	ctx := context.Background()
	editions, err := s.ListEditions(ctx, true)
	if err != nil {
		t.Fatalf("list editions: %v", err)
	}
	if len(editions) != 0 {
		t.Fatalf("expected empty editions, got %+v", editions)
	}
	var emCount, dimCount, modelCount int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM edition_models`).Scan(&emCount); err != nil || emCount != 0 {
		t.Fatalf("expected 0 edition_models, got %d err=%v", emCount, err)
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM dimensions`).Scan(&dimCount); err != nil || dimCount != 0 {
		t.Fatalf("expected 0 dimensions, got %d err=%v", dimCount, err)
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM models`).Scan(&modelCount); err != nil || modelCount != 0 {
		t.Fatalf("expected 0 models, got %d err=%v", modelCount, err)
	}
	s.Close()

	again, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer again.Close()
	if _, err := again.ListGlobalModels(ctx, false); err != nil {
		t.Fatalf("list after reopen: %v", err)
	}
}

func TestDimensionLifecycle(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")

	d, err := s.CreateDimension(ctx, ed.ID, "Reasoning", "reasoning quality", 25, false, nil, "")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if d.Weight != 25 || d.ArchivedAt != nil || d.BaselineMax != nil || d.EditionID != ed.ID {
		t.Fatalf("unexpected dimension: %+v", d)
	}
	fixed := 7.5
	fixedDim, err := s.CreateDimension(ctx, ed.ID, "Fixed", "", 25, false, &fixed, "")
	if err != nil || fixedDim.BaselineMax == nil || *fixedDim.BaselineMax != 7.5 {
		t.Fatalf("create with baseline: %+v %v", fixedDim, err)
	}
	if _, err := s.CreateDimension(ctx, ed.ID, "ZeroBaseline", "", 10, false, ptrFloat(0), ""); err == nil {
		t.Fatal("baseline 0 must be rejected by the schema")
	}
	if _, err := s.CreateDimension(ctx, ed.ID, "NegativeBaseline", "", 10, false, ptrFloat(-1), ""); err == nil {
		t.Fatal("negative baseline must be rejected by the schema")
	}
	if _, err := s.CreateDimension(ctx, ed.ID, "reasoning", "", 10, false, nil, ""); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate name (case-insensitive) error = %v", err)
	}
	ed2 := mustEdition(t, s, "v2")
	if _, err := s.CreateDimension(ctx, ed2.ID, "reasoning", "", 10, false, nil, ""); err != nil {
		t.Fatalf("same dimension name in another edition must be allowed: %v", err)
	}
	if _, err := s.CreateDimension(ctx, ed.ID, "Bad", "", -1, false, nil, ""); err == nil {
		t.Fatal("weight -1 must be rejected by the schema")
	}
	if _, err := s.CreateDimension(ctx, ed.ID, "Bad2", "", 101, false, nil, ""); err == nil {
		t.Fatal("weight 101 must be rejected by the schema")
	}

	updated, err := s.UpdateDimension(ctx, d.ID, "Reasoning", "updated", 0, false, nil, "")
	if err != nil || updated.Weight != 0 {
		t.Fatalf("update weight: %+v %v", updated, err)
	}
	updated, err = s.UpdateDimension(ctx, d.ID, "Reasoning", "updated", 100, false, nil, "")
	if err != nil || updated.Weight != 100 {
		t.Fatalf("update weight 100: %+v %v", updated, err)
	}
	updated, err = s.UpdateDimension(ctx, d.ID, "Reasoning", "updated", 100, false, &fixed, "")
	if err != nil || updated.BaselineMax == nil || *updated.BaselineMax != 7.5 {
		t.Fatalf("update baseline: %+v %v", updated, err)
	}
	cleared, err := s.UpdateDimension(ctx, d.ID, "Reasoning", "updated", 100, false, nil, "")
	if err != nil || cleared.BaselineMax != nil {
		t.Fatalf("clear baseline: %+v %v", cleared, err)
	}

	archived, err := s.SetDimensionArchived(ctx, d.ID, true)
	if err != nil || archived.ArchivedAt == nil {
		t.Fatalf("archive: %+v %v", archived, err)
	}
	active, _ := s.ListDimensions(ctx, ed.ID, false)
	all, _ := s.ListDimensions(ctx, ed.ID, true)
	if len(active) != 1 || len(all) != 2 {
		t.Fatalf("archive visibility active=%d all=%d", len(active), len(all))
	}
	restored, err := s.SetDimensionArchived(ctx, d.ID, false)
	if err != nil || restored.ArchivedAt != nil {
		t.Fatalf("restore: %+v %v", restored, err)
	}

	m, err := s.CreateModel(ctx, "m1", "Model", "", "", &ed.ID)
	if err != nil {
		t.Fatalf("model: %v", err)
	}
	if _, err := s.UpsertScore(ctx, m.Slug, d.ID, 8, notePtr("note")); err != nil {
		t.Fatalf("score: %v", err)
	}
	if err := s.DeleteDimension(ctx, d.ID); err != nil {
		t.Fatalf("delete dimension: %v", err)
	}
	scores, _ := s.ScoresForModelInEdition(ctx, m.ID, ed.ID)
	if len(scores) != 0 {
		t.Fatalf("cascade left %d scores", len(scores))
	}
}

func TestModelAndScoreLifecycle(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")
	d, _ := s.CreateDimension(ctx, ed.ID, "Quality", "", 100, false, nil, "")
	if stamp, err := s.MaxUpdatedAtForEdition(ctx, ed.ID); err != nil || stamp == nil {
		t.Fatalf("dimension must update max timestamp: %v %v", stamp, err)
	}

	m, err := s.CreateModel(ctx, "gpt-5", "GPT-5", "OpenAI", "private", &ed.ID)
	if err != nil {
		t.Fatalf("create model: %v", err)
	}
	if _, err := s.CreateModel(ctx, "GPT-5", "Other", "", "", &ed.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate slug error = %v", err)
	}
	update := modelUpdate(m)
	update.Notes = "updated private"
	if _, err := s.UpdateModel(ctx, m.ID, update); err != nil {
		t.Fatalf("update model: %v", err)
	}
	updated, _ := s.ModelBySlug(ctx, "gpt-5")
	if updated.Notes != "updated private" {
		t.Fatalf("notes not updated: %+v", updated)
	}

	for _, value := range []float64{0, 10, 12.5, 100} {
		sc, err := s.UpsertScore(ctx, "gpt-5", d.ID, value, notePtr(""))
		if err != nil {
			t.Fatalf("score %v: %v", value, err)
		}
		if sc.Value != value {
			t.Fatalf("stored %v, want %v", sc.Value, value)
		}
	}
	for _, value := range []float64{-1, math.NaN(), math.Inf(1)} {
		if _, err := s.UpsertScore(ctx, "gpt-5", d.ID, value, notePtr("")); !errors.Is(err, ErrInvalid) {
			t.Fatalf("score %v error = %v, want ErrInvalid", value, err)
		}
	}
	if _, err := s.UpsertScore(ctx, "missing", d.ID, 5, notePtr("")); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing model error = %v", err)
	}
	if _, err := s.SetDimensionArchived(ctx, d.ID, true); err != nil {
		t.Fatalf("archive: %v", err)
	}
	if _, err := s.UpsertScore(ctx, "gpt-5", d.ID, 5, notePtr("")); !errors.Is(err, ErrArchived) {
		t.Fatalf("archived dimension error = %v", err)
	}

	scores, _ := s.ScoresForModelInEdition(ctx, m.ID, ed.ID)
	if len(scores) != 1 {
		t.Fatalf("expected one score, got %d", len(scores))
	}
	if _, err := s.MaxUpdatedAtForEdition(ctx, ed.ID); err != nil {
		t.Fatalf("updatedAt: %v", err)
	}
	if err := s.DeleteModel(ctx, m.ID); err != nil {
		t.Fatalf("delete model: %v", err)
	}
	scores, _ = s.ScoresForModelInEdition(ctx, m.ID, ed.ID)
	if len(scores) != 0 {
		t.Fatalf("model cascade left scores")
	}
}

func TestModelCommentaryStorage(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	m, err := s.CreateModel(ctx, "voice", "Voice", "Vendor", "private", nil)
	if err != nil {
		t.Fatalf("create model: %v", err)
	}
	if m.Commentary != "" || m.CommentaryPublic || m.CommentaryAt != "" {
		t.Fatalf("new model commentary defaults = %+v", m)
	}
	patch := modelUpdate(m)
	patch.Commentary = "第一段\nsecond line"
	patch.CommentaryPublic = true
	patch.CommentaryAt = "2026-10-23"
	updated, err := s.UpdateModel(ctx, m.ID, patch)
	if err != nil {
		t.Fatalf("set commentary: %v", err)
	}
	if updated.Commentary != "第一段\nsecond line" || !updated.CommentaryPublic || updated.CommentaryAt != "2026-10-23" {
		t.Fatalf("set commentary result = %+v", updated)
	}

	bySlug, err := s.ModelBySlug(ctx, "voice")
	if err != nil || bySlug.Commentary != updated.Commentary || bySlug.CommentaryPublic != updated.CommentaryPublic || bySlug.CommentaryAt != updated.CommentaryAt {
		t.Fatalf("ModelBySlug commentary = %+v, %v", bySlug, err)
	}
	list, err := s.ListGlobalModels(ctx, false)
	if err != nil || len(list) != 1 || list[0].Commentary != updated.Commentary || !list[0].CommentaryPublic || list[0].CommentaryAt != updated.CommentaryAt {
		t.Fatalf("ListGlobalModels commentary = %+v, %v", list, err)
	}

	patch = modelUpdate(updated)
	patch.Commentary = "重写"
	patch.CommentaryPublic = false
	patch.CommentaryAt = ""
	overwritten, err := s.UpdateModel(ctx, m.ID, patch)
	if err != nil || overwritten.Commentary != "重写" || overwritten.CommentaryPublic || overwritten.CommentaryAt != "" {
		t.Fatalf("overwrite commentary = %+v, %v", overwritten, err)
	}
	patch = modelUpdate(overwritten)
	patch.Commentary = ""
	cleared, err := s.UpdateModel(ctx, m.ID, patch)
	if err != nil || cleared.Commentary != "" || cleared.CommentaryPublic || cleared.CommentaryAt != "" {
		t.Fatalf("clear commentary = %+v, %v", cleared, err)
	}
	if _, err := s.UpdateModel(ctx, m.ID+999, modelUpdate(cleared)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing model commentary error = %v", err)
	}
}

func TestCommentaryMigrationKeepsLegacyModels(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("open legacy: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{
		"001_init.sql", "002_dimension_order.sql", "003_display_settings.sql",
		"004_maintenance_mode.sql", "005_model_visibility_archive.sql", "006_dimension_text_mode.sql",
	} {
		body, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(string(body)); err != nil {
			t.Fatalf("legacy migration %s: %v", name, err)
		}
		if _, err := db.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`, name, nowStamp()); err != nil {
			t.Fatal(err)
		}
	}
	now := nowStamp()
	if _, err := db.Exec(`INSERT INTO models (slug, name, vendor, notes, created_at, updated_at) VALUES ('legacy', 'Legacy', '', '', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	db.Close()

	s, err := Open(path)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer s.Close()
	m, err := s.ModelBySlug(context.Background(), "legacy")
	if err != nil {
		t.Fatalf("legacy model: %v", err)
	}
	if m.Commentary != "" || m.CommentaryPublic || m.CommentaryAt != "" {
		t.Fatalf("legacy commentary defaults = %+v", m)
	}
}

func TestListModelsCompletenessCountsScoreableDimensions(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")
	active, _ := s.CreateDimension(ctx, ed.ID, "Active", "", 50, false, nil, "")
	idle, _ := s.CreateDimension(ctx, ed.ID, "Idle", "", 0, false, nil, "")
	archived, _ := s.CreateDimension(ctx, ed.ID, "Archived", "", 50, false, nil, "")
	if _, err := s.CreateModel(ctx, "m", "Model", "", "", &ed.ID); err != nil {
		t.Fatalf("create model: %v", err)
	}
	for _, id := range []int64{active.ID, idle.ID, archived.ID} {
		if _, err := s.UpsertScore(ctx, "m", id, 8, notePtr("")); err != nil {
			t.Fatalf("score %d: %v", id, err)
		}
	}
	if _, err := s.SetDimensionArchived(ctx, archived.ID, true); err != nil {
		t.Fatalf("archive: %v", err)
	}
	if _, err := s.CreateModel(ctx, "empty", "Empty", "", "", &ed.ID); err != nil {
		t.Fatalf("create empty model: %v", err)
	}
	models, err := s.ListModelsForEdition(ctx, ed.ID)
	if err != nil {
		t.Fatalf("list models: %v", err)
	}
	bySlug := make(map[string]ModelSummary, len(models))
	for _, m := range models {
		bySlug[m.Slug] = m
	}
	if got := bySlug["m"]; got.ScoreCount != 3 || got.ScoredDimensions != 1 {
		t.Fatalf("m completeness = %d scores / %d scoreable, want 3 / 1", got.ScoreCount, got.ScoredDimensions)
	}
	if got := bySlug["empty"]; got.ScoreCount != 0 || got.ScoredDimensions != 0 {
		t.Fatalf("empty model completeness = %+v", got)
	}
	counts, err := s.CountsForEdition(ctx, ed.ID)
	if err != nil {
		t.Fatalf("counts before skip: %v", err)
	}
	if counts.ScoredModels != 1 {
		t.Fatalf("scored models before skip = %d, want 1", counts.ScoredModels)
	}
	if err := s.SetSkip(ctx, "m", active.ID); err != nil {
		t.Fatalf("set skip: %v", err)
	}
	models, err = s.ListModelsForEdition(ctx, ed.ID)
	if err != nil {
		t.Fatalf("list models after skip: %v", err)
	}
	for _, m := range models {
		bySlug[m.Slug] = m
	}
	if got := bySlug["m"]; got.ScoreCount != 3 || got.ScoredDimensions != 0 {
		t.Fatalf("m completeness after skip = %d scores / %d scoreable, want 3 / 0", got.ScoreCount, got.ScoredDimensions)
	}
	if counts, err = s.CountsForEdition(ctx, ed.ID); err != nil {
		t.Fatalf("counts after skip: %v", err)
	} else if counts.ScoredModels != 0 {
		t.Fatalf("scored models after skip = %d, want 0", counts.ScoredModels)
	}
	if err := s.DeleteSkip(ctx, "m", active.ID); err != nil {
		t.Fatalf("delete skip: %v", err)
	}
	models, err = s.ListModelsForEdition(ctx, ed.ID)
	if err != nil {
		t.Fatalf("list models after clearing skip: %v", err)
	}
	for _, m := range models {
		bySlug[m.Slug] = m
	}
	if got := bySlug["m"]; got.ScoreCount != 3 || got.ScoredDimensions != 1 {
		t.Fatalf("m completeness after clearing skip = %d scores / %d scoreable, want 3 / 1", got.ScoreCount, got.ScoredDimensions)
	}
	if counts, err = s.CountsForEdition(ctx, ed.ID); err != nil {
		t.Fatalf("counts after clearing skip: %v", err)
	} else if counts.ScoredModels != 1 {
		t.Fatalf("scored models after clearing skip = %d, want 1", counts.ScoredModels)
	}
}

func ids(dims []Dimension) []int64 {
	out := make([]int64, len(dims))
	for i, d := range dims {
		out[i] = d.ID
	}
	return out
}

func equalIDs(got []Dimension, want ...int64) bool {
	gotIDs := ids(got)
	if len(gotIDs) != len(want) {
		return false
	}
	for i := range want {
		if gotIDs[i] != want[i] {
			return false
		}
	}
	return true
}

func TestDimensionOrderMigrationKeepsLegacyOrder(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("open legacy: %v", err)
	}
	body, err := migrations.FS.ReadFile("001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(string(body)); err != nil {
		t.Fatalf("legacy schema: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES ('001_init.sql', ?)`, nowStamp()); err != nil {
		t.Fatal(err)
	}
	now := nowStamp()
	for i, name := range []string{"First", "Second", "Third"} {
		if _, err := db.Exec(`INSERT INTO dimensions (id, name, description, weight, created_at, updated_at) VALUES (?, ?, '', 10, ?, ?)`,
			int64(i+1)*10, name, now, now); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()

	s, err := Open(path)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer s.Close()
	ed, err := s.EditionBySlug(context.Background(), "v1")
	if err != nil {
		t.Fatalf("expected v1 edition: %v", err)
	}
	dims, err := s.ListDimensions(context.Background(), ed.ID, true)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if !equalIDs(dims, 10, 20, 30) {
		t.Fatalf("legacy order changed: %v", ids(dims))
	}
	if dims[0].Position != 10 || dims[1].Position != 20 || dims[2].Position != 30 {
		t.Fatalf("positions not seeded from ids: %+v", dims)
	}
}

func TestDimensionOrderAppendArchiveRestoreAndRestart(t *testing.T) {
	s, path := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")
	a, _ := s.CreateDimension(ctx, ed.ID, "A", "", 10, false, nil, "")
	b, _ := s.CreateDimension(ctx, ed.ID, "B", "", 10, false, nil, "")
	c, _ := s.CreateDimension(ctx, ed.ID, "C", "", 10, false, nil, "")

	if err := s.ReorderDimensions(ctx, ed.ID, []int64{c.ID, a.ID, b.ID}); err != nil {
		t.Fatalf("reorder: %v", err)
	}
	if _, err := s.SetDimensionArchived(ctx, b.ID, true); err != nil {
		t.Fatalf("archive: %v", err)
	}
	all, _ := s.ListDimensions(ctx, ed.ID, true)
	if !equalIDs(all, c.ID, a.ID, b.ID) {
		t.Fatalf("archive changed order: %v", ids(all))
	}
	if _, err := s.SetDimensionArchived(ctx, b.ID, false); err != nil {
		t.Fatalf("restore: %v", err)
	}
	all, _ = s.ListDimensions(ctx, ed.ID, true)
	if !equalIDs(all, c.ID, a.ID, b.ID) {
		t.Fatalf("restore changed order: %v", ids(all))
	}

	if err := s.DeleteDimension(ctx, c.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	d, _ := s.CreateDimension(ctx, ed.ID, "D", "", 10, false, nil, "")
	all, _ = s.ListDimensions(ctx, ed.ID, true)
	if !equalIDs(all, a.ID, b.ID, d.ID) {
		t.Fatalf("new dimension not appended: %v", ids(all))
	}

	s.Close()
	again, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer again.Close()
	all, _ = again.ListDimensions(ctx, ed.ID, true)
	if !equalIDs(all, a.ID, b.ID, d.ID) {
		t.Fatalf("order lost on restart: %v", ids(all))
	}
}

func TestDisplaySettingsDefaultsAndPersists(t *testing.T) {
	s, path := openTest(t)
	ctx := context.Background()

	settings, err := s.DisplaySettings(ctx)
	if err != nil || settings != (DisplaySettings{}) {
		t.Fatalf("empty table = %+v, %v; want all switches off without error", settings, err)
	}
	var rows int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM display_settings`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("migration seeded display_settings: rows=%d err=%v", rows, err)
	}

	if err := s.UpdateDisplaySettings(ctx, DisplaySettings{ScorePercentageMode: true}); err != nil {
		t.Fatalf("enable percentage: %v", err)
	}
	if settings, err = s.DisplaySettings(ctx); err != nil || !settings.ScorePercentageMode || settings.ScorePercentageMaxMode || settings.MaintenanceMode {
		t.Fatalf("percentage only = %+v, %v", settings, err)
	}
	if err := s.UpdateDisplaySettings(ctx, DisplaySettings{ScorePercentageMode: true, ScorePercentageMaxMode: true}); err != nil {
		t.Fatalf("enable max share: %v", err)
	}
	if settings, err = s.DisplaySettings(ctx); err != nil || !settings.ScorePercentageMode || !settings.ScorePercentageMaxMode || settings.MaintenanceMode {
		t.Fatalf("max share enabled = %+v, %v", settings, err)
	}
	if err := s.UpdateDisplaySettings(ctx, DisplaySettings{MaintenanceMode: true}); err != nil {
		t.Fatalf("enable maintenance: %v", err)
	}
	if settings, err = s.DisplaySettings(ctx); err != nil || settings.ScorePercentageMode || settings.ScorePercentageMaxMode || !settings.MaintenanceMode {
		t.Fatalf("maintenance only = %+v, %v", settings, err)
	}
	if err := s.UpdateDisplaySettings(ctx, DisplaySettings{ScorePercentageMode: true, ScorePercentageMaxMode: true, MaintenanceMode: true}); err != nil {
		t.Fatalf("enable all: %v", err)
	}
	if settings, err = s.DisplaySettings(ctx); err != nil || !settings.ScorePercentageMode || !settings.ScorePercentageMaxMode || !settings.MaintenanceMode {
		t.Fatalf("all enabled = %+v, %v", settings, err)
	}
	if err := s.UpdateDisplaySettings(ctx, DisplaySettings{}); err != nil {
		t.Fatalf("disable: %v", err)
	}
	if settings, err = s.DisplaySettings(ctx); err != nil || settings != (DisplaySettings{}) {
		t.Fatalf("disabled = %+v, %v", settings, err)
	}
	s.Close()

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer reopened.Close()
	if err := reopened.UpdateDisplaySettings(ctx, DisplaySettings{MaintenanceMode: true}); err != nil {
		t.Fatalf("update after reopen: %v", err)
	}
	if settings, err = reopened.DisplaySettings(ctx); err != nil || settings.ScorePercentageMode || !settings.MaintenanceMode {
		t.Fatalf("after reopen = %+v, %v", settings, err)
	}
}

func TestRankingNotesMigrationKeepsLegacySettings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("open legacy: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{
		"001_init.sql", "002_dimension_order.sql", "003_display_settings.sql",
		"004_maintenance_mode.sql", "005_model_visibility_archive.sql", "006_dimension_text_mode.sql",
		"007_model_commentary.sql", "008_score_percentage_max.sql", "009_ranking_notes.sql",
	} {
		body, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(string(body)); err != nil {
			t.Fatalf("legacy migration %s: %v", name, err)
		}
		if _, err := db.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`, name, nowStamp()); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO display_settings (id, score_percentage_mode, score_percentage_max_mode, maintenance_mode, ranking_notes) VALUES (1, 1, 1, 1, '# legacy notes')`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	s, err := Open(path)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer s.Close()
	settings, err := s.DisplaySettings(context.Background())
	if err != nil || !settings.ScorePercentageMode || !settings.ScorePercentageMaxMode || !settings.MaintenanceMode {
		t.Fatalf("legacy settings after migration = %+v, %v", settings, err)
	}
	ed, err := s.EditionBySlug(context.Background(), "v1")
	if err != nil || ed.RankingNotes != "# legacy notes" || !ed.Published || !ed.IsDefault {
		t.Fatalf("migrated edition from notes-only db = %+v, %v", ed, err)
	}
}

func TestReorderDimensionsRejectsMismatch(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")
	if err := s.ReorderDimensions(ctx, ed.ID, nil); err != nil {
		t.Fatalf("empty edition should accept empty order: %v", err)
	}
	a, _ := s.CreateDimension(ctx, ed.ID, "A", "", 10, false, nil, "")
	b, _ := s.CreateDimension(ctx, ed.ID, "B", "", 10, false, nil, "")
	c, _ := s.CreateDimension(ctx, ed.ID, "C", "", 10, false, nil, "")
	before, _ := s.ListDimensions(ctx, ed.ID, true)
	beforeStamps := make([]time.Time, len(before))
	for i, dim := range before {
		beforeStamps[i] = dim.UpdatedAt
	}

	for name, order := range map[string][]int64{
		"empty":      {},
		"short":      {c.ID, a.ID},
		"unknown":    {c.ID, a.ID, b.ID, 999},
		"duplicate":  {c.ID, c.ID, a.ID},
		"zero value": {c.ID, a.ID, 0},
	} {
		if err := s.ReorderDimensions(ctx, ed.ID, order); !errors.Is(err, ErrOrderMismatch) {
			t.Fatalf("%s order error = %v, want ErrOrderMismatch", name, err)
		}
	}

	after, _ := s.ListDimensions(ctx, ed.ID, true)
	if !equalIDs(after, a.ID, b.ID, c.ID) {
		t.Fatalf("failed reorder changed positions: %v", ids(after))
	}
	for i := range after {
		if !after[i].UpdatedAt.Equal(beforeStamps[i]) {
			t.Fatalf("failed reorder changed updated_at at %d", i)
		}
	}

	if err := s.ReorderDimensions(ctx, ed.ID, []int64{c.ID, a.ID, b.ID}); err != nil {
		t.Fatalf("valid reorder: %v", err)
	}
	after, _ = s.ListDimensions(ctx, ed.ID, true)
	if !equalIDs(after, c.ID, a.ID, b.ID) {
		t.Fatalf("valid reorder not applied: %v", ids(after))
	}
}
func TestModelVisibilityAndArchive(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")

	m, err := s.CreateModel(ctx, "m", "Model", "", "", &ed.ID)
	if err != nil {
		t.Fatalf("create model: %v", err)
	}
	if m.ArchivedAt != nil {
		t.Fatalf("new model must default to active: %+v", m)
	}
	if err := s.SyncEditionModels(ctx, ed.ID, nil, nil, map[string]bool{"m": true}); err != nil {
		t.Fatalf("hide in edition: %v", err)
	}
	list, _ := s.ListModelsForEdition(ctx, ed.ID)
	if len(list) != 1 || !list[0].Hidden {
		t.Fatalf("hidden model must stay in edition list: %+v", list)
	}
	counts, _ := s.CountsForEdition(ctx, ed.ID)
	if counts.Models != 0 {
		t.Fatalf("hidden model counted in public stats: %+v", counts)
	}

	archived, err := s.SetModelArchived(ctx, m.ID, true)
	if err != nil || archived.ArchivedAt == nil {
		t.Fatalf("archive: %+v %v", archived, err)
	}
	list, _ = s.ListModelsForEdition(ctx, ed.ID)
	if len(list) != 0 {
		t.Fatalf("archived model leaked into edition list: %+v", list)
	}
	globalList, _ := s.ListGlobalModels(ctx, true)
	if len(globalList) != 1 || globalList[0].ArchivedAt == nil {
		t.Fatalf("includeArchived = %+v", globalList)
	}

	restored, err := s.SetModelArchived(ctx, m.ID, false)
	if err != nil || restored.ArchivedAt != nil {
		t.Fatalf("restore: %+v %v", restored, err)
	}
	if err := s.SyncEditionModels(ctx, ed.ID, nil, nil, map[string]bool{"m": false}); err != nil {
		t.Fatalf("show in edition: %v", err)
	}
	counts, _ = s.CountsForEdition(ctx, ed.ID)
	if counts.Models != 1 {
		t.Fatalf("visible model missing from counts: %+v", counts)
	}
}

func TestTextDimensionStorageAndCascade(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")

	text, err := s.CreateDimension(ctx, ed.ID, "Notes", "", 0, true, nil, "")
	if err != nil || !text.TextMode {
		t.Fatalf("create text dimension: %+v %v", text, err)
	}
	numeric, err := s.CreateDimension(ctx, ed.ID, "Quality", "", 50, false, nil, "")
	if err != nil || numeric.TextMode {
		t.Fatalf("create numeric dimension: %+v %v", numeric, err)
	}
	m, _ := s.CreateModel(ctx, "m", "Model", "", "", &ed.ID)

	if err := s.SetDimensionText(ctx, "m", text.ID, "第一行\nsecond line"); err != nil {
		t.Fatalf("set text: %v", err)
	}
	texts, err := s.TextsForModelInEdition(ctx, m.ID, ed.ID)
	if err != nil || texts[text.ID] != "第一行\nsecond line" {
		t.Fatalf("texts = %+v %v", texts, err)
	}
	all, err := s.TextsForEdition(ctx, ed.ID)
	if err != nil || len(all) != 1 || all[0].ModelID != m.ID {
		t.Fatalf("all texts = %+v %v", all, err)
	}

	if _, err := s.UpsertScore(ctx, "m", text.ID, 8, notePtr("")); !errors.Is(err, ErrTextDimension) {
		t.Fatalf("score on text dimension = %v, want ErrTextDimension", err)
	}
	if err := s.SetDimensionText(ctx, "m", numeric.ID, "wrong"); !errors.Is(err, ErrNumericDimension) {
		t.Fatalf("text on numeric dimension = %v, want ErrNumericDimension", err)
	}
	if err := s.SetDimensionText(ctx, "missing", text.ID, "x"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("text on missing model = %v, want ErrNotFound", err)
	}
	if _, err := s.SetDimensionArchived(ctx, text.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := s.SetDimensionText(ctx, "m", text.ID, "late"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("text on archived dimension = %v, want ErrNotFound", err)
	}
	if _, err := s.SetDimensionArchived(ctx, text.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetModelArchived(ctx, m.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := s.SetDimensionText(ctx, "m", text.ID, "late"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("text on archived model = %v, want ErrNotFound", err)
	}
	if _, err := s.SetModelArchived(ctx, m.ID, false); err != nil {
		t.Fatal(err)
	}

	if err := s.SetDimensionText(ctx, "m", text.ID, ""); err != nil {
		t.Fatalf("clear text: %v", err)
	}
	texts, _ = s.TextsForModelInEdition(ctx, m.ID, ed.ID)
	if len(texts) != 0 {
		t.Fatalf("cleared text still stored: %+v", texts)
	}

	if err := s.SetDimensionText(ctx, "m", text.ID, "cascade"); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteDimension(ctx, text.ID); err != nil {
		t.Fatal(err)
	}
	all, _ = s.TextsForEdition(ctx, ed.ID)
	if len(all) != 0 {
		t.Fatalf("dimension cascade left texts: %+v", all)
	}
}

func TestDimensionGroupNameRoundTrip(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")

	created, err := s.CreateDimension(ctx, ed.ID, "Reasoning", "", 50, false, nil, "通用能力")
	if err != nil || created.GroupName != "通用能力" {
		t.Fatalf("create with group = %+v %v", created, err)
	}
	renamed, err := s.UpdateDimension(ctx, created.ID, "Reasoning", "", 50, false, nil, "工程实践")
	if err != nil || renamed.GroupName != "工程实践" {
		t.Fatalf("rename group = %+v %v", renamed, err)
	}
	cleared, err := s.UpdateDimension(ctx, created.ID, "Reasoning", "", 50, false, nil, "")
	if err != nil || cleared.GroupName != "" {
		t.Fatalf("clear group = %+v %v", cleared, err)
	}
	listed, err := s.ListDimensions(ctx, ed.ID, false)
	if err != nil || len(listed) != 1 || listed[0].GroupName != "" {
		t.Fatalf("list group = %+v %v", listed, err)
	}
}

func TestSkipLifecycleAndCascade(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()
	ed := mustEdition(t, s, "v1")

	d, err := s.CreateDimension(ctx, ed.ID, "Reasoning", "", 50, false, nil, "")
	if err != nil {
		t.Fatalf("dimension: %v", err)
	}
	m, err := s.CreateModel(ctx, "m", "Model", "", "", &ed.ID)
	if err != nil {
		t.Fatalf("model: %v", err)
	}

	for i := 0; i < 2; i++ {
		if err := s.SetSkip(ctx, "m", d.ID); err != nil {
			t.Fatalf("set skip #%d: %v", i+1, err)
		}
	}
	skips, err := s.SkipsForEdition(ctx, ed.ID)
	if err != nil || len(skips) != 1 || skips[0].ModelID != m.ID || skips[0].DimensionID != d.ID {
		t.Fatalf("edition skips = %+v %v", skips, err)
	}
	ids, err := s.SkipsForModelInEdition(ctx, m.ID, ed.ID)
	if err != nil || len(ids) != 1 || ids[0] != d.ID {
		t.Fatalf("model skips = %+v %v", ids, err)
	}
	if err := s.SetSkip(ctx, "missing", d.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown model skip = %v, want ErrNotFound", err)
	}
	if err := s.SetSkip(ctx, "m", 9999); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown dimension skip = %v, want ErrNotFound", err)
	}

	for i := 0; i < 2; i++ {
		if err := s.DeleteSkip(ctx, "m", d.ID); err != nil {
			t.Fatalf("delete skip #%d: %v", i+1, err)
		}
	}
	if err := s.DeleteSkip(ctx, "missing", d.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown model delete = %v, want ErrNotFound", err)
	}

	if err := s.SetSkip(ctx, "m", d.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteModel(ctx, m.ID); err != nil {
		t.Fatalf("delete model: %v", err)
	}
	if all, _ := s.SkipsForEdition(ctx, ed.ID); len(all) != 0 {
		t.Fatalf("model cascade left skips: %+v", all)
	}

	other, _ := s.CreateModel(ctx, "other", "Other", "", "", &ed.ID)
	if err := s.SetSkip(ctx, "other", d.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteDimension(ctx, d.ID); err != nil {
		t.Fatalf("delete dimension: %v", err)
	}
	if all, _ := s.SkipsForEdition(ctx, ed.ID); len(all) != 0 {
		t.Fatalf("dimension cascade left skips: %+v (model %d)", all, other.ID)
	}
}

func TestEditionsMigrationPreservesLegacyAndArchivedModels(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy_full.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("open legacy: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{
		"001_init.sql", "002_dimension_order.sql", "003_display_settings.sql",
		"004_maintenance_mode.sql", "005_model_visibility_archive.sql", "006_dimension_text_mode.sql",
		"007_model_commentary.sql", "008_score_percentage_max.sql", "009_ranking_notes.sql",
		"010_dimension_baseline.sql", "011_dimension_group_name.sql", "012_score_skips.sql",
	} {
		body, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(string(body)); err != nil {
			t.Fatalf("legacy migration %s: %v", name, err)
		}
		if _, err := db.Exec(`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`, name, nowStamp()); err != nil {
			t.Fatal(err)
		}
	}
	now := nowStamp()
	if _, err := db.Exec(`INSERT INTO dimensions (id, name, description, weight, position, text_mode, baseline_max, group_name, created_at, updated_at) VALUES
		(1, 'Reasoning', 'logic', 60, 1, 0, 10.0, 'Core', ?, ?),
		(2, 'Summary', 'text', 0, 2, 1, NULL, NULL, ?, ?)`, now, now, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO models (id, slug, name, vendor, notes, hidden, archived_at, commentary, commentary_public, commentary_at, created_at, updated_at) VALUES
		(1, 'm1', 'M1', 'V1', 'n1', 0, NULL, 'c1', 1, '2026-11-01', ?, ?),
		(2, 'm2', 'M2', 'V2', '', 1, NULL, '', 0, '', ?, ?),
		(3, 'm3', 'M3', 'V3', '', 0, ?, '', 0, '', ?, ?)`, now, now, now, now, now, now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO scores (model_id, dimension_id, value, note, updated_at) VALUES (1, 1, 9.2, 'great', ?)`, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO score_skips (model_id, dimension_id, created_at) VALUES (2, 1, ?)`, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO dimension_texts (model_id, dimension_id, content, updated_at) VALUES (1, 2, 'brief', ?)`, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO display_settings (id, score_percentage_mode, score_percentage_max_mode, maintenance_mode, ranking_notes) VALUES (1, 1, 0, 0, 'legacy board notes')`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	s, err := Open(path)
	if err != nil {
		t.Fatalf("migrate legacy db: %v", err)
	}
	defer s.Close()
	ctx := context.Background()
	ed, err := s.EditionBySlug(ctx, "v1")
	if err != nil || !ed.Published || !ed.IsDefault || ed.RankingNotes != "legacy board notes" {
		t.Fatalf("migrated v1 = %+v, err=%v", ed, err)
	}
	if ed.SkipPolicy != "median_pct" || ed.SkipPercent != 60 || ed.UnratedPolicy != "exclude" || ed.UnratedPercent != 0 {
		t.Fatalf("migrated v1 imputation = %+v", ed)
	}
	links, err := s.EditionModelLinks(ctx, ed.ID)
	if err != nil || len(links) != 3 {
		t.Fatalf("expected all 3 models (incl archived) migrated into edition_models, got %+v err=%v", links, err)
	}
	entries, err := s.ListEditionModels(ctx, ed.ID)
	if err != nil || len(entries) != 2 {
		t.Fatalf("expected 2 unarchived edition entries, got %+v err=%v", entries, err)
	}
	for _, entry := range entries {
		if entry.ModelSlug == "m2" && !entry.Hidden {
			t.Fatalf("hidden flag not migrated for m2: %+v", entry)
		}
	}
	if _, err := s.SetModelArchived(ctx, 3, false); err != nil {
		t.Fatalf("restore archived model: %v", err)
	}
	edList, _, err := s.ListEditionsForModel(ctx, 3, true, true)
	if err != nil || len(edList) != 1 || edList[0].Slug != "v1" {
		t.Fatalf("restored archived model lost edition link: %+v err=%v", edList, err)
	}
	scores, _ := s.ScoresForEdition(ctx, ed.ID)
	skips, _ := s.SkipsForEdition(ctx, ed.ID)
	texts, _ := s.TextsForEdition(ctx, ed.ID)
	if len(scores) != 1 || len(skips) != 1 || len(texts) != 1 {
		t.Fatalf("migrated data mismatch: scores=%d skips=%d texts=%d", len(scores), len(skips), len(texts))
	}
}

func TestEditionCRUDCopyOrderSyncAndResolve(t *testing.T) {
	s, _ := openTest(t)
	ctx := context.Background()

	if ed, err := s.ResolveEdition(ctx, "", false); err != nil || ed != nil {
		t.Fatalf("empty resolve anon = %+v %v", ed, err)
	}
	e1, err := s.CreateEdition(ctx, "v1", "Issue 1", "note 1", EditionImputation{
		SkipPolicy:     "mean_pct",
		SkipPercent:    75,
		UnratedPolicy:  "median_pct",
		UnratedPercent: 50,
	})
	if err != nil || e1.Published || e1.IsDefault || e1.Position != 1 {
		t.Fatalf("create e1 = %+v %v", e1, err)
	}
	if ed, err := s.ResolveEdition(ctx, "", false); err != nil || ed != nil {
		t.Fatalf("draft only anon resolve = %+v %v", ed, err)
	}
	if ed, err := s.ResolveEdition(ctx, "", true); err != nil || ed == nil || ed.Slug != "v1" {
		t.Fatalf("draft only admin resolve = %+v %v", ed, err)
	}
	if _, err := s.UpdateEdition(ctx, e1.ID, e1.Name, e1.RankingNotes, false, true, DefaultEditionImputation()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("draft default error = %v, want ErrInvalid", err)
	}
	e1, err = s.UpdateEdition(ctx, e1.ID, e1.Name, e1.RankingNotes, true, true, EditionImputation{
		SkipPolicy:     e1.SkipPolicy,
		SkipPercent:    e1.SkipPercent,
		UnratedPolicy:  e1.UnratedPolicy,
		UnratedPercent: e1.UnratedPercent,
	})
	if err != nil || !e1.Published || !e1.IsDefault {
		t.Fatalf("publish+default e1 = %+v %v", e1, err)
	}

	dim1, _ := s.CreateDimension(ctx, e1.ID, "Coding", "", 100, false, nil, "")
	txt1, _ := s.CreateDimension(ctx, e1.ID, "Notes", "", 0, true, nil, "")
	m1, _ := s.CreateModel(ctx, "m1", "Model 1", "V1", "", &e1.ID)
	m2, _ := s.CreateModel(ctx, "m2", "Model 2", "V2", "", &e1.ID)
	mOutside, _ := s.CreateModel(ctx, "m3", "Model 3", "V3", "", nil)

	if _, err := s.UpsertScore(ctx, mOutside.Slug, dim1.ID, 8.0, notePtr("")); !errors.Is(err, ErrNotInEdition) {
		t.Fatalf("score on unjoined model = %v, want ErrNotInEdition", err)
	}
	if err := s.SetDimensionText(ctx, mOutside.Slug, txt1.ID, "hi"); !errors.Is(err, ErrNotInEdition) {
		t.Fatalf("text on unjoined model = %v, want ErrNotInEdition", err)
	}

	if _, err := s.UpsertScore(ctx, m1.Slug, dim1.ID, 9.0, notePtr("keep")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertScore(ctx, m2.Slug, dim1.ID, 7.0, notePtr("removed")); err != nil {
		t.Fatal(err)
	}
	if err := s.SetSkip(ctx, m2.Slug, dim1.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.SetDimensionText(ctx, m2.Slug, txt1.ID, "retained text"); err != nil {
		t.Fatal(err)
	}

	// Remove m2 from e1 (scores/skips/texts retained) and hide m1.
	if err := s.SyncEditionModels(ctx, e1.ID, nil, []string{m2.Slug}, map[string]bool{m1.Slug: true, m2.Slug: true}); err != nil {
		t.Fatalf("sync remove/hide: %v", err)
	}
	if _, err := s.UpsertScore(ctx, m2.Slug, dim1.ID, 5.0, notePtr("")); !errors.Is(err, ErrNotInEdition) {
		t.Fatalf("removed model must reject score with ErrNotInEdition, got %v", err)
	}
	// Retained score stays visible in ListEditionModels even while m2 is unjoined.
	entries, err := s.ListEditionModels(ctx, e1.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.ModelSlug == m2.Slug && (entry.Joined || entry.ScoreCount != 1) {
			t.Fatalf("expected unjoined m2 with 1 retained score, got %+v", entry)
		}
	}

	// CopyEdition with CopyScores must NOT leak retained scores of removed m2.
	if _, err := s.CopyEdition(ctx, e1.ID, EditionCopyOptions{Name: "bad", Slug: "bad", CopyScores: true}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("copy scores without deps = %v, want ErrInvalid", err)
	}
	e2, err := s.CopyEdition(ctx, e1.ID, EditionCopyOptions{
		Name: "Issue 2", Slug: "v2", CopyDimensions: true, CopyModels: true, CopyScores: true, CopyNotes: true,
	})
	if err != nil || e2.Published || e2.IsDefault || e2.Position != 1 || e2.RankingNotes != "note 1" {
		t.Fatalf("copy e2 = %+v %v", e2, err)
	}
	if e2.SkipPolicy != "mean_pct" || e2.SkipPercent != 75 || e2.UnratedPolicy != "median_pct" || e2.UnratedPercent != 50 {
		t.Fatalf("copied e2 did not inherit imputation policy: %+v", e2)
	}
	e2Scores, _ := s.ScoresForEdition(ctx, e2.ID)
	e2Skips, _ := s.SkipsForEdition(ctx, e2.ID)
	e2Texts, _ := s.TextsForEdition(ctx, e2.ID)
	if len(e2Scores) != 1 || e2Scores[0].ModelID != m1.ID || len(e2Skips) != 0 || len(e2Texts) != 0 {
		t.Fatalf("copied edition leaked removed model data: scores=%+v skips=%+v texts=%+v", e2Scores, e2Skips, e2Texts)
	}

	// Re-add m2 to e1: scores, skips, and texts recover intact!
	if err := s.SyncEditionModels(ctx, e1.ID, []string{m2.Slug}, nil, map[string]bool{m1.Slug: false}); err != nil {
		t.Fatalf("re-add m2: %v", err)
	}
	m2Scores, _ := s.ScoresForModelInEdition(ctx, m2.ID, e1.ID)
	m2Skips, _ := s.SkipsForModelInEdition(ctx, m2.ID, e1.ID)
	m2Texts, _ := s.TextsForModelInEdition(ctx, m2.ID, e1.ID)
	if len(m2Scores) != 1 || len(m2Skips) != 1 || m2Texts[txt1.ID] != "retained text" {
		t.Fatalf("re-added m2 did not recover data: scores=%+v skips=%+v texts=%+v", m2Scores, m2Skips, m2Texts)
	}

	// Publish e2 with an updated policy (must not mutate e1) and delete e1; default falls back to e2.
	if _, err := s.UpdateEdition(ctx, e2.ID, e2.Name, e2.RankingNotes, true, false, EditionImputation{
		SkipPolicy:     "exclude",
		SkipPercent:    0,
		UnratedPolicy:  "mean_pct",
		UnratedPercent: 40,
	}); err != nil {
		t.Fatal(err)
	}
	e1Reloaded, err := s.EditionByID(ctx, e1.ID)
	if err != nil || e1Reloaded.SkipPolicy != "mean_pct" || e1Reloaded.SkipPercent != 75 {
		t.Fatalf("updating e2 mutated source e1 policy: %+v err=%v", e1Reloaded, err)
	}
	if err := s.ReorderEditions(ctx, []int64{e1.ID, e2.ID}); err != nil {
		t.Fatalf("reorder editions: %v", err)
	}
	if err := s.DeleteEdition(ctx, e1.ID); err != nil {
		t.Fatalf("delete e1: %v", err)
	}
	resolved, err := s.ResolveEdition(ctx, "", false)
	if err != nil || resolved == nil || resolved.Slug != "v2" {
		t.Fatalf("fallback resolve after deleting e1 = %+v %v", resolved, err)
	}
	if globals, err := s.ListGlobalModels(ctx, false); err != nil || len(globals) != 3 {
		t.Fatalf("deleting edition must preserve global models, got %d err=%v", len(globals), err)
	}
}

func TestCopyEditionBulkConsistency(t *testing.T) {
	ctx := context.Background()
	s, _ := openTest(t)

	src, err := s.CreateEdition(ctx, "src", "Source", "notes", EditionImputation{
		SkipPolicy: "median_pct", SkipPercent: 60, UnratedPolicy: "exclude", UnratedPercent: 0,
	})
	if err != nil {
		t.Fatal(err)
	}
	dNum1, err := s.CreateDimension(ctx, src.ID, "Alpha", "", 40, false, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	dNum2, err := s.CreateDimension(ctx, src.ID, "Beta", "", 60, false, ptrFloat(100), "")
	if err != nil {
		t.Fatal(err)
	}
	dArch, err := s.CreateDimension(ctx, src.ID, "Retired", "", 20, false, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetDimensionArchived(ctx, dArch.ID, true); err != nil {
		t.Fatal(err)
	}
	dText, err := s.CreateDimension(ctx, src.ID, "Notes", "", 0, true, nil, "")
	if err != nil {
		t.Fatal(err)
	}

	m1, err := s.CreateModel(ctx, "m1", "Model 1", "V", "", &src.ID)
	if err != nil {
		t.Fatal(err)
	}
	m2, err := s.CreateModel(ctx, "m2", "Model 2", "V", "", &src.ID)
	if err != nil {
		t.Fatal(err)
	}
	mArch, err := s.CreateModel(ctx, "m-arch", "Archived", "V", "", &src.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SyncEditionModels(ctx, src.ID, nil, nil, map[string]bool{"m2": true}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertScore(ctx, m1.Slug, dNum1.ID, 80, notePtr("n1")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertScore(ctx, m2.Slug, dNum1.ID, 90, notePtr("n2")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpsertScore(ctx, mArch.Slug, dNum1.ID, 99, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.SetSkip(ctx, m1.Slug, dNum2.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.SetDimensionText(ctx, m1.Slug, dText.ID, "hello"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetModelArchived(ctx, mArch.ID, true); err != nil {
		t.Fatal(err)
	}

	dst, err := s.CopyEdition(ctx, src.ID, EditionCopyOptions{
		Name: "Dest", Slug: "dst",
		CopyDimensions: true, CopyModels: true, CopyScores: true, CopyNotes: true,
	})
	if err != nil {
		t.Fatalf("CopyEdition: %v", err)
	}
	dstDims, err := s.ListDimensions(ctx, dst.ID, true)
	if err != nil || len(dstDims) != 3 {
		t.Fatalf("dst dims = %d (want 3, excluding archived), err=%v", len(dstDims), err)
	}
	dstLinks, err := s.EditionModelLinks(ctx, dst.ID)
	if err != nil || len(dstLinks) != 2 {
		t.Fatalf("dst links = %d (want 2, excluding archived model), err=%v", len(dstLinks), err)
	}
	dstHidden := map[string]bool{}
	for _, l := range dstLinks {
		dstHidden[l.ModelSlug] = l.Hidden
	}
	if !dstHidden["m2"] || dstHidden["m1"] {
		t.Fatalf("hidden flags mismatch: %+v", dstHidden)
	}
	dstScores, err := s.ScoresForEdition(ctx, dst.ID)
	if err != nil || len(dstScores) != 2 {
		t.Fatalf("dst scores = %d (want 2), err=%v", len(dstScores), err)
	}
	dstSkips, err := s.SkipsForEdition(ctx, dst.ID)
	if err != nil || len(dstSkips) != 1 || dstSkips[0].ModelID != m1.ID {
		t.Fatalf("dst skips = %+v err=%v", dstSkips, err)
	}
	dstTexts, err := s.TextsForEdition(ctx, dst.ID)
	if err != nil || len(dstTexts) != 1 || dstTexts[0].Content != "hello" {
		t.Fatalf("dst texts = %+v err=%v", dstTexts, err)
	}
}
