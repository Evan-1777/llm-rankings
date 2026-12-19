package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// EditionImputation configures per-edition imputation for skipped and unrated dimensions.
type EditionImputation struct {
	SkipPolicy     string
	SkipPercent    float64
	UnratedPolicy  string
	UnratedPercent float64
}

// DefaultEditionImputation returns the backward-compatible imputation defaults.
func DefaultEditionImputation() EditionImputation {
	return EditionImputation{
		SkipPolicy:     "median_pct",
		SkipPercent:    60,
		UnratedPolicy:  "exclude",
		UnratedPercent: 0,
	}
}

func normalizeImputation(imp EditionImputation) EditionImputation {
	def := DefaultEditionImputation()
	if imp.SkipPolicy == "" {
		imp.SkipPolicy = def.SkipPolicy
		imp.SkipPercent = def.SkipPercent
	} else if imp.SkipPolicy == "exclude" {
		imp.SkipPercent = 0
	}
	if imp.UnratedPolicy == "" {
		imp.UnratedPolicy = def.UnratedPolicy
		imp.UnratedPercent = def.UnratedPercent
	} else if imp.UnratedPolicy == "exclude" {
		imp.UnratedPercent = 0
	}
	return imp
}

// Edition is one isolated ranking issue with its own dimensions, participants and notes.
type Edition struct {
	ID             int64
	Slug           string
	Name           string
	Published      bool
	IsDefault      bool
	Position       int
	RankingNotes   string
	SkipPolicy     string
	SkipPercent    float64
	UnratedPolicy  string
	UnratedPercent float64
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// EditionSummary pairs an edition with its active dimension and model counts.
type EditionSummary struct {
	Edition
	DimensionCount int
	ModelCount     int
}

// EditionCopyOptions controls what CopyEdition carries over into the new draft.
type EditionCopyOptions struct {
	Name           string
	Slug           string
	CopyDimensions bool
	CopyModels     bool
	CopyScores     bool
	CopyNotes      bool
}

// EditionModelEntry describes one unarchived global model's status within an edition.
type EditionModelEntry struct {
	ModelID          int64
	ModelSlug        string
	Name             string
	Vendor           string
	Joined           bool
	Hidden           bool
	ScoreCount       int
	ScoredDimensions int
}

// EditionModelLink records one joined model slug and its per-edition hidden flag.
type EditionModelLink struct {
	ModelID   int64
	ModelSlug string
	Hidden    bool
}

const editionColumns = "id, slug, name, published, is_default, position, ranking_notes, skip_policy, skip_percent, unrated_policy, unrated_percent, created_at, updated_at"

func applyEditionTimestamps(e *Edition, created, updated string) error {
	var err error
	if e.CreatedAt, err = parseStamp(created); err != nil {
		return err
	}
	if e.UpdatedAt, err = parseStamp(updated); err != nil {
		return err
	}
	return nil
}

func scanEdition(row rowScanner) (Edition, error) {
	var e Edition
	var created, updated string
	if err := row.Scan(
		&e.ID, &e.Slug, &e.Name, &e.Published, &e.IsDefault, &e.Position, &e.RankingNotes,
		&e.SkipPolicy, &e.SkipPercent, &e.UnratedPolicy, &e.UnratedPercent,
		&created, &updated,
	); err != nil {
		return e, err
	}
	if err := applyEditionTimestamps(&e, created, updated); err != nil {
		return e, err
	}
	return e, nil
}

// ListEditions returns editions in display order, optionally including drafts.
func (s *Store) ListEditions(ctx context.Context, includeDrafts bool) ([]EditionSummary, error) {
	query := `SELECT e.id, e.slug, e.name, e.published, e.is_default, e.position, e.ranking_notes,
		e.skip_policy, e.skip_percent, e.unrated_policy, e.unrated_percent, e.created_at, e.updated_at,
		(SELECT COUNT(*) FROM dimensions d WHERE d.edition_id = e.id AND d.archived_at IS NULL),
		(SELECT COUNT(*) FROM edition_models em JOIN models m ON m.id = em.model_id WHERE em.edition_id = e.id AND m.archived_at IS NULL)
		FROM editions e`
	if !includeDrafts {
		query += ` WHERE e.published = 1`
	}
	query += ` ORDER BY e.position ASC, e.id DESC`

	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []EditionSummary
	for rows.Next() {
		var es EditionSummary
		var created, updated string
		if err := rows.Scan(
			&es.ID, &es.Slug, &es.Name, &es.Published, &es.IsDefault, &es.Position, &es.RankingNotes,
			&es.SkipPolicy, &es.SkipPercent, &es.UnratedPolicy, &es.UnratedPercent, &created, &updated,
			&es.DimensionCount, &es.ModelCount,
		); err != nil {
			return nil, err
		}
		if err := applyEditionTimestamps(&es.Edition, created, updated); err != nil {
			return nil, err
		}
		out = append(out, es)
	}
	return out, rows.Err()
}

// EditionBySlug looks up an edition case-insensitively.
func (s *Store) EditionBySlug(ctx context.Context, slug string) (Edition, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+editionColumns+` FROM editions WHERE slug = ? COLLATE NOCASE`, slug)
	e, err := scanEdition(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Edition{}, ErrNotFound
	}
	return e, err
}

