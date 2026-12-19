package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"time"
)

// Score is one model × dimension rating.
type Score struct {
	ModelID     int64
	DimensionID int64
	Value       float64
	Note        string
	UpdatedAt   time.Time
}

// ScoresForModelInEdition returns every stored score for a model on dimensions
// belonging to editionID.
func (s *Store) ScoresForModelInEdition(ctx context.Context, modelID, editionID int64) ([]Score, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT sc.model_id, sc.dimension_id, sc.value, sc.note, sc.updated_at
		FROM scores sc
		JOIN dimensions d ON d.id = sc.dimension_id
		WHERE sc.model_id = ? AND d.edition_id = ?
		ORDER BY sc.dimension_id`, modelID, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanScores(rows)
}

// ScoresForEdition returns every score recorded on dimensions belonging to editionID,
// used by rankings and full export.
func (s *Store) ScoresForEdition(ctx context.Context, editionID int64) ([]Score, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT sc.model_id, sc.dimension_id, sc.value, sc.note, sc.updated_at
		FROM scores sc
		JOIN dimensions d ON d.id = sc.dimension_id
		WHERE d.edition_id = ?
		ORDER BY sc.model_id, sc.dimension_id`, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanScores(rows)
}

func scanScores(rows *sql.Rows) ([]Score, error) {
	var out []Score
	for rows.Next() {
		var sc Score
		var updated string
		if err := rows.Scan(&sc.ModelID, &sc.DimensionID, &sc.Value, &sc.Note, &updated); err != nil {
			return nil, err
		}
		var err error
		if sc.UpdatedAt, err = parseStamp(updated); err != nil {
			return nil, err
		}
		out = append(out, sc)
	}
	return out, rows.Err()
}

func (s *Store) activeModelID(ctx context.Context, modelSlug string) (int64, error) {
	var modelID int64
	err := s.db.QueryRowContext(ctx, `SELECT id FROM models WHERE slug = ? COLLATE NOCASE AND archived_at IS NULL`, modelSlug).Scan(&modelID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return modelID, err
}

// resolveWriteTarget resolves an active model and writable dimension in one
// query. For numeric ratings/skips (wantText=false), archived dimensions return
// ErrArchived and text dimensions return ErrTextDimension. For text writes
// (wantText=true), archived dimensions return ErrNotFound so a stale editor
// cannot resurrect text on a retired dimension, and numeric dimensions return
// ErrNumericDimension. Zero-weight dimensions stay writable.
func (s *Store) resolveWriteTarget(ctx context.Context, modelSlug string, dimensionID int64, wantText bool) (int64, error) {
	var modelID int64
	var dimID, joinedModelID sql.NullInt64
	var archived sql.NullString
	var textMode sql.NullBool
	err := s.db.QueryRowContext(ctx, `SELECT m.id, d.id, d.archived_at, d.text_mode, em.model_id
		FROM models m
		LEFT JOIN dimensions d ON d.id = ?
		LEFT JOIN edition_models em ON em.edition_id = d.edition_id AND em.model_id = m.id
		WHERE m.slug = ? COLLATE NOCASE AND m.archived_at IS NULL`, dimensionID, modelSlug).
		Scan(&modelID, &dimID, &archived, &textMode, &joinedModelID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	if !dimID.Valid {
		return 0, ErrNotFound
	}
	if archived.Valid {
		if wantText {
			return 0, ErrNotFound
		}
		return 0, ErrArchived
	}
	if wantText && !textMode.Bool {
		return 0, ErrNumericDimension
	}
	if !wantText && textMode.Bool {
		return 0, ErrTextDimension
	}
	if !joinedModelID.Valid {
		return 0, ErrNotInEdition
	}
	return modelID, nil
}

// resolveRatingTarget wraps resolveWriteTarget for numeric score and skip writes.
func (s *Store) resolveRatingTarget(ctx context.Context, modelSlug string, dimensionID int64) (int64, error) {
	return s.resolveWriteTarget(ctx, modelSlug, dimensionID, false)
}

// ScoreNotesForModelInEdition returns non-empty admin notes for a model within editionID.
func (s *Store) ScoreNotesForModelInEdition(ctx context.Context, modelID, editionID int64) (map[int64]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT sc.dimension_id, sc.note
		FROM scores sc
		JOIN dimensions d ON d.id = sc.dimension_id
		WHERE sc.model_id = ? AND d.edition_id = ? AND sc.note != ''`, modelID, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var dimID int64
		var note string
		if err := rows.Scan(&dimID, &note); err != nil {
			return nil, err
		}
		out[dimID] = note
	}
	return out, rows.Err()
}

// AllScores returns every score joined with its dimension's edition ID, for bulk export.
func (s *Store) AllScores(ctx context.Context) (map[int64][]Score, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT d.edition_id, sc.model_id, sc.dimension_id, sc.value, sc.note, sc.updated_at
		FROM scores sc
		JOIN dimensions d ON d.id = sc.dimension_id
		ORDER BY d.edition_id, sc.model_id, sc.dimension_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]Score{}
	for rows.Next() {
		var editionID int64
		var sc Score
		var updated string
		if err := rows.Scan(&editionID, &sc.ModelID, &sc.DimensionID, &sc.Value, &sc.Note, &updated); err != nil {
			return nil, err
		}
		if sc.UpdatedAt, err = parseStamp(updated); err != nil {
			return nil, err
		}
		out[editionID] = append(out[editionID], sc)
	}
	return out, rows.Err()
}

// UpsertScore writes a rating for an enabled dimension. A nil note keeps the
// stored note on conflict; an explicit note replaces it (including an empty one).
func (s *Store) UpsertScore(ctx context.Context, modelSlug string, dimensionID int64, value float64, note *string) (Score, error) {
	if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 {
		return Score{}, fmt.Errorf("%w: score must be finite and not negative", ErrInvalid)
	}
	value = math.Round(value*10) / 10

	modelID, err := s.resolveRatingTarget(ctx, modelSlug, dimensionID)
	if err != nil {
		return Score{}, err
	}

	now := nowStamp()
	var noteArg any
	if note != nil {
		noteArg = *note
	}
	query := `INSERT INTO scores (model_id, dimension_id, value, note, updated_at)
		VALUES (?, ?, ?, COALESCE(?, ''), ?)
		ON CONFLICT(model_id, dimension_id) DO UPDATE SET
			value = excluded.value,
			note = COALESCE(?, scores.note),
			updated_at = excluded.updated_at
		RETURNING note`
	var storedNote string
	if err := s.db.QueryRowContext(ctx, query, modelID, dimensionID, value, noteArg, now, noteArg).Scan(&storedNote); err != nil {
		if isForeignKey(err) {
			return Score{}, ErrNotFound
		}
		return Score{}, err
	}
	updated, err := parseStamp(now)
	if err != nil {
		return Score{}, err
	}
	return Score{ModelID: modelID, DimensionID: dimensionID, Value: value, Note: storedNote, UpdatedAt: updated}, nil
}

// DeleteScore removes a model's rating for one dimension. A missing rating is
// not an error so retried multi-request saves can converge.
func (s *Store) DeleteScore(ctx context.Context, modelSlug string, dimensionID int64) error {
	modelID, err := s.activeModelID(ctx, modelSlug)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `DELETE FROM scores WHERE model_id = ? AND dimension_id = ?`, modelID, dimensionID)
	return err
}
