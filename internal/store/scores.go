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

// resolveRatingTarget resolves the writable model and dimension behind a rating
// change: an unknown model or dimension is ErrNotFound, an archived dimension is
// ErrArchived, a text dimension is ErrTextDimension, and a model outside the
// dimension's edition is ErrNotInEdition. Zero-weight dimensions stay writable
// because the stored value is still displayed.
func (s *Store) resolveRatingTarget(ctx context.Context, modelSlug string, dimensionID int64) (int64, error) {
	var modelID int64
	err := s.db.QueryRowContext(ctx, `SELECT id FROM models WHERE slug = ? COLLATE NOCASE AND archived_at IS NULL`, modelSlug).Scan(&modelID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}

	var editionID int64
	var archived sql.NullString
	var textMode bool
	err = s.db.QueryRowContext(ctx, `SELECT edition_id, archived_at, text_mode FROM dimensions WHERE id = ?`, dimensionID).Scan(&editionID, &archived, &textMode)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	if archived.Valid {
		return 0, ErrArchived
	}
	if textMode {
		return 0, ErrTextDimension
	}
	var joined int
	err = s.db.QueryRowContext(ctx, `SELECT 1 FROM edition_models WHERE edition_id = ? AND model_id = ?`, editionID, modelID).Scan(&joined)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotInEdition
	}
	if err != nil {
		return 0, err
	}
	return modelID, nil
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
	var modelID int64
	err := s.db.QueryRowContext(ctx, `SELECT id FROM models WHERE slug = ? COLLATE NOCASE AND archived_at IS NULL`, modelSlug).Scan(&modelID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `DELETE FROM scores WHERE model_id = ? AND dimension_id = ?`, modelID, dimensionID)
	return err
}