// EditionByID looks up an edition by ID.
func (s *Store) EditionByID(ctx context.Context, id int64) (Edition, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+editionColumns+` FROM editions WHERE id = ?`, id)
	e, err := scanEdition(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Edition{}, ErrNotFound
	}
	return e, err
}

// EditionByDimensionID returns the edition that owns a dimension.
func (s *Store) EditionByDimensionID(ctx context.Context, dimensionID int64) (Edition, error) {
	row := s.db.QueryRowContext(ctx, `SELECT e.id, e.slug, e.name, e.published, e.is_default, e.position, e.ranking_notes,
		e.skip_policy, e.skip_percent, e.unrated_policy, e.unrated_percent, e.created_at, e.updated_at
		FROM editions e
		JOIN dimensions d ON d.edition_id = e.id
		WHERE d.id = ?`, dimensionID)
	e, err := scanEdition(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Edition{}, ErrNotFound
	}
	return e, err
}

// ResolveEdition selects the active edition according to visibility rules:
// explicit slugs require visibility (published or isAdmin); omitted slugs prefer
// published default, then newest published, and finally newest draft for admins.
func (s *Store) ResolveEdition(ctx context.Context, requestedSlug string, isAdmin bool) (*Edition, error) {
	if requestedSlug != "" {
		e, err := s.EditionBySlug(ctx, requestedSlug)
		if err != nil {
			return nil, err
		}
		if !e.Published && !isAdmin {
			return nil, ErrNotFound
		}
		return &e, nil
	}

	row := s.db.QueryRowContext(ctx, `SELECT `+editionColumns+` FROM editions WHERE published = 1 ORDER BY is_default DESC, position ASC, id DESC LIMIT 1`)
	e, err := scanEdition(row)
	if err == nil {
		return &e, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if !isAdmin {
		return nil, nil
	}

	row = s.db.QueryRowContext(ctx, `SELECT `+editionColumns+` FROM editions ORDER BY position ASC, id DESC LIMIT 1`)
	e, err = scanEdition(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &e, nil
}

// CreateEdition inserts a new unpublished draft edition at position 1.
func (s *Store) CreateEdition(ctx context.Context, slug, name, rankingNotes string, imputation EditionImputation) (Edition, error) {
	imp := normalizeImputation(imputation)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Edition{}, err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `UPDATE editions SET position = position + 1`); err != nil {
		return Edition{}, err
	}
	now := nowStamp()
	res, err := tx.ExecContext(ctx, `INSERT INTO editions (slug, name, published, is_default, position, ranking_notes, skip_policy, skip_percent, unrated_policy, unrated_percent, created_at, updated_at)
		VALUES (?, ?, 0, 0, 1, ?, ?, ?, ?, ?, ?, ?)`,
		slug, name, rankingNotes, imp.SkipPolicy, imp.SkipPercent, imp.UnratedPolicy, imp.UnratedPercent, now, now)
	if err != nil {
		if isUnique(err) {
			return Edition{}, ErrConflict
		}
		return Edition{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return Edition{}, err
	}
	if err := tx.Commit(); err != nil {
		return Edition{}, err
	}
	return s.EditionByID(ctx, id)
}

// UpdateEdition updates editable metadata, publication/default flags and imputation policy.
func (s *Store) UpdateEdition(ctx context.Context, id int64, name, rankingNotes string, published, isDefault bool, imputation EditionImputation) (Edition, error) {
	if !published && isDefault {
		return Edition{}, fmt.Errorf("%w: draft edition cannot be default", ErrInvalid)
	}
	imp := normalizeImputation(imputation)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Edition{}, err
	}
	defer tx.Rollback()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM editions WHERE id = ?`, id).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return Edition{}, ErrNotFound
	} else if err != nil {
		return Edition{}, err
	}

	if isDefault {
		if _, err := tx.ExecContext(ctx, `UPDATE editions SET is_default = 0 WHERE id != ? AND is_default = 1`, id); err != nil {
			return Edition{}, err
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE editions SET name = ?, ranking_notes = ?, published = ?, is_default = ?, skip_policy = ?, skip_percent = ?, unrated_policy = ?, unrated_percent = ?, updated_at = ? WHERE id = ?`,
		name, rankingNotes, published, isDefault, imp.SkipPolicy, imp.SkipPercent, imp.UnratedPolicy, imp.UnratedPercent, nowStamp(), id); err != nil {
		return Edition{}, err
	}
	if err := tx.Commit(); err != nil {
		return Edition{}, err
	}
	return s.EditionByID(ctx, id)
}

// ReorderEditions replaces edition display order with a complete permutation of ids.
func (s *Store) ReorderEditions(ctx context.Context, ids []int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, `SELECT id FROM editions`)
	if err != nil {
		return err
	}
	current := make(map[int64]bool)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		current[id] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	if len(ids) != len(current) {
		return ErrOrderMismatch
	}
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		if !current[id] || seen[id] {
			return ErrOrderMismatch
		}
		seen[id] = true
	}

	now := nowStamp()
	for index, id := range ids {
		if _, err := tx.ExecContext(ctx, `UPDATE editions SET position = ?, updated_at = ? WHERE id = ?`, index+1, now, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// CopyEdition duplicates selected components of an edition into a new top draft.
func (s *Store) CopyEdition(ctx context.Context, sourceID int64, opts EditionCopyOptions) (Edition, error) {
	if opts.CopyScores && (!opts.CopyDimensions || !opts.CopyModels) {
		return Edition{}, fmt.Errorf("%w: copying scores requires both dimensions and models", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Edition{}, err
	}
	defer tx.Rollback()

	src, err := scanEdition(tx.QueryRowContext(ctx, `SELECT `+editionColumns+` FROM editions WHERE id = ?`, sourceID))
	if errors.Is(err, sql.ErrNoRows) {
		return Edition{}, ErrNotFound
	}
	if err != nil {
		return Edition{}, err
	}

	notes := ""
	if opts.CopyNotes {
		notes = src.RankingNotes
	}
	if _, err := tx.ExecContext(ctx, `UPDATE editions SET position = position + 1`); err != nil {
		return Edition{}, err
	}
	now := nowStamp()
	res, err := tx.ExecContext(ctx, `INSERT INTO editions (slug, name, published, is_default, position, ranking_notes, skip_policy, skip_percent, unrated_policy, unrated_percent, created_at, updated_at)
		VALUES (?, ?, 0, 0, 1, ?, ?, ?, ?, ?, ?, ?)`,
		opts.Slug, opts.Name, notes, src.SkipPolicy, src.SkipPercent, src.UnratedPolicy, src.UnratedPercent, now, now)
	if err != nil {
		if isUnique(err) {
			return Edition{}, ErrConflict
		}
		return Edition{}, err
	}
	newID, err := res.LastInsertId()
	if err != nil {
		return Edition{}, err
	}

	if opts.CopyDimensions {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dimensions (edition_id, name, description, weight, text_mode, baseline_max, group_name, position, created_at, updated_at)
			SELECT ?, name, description, weight, text_mode, baseline_max, group_name,
				ROW_NUMBER() OVER (ORDER BY position, id), ?, ?
			FROM dimensions
			WHERE edition_id = ? AND archived_at IS NULL`, newID, now, now, sourceID); err != nil {
			return Edition{}, err
		}
	}

	if opts.CopyModels {
		if _, err := tx.ExecContext(ctx, `INSERT INTO edition_models (edition_id, model_id, hidden, created_at, updated_at)
			SELECT ?, em.model_id, em.hidden, ?, ?
			FROM edition_models em
			JOIN models m ON m.id = em.model_id
			WHERE em.edition_id = ? AND m.archived_at IS NULL`, newID, now, now, sourceID); err != nil {
			return Edition{}, err
		}
	}

	if opts.CopyScores && opts.CopyDimensions && opts.CopyModels {
		// dimensions has UNIQUE(edition_id, name COLLATE NOCASE), and only unarchived
		// source dimensions are copied above, so joining by name maps 1:1.
		if _, err := tx.ExecContext(ctx, `INSERT INTO scores (model_id, dimension_id, value, note, updated_at)
			SELECT sc.model_id, dst_d.id, sc.value, sc.note, sc.updated_at
			FROM scores sc
			JOIN dimensions src_d ON src_d.id = sc.dimension_id
			JOIN dimensions dst_d ON dst_d.edition_id = ? AND dst_d.name = src_d.name COLLATE NOCASE
			JOIN edition_models em ON em.edition_id = ? AND em.model_id = sc.model_id
			JOIN models m ON m.id = sc.model_id
			WHERE src_d.edition_id = ? AND src_d.archived_at IS NULL AND m.archived_at IS NULL`,
			newID, sourceID, sourceID); err != nil {
			return Edition{}, err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO score_skips (model_id, dimension_id, created_at)
			SELECT sk.model_id, dst_d.id, sk.created_at
			FROM score_skips sk
			JOIN dimensions src_d ON src_d.id = sk.dimension_id
			JOIN dimensions dst_d ON dst_d.edition_id = ? AND dst_d.name = src_d.name COLLATE NOCASE
			JOIN edition_models em ON em.edition_id = ? AND em.model_id = sk.model_id
			JOIN models m ON m.id = sk.model_id
			WHERE src_d.edition_id = ? AND src_d.archived_at IS NULL AND m.archived_at IS NULL`,
			newID, sourceID, sourceID); err != nil {
			return Edition{}, err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO dimension_texts (model_id, dimension_id, content, updated_at)
			SELECT dt.model_id, dst_d.id, dt.content, dt.updated_at
			FROM dimension_texts dt
			JOIN dimensions src_d ON src_d.id = dt.dimension_id
			JOIN dimensions dst_d ON dst_d.edition_id = ? AND dst_d.name = src_d.name COLLATE NOCASE
			JOIN edition_models em ON em.edition_id = ? AND em.model_id = dt.model_id
			JOIN models m ON m.id = dt.model_id
			WHERE src_d.edition_id = ? AND src_d.archived_at IS NULL AND m.archived_at IS NULL`,
			newID, sourceID, sourceID); err != nil {
			return Edition{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return Edition{}, err
	}
	return s.EditionByID(ctx, newID)
}

// DeleteEdition removes an edition and cascades its dimensions, scores and participations.
func (s *Store) DeleteEdition(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM editions WHERE id = ?`, id)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// ListEditionModels lists every unarchived global model along with its participation,
// per-edition hidden state and stored score counts on this edition's dimensions.
func (s *Store) ListEditionModels(ctx context.Context, editionID int64) ([]EditionModelEntry, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT m.id, m.slug, m.name, m.vendor,
		CASE WHEN em.model_id IS NOT NULL THEN 1 ELSE 0 END AS joined,
		COALESCE(em.hidden, 0) AS hidden,
		COUNT(sc.model_id) AS score_count,
		COUNT(CASE WHEN sc.archived_at IS NULL AND sc.weight > 0
			AND NOT EXISTS (SELECT 1 FROM score_skips sk WHERE sk.model_id = m.id AND sk.dimension_id = sc.dimension_id)
			THEN 1 END) AS scored_dimensions
		FROM models m
		LEFT JOIN edition_models em ON em.model_id = m.id AND em.edition_id = ?
		LEFT JOIN (
			SELECT s.model_id, s.dimension_id, d.archived_at, d.weight
			FROM scores s
			JOIN dimensions d ON d.id = s.dimension_id
			WHERE d.edition_id = ?
		) sc ON sc.model_id = m.id
		WHERE m.archived_at IS NULL
		GROUP BY m.id
		ORDER BY joined DESC, m.name COLLATE NOCASE, m.slug`, editionID, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []EditionModelEntry
	for rows.Next() {
		var item EditionModelEntry
		if err := rows.Scan(&item.ModelID, &item.ModelSlug, &item.Name, &item.Vendor, &item.Joined, &item.Hidden, &item.ScoreCount, &item.ScoredDimensions); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// EditionModelLinks returns all joined model links (including archived models) for export.
func (s *Store) EditionModelLinks(ctx context.Context, editionID int64) ([]EditionModelLink, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT em.model_id, m.slug, em.hidden
		FROM edition_models em
		JOIN models m ON m.id = em.model_id
		WHERE em.edition_id = ?
		ORDER BY m.name COLLATE NOCASE, m.slug`, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []EditionModelLink
	for rows.Next() {
		var item EditionModelLink
		if err := rows.Scan(&item.ModelID, &item.ModelSlug, &item.Hidden); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// AllEditionModelLinks returns every joined model link grouped by edition ID, for bulk export.
func (s *Store) AllEditionModelLinks(ctx context.Context) (map[int64][]EditionModelLink, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT em.edition_id, em.model_id, m.slug, em.hidden
		FROM edition_models em
		JOIN models m ON m.id = em.model_id
		ORDER BY em.edition_id, m.name COLLATE NOCASE, m.slug`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[int64][]EditionModelLink{}
	for rows.Next() {
		var editionID int64
		var item EditionModelLink
		if err := rows.Scan(&editionID, &item.ModelID, &item.ModelSlug, &item.Hidden); err != nil {
			return nil, err
		}
		out[editionID] = append(out[editionID], item)
	}
	return out, rows.Err()
}

// SyncEditionModels atomically applies participation additions/removals and per-edition
// hidden toggles without touching persistent scores, skips or dimension texts.
func (s *Store) SyncEditionModels(ctx context.Context, editionID int64, addSlugs, removeSlugs []string, hidden map[string]bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM editions WHERE id = ?`, editionID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}

	now := nowStamp()
	for _, slug := range addSlugs {
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO edition_models (edition_id, model_id, hidden, created_at, updated_at)
			SELECT ?, id, 0, ?, ? FROM models WHERE slug = ? COLLATE NOCASE AND archived_at IS NULL`,
			editionID, now, now, slug); err != nil {
			return err
		}
	}
	for _, slug := range removeSlugs {
		if _, err := tx.ExecContext(ctx, `DELETE FROM edition_models
			WHERE edition_id = ? AND model_id IN (SELECT id FROM models WHERE slug = ? COLLATE NOCASE)`,
			editionID, slug); err != nil {
			return err
		}
	}
	for slug, isHidden := range hidden {
		if _, err := tx.ExecContext(ctx, `UPDATE edition_models SET hidden = ?, updated_at = ?
			WHERE edition_id = ? AND model_id IN (SELECT id FROM models WHERE slug = ? COLLATE NOCASE)`,
			isHidden, now, editionID, slug); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ListEditionsForModel returns the editions in which modelID participates, filtered
// by visibility, along with a map of editionID -> per-edition hidden state.
func (s *Store) ListEditionsForModel(ctx context.Context, modelID int64, includeDrafts, includeHidden bool) ([]Edition, map[int64]bool, error) {
	query := `SELECT e.id, e.slug, e.name, e.published, e.is_default, e.position, e.ranking_notes,
		e.skip_policy, e.skip_percent, e.unrated_policy, e.unrated_percent, e.created_at, e.updated_at, em.hidden
		FROM edition_models em
		JOIN editions e ON e.id = em.edition_id
		WHERE em.model_id = ?`
	if !includeDrafts {
		query += ` AND e.published = 1`
	}
	if !includeHidden {
		query += ` AND em.hidden = 0`
	}
	query += ` ORDER BY e.position ASC, e.id DESC`

	rows, err := s.db.QueryContext(ctx, query, modelID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	var editions []Edition
	hiddenMap := make(map[int64]bool)
	for rows.Next() {
		var e Edition
		var hidden bool
		var created, updated string
		if err := rows.Scan(
			&e.ID, &e.Slug, &e.Name, &e.Published, &e.IsDefault, &e.Position, &e.RankingNotes,
			&e.SkipPolicy, &e.SkipPercent, &e.UnratedPolicy, &e.UnratedPercent, &created, &updated, &hidden,
		); err != nil {
			return nil, nil, err
		}
		if err := applyEditionTimestamps(&e, created, updated); err != nil {
			return nil, nil, err
		}
		editions = append(editions, e)
		hiddenMap[e.ID] = hidden
	}
	return editions, hiddenMap, rows.Err()
}
