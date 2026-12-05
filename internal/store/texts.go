package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// DimensionText is one model's free-form text for a text dimension.
type DimensionText struct {
	ModelID     int64
	DimensionID int64
	Content     string
	UpdatedAt   time.Time
}

// TextsForModelInEdition returns the stored text of every text dimension for
// modelID within editionID.
func (s *Store) TextsForModelInEdition(ctx context.Context, modelID, editionID int64) (map[int64]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT dt.dimension_id, dt.content
		FROM dimension_texts dt
		JOIN dimensions d ON d.id = dt.dimension_id
		WHERE dt.model_id = ? AND d.edition_id = ?`, modelID, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var dimensionID int64
		var content string
		if err := rows.Scan(&dimensionID, &content); err != nil {
			return nil, err
		}
		out[dimensionID] = content
	}
	return out, rows.Err()
}

// TextsForEdition returns every stored text on dimensions belonging to editionID,
// used by full export.
func (s *Store) TextsForEdition(ctx context.Context, editionID int64) ([]DimensionText, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT dt.model_id, dt.dimension_id, dt.content, dt.updated_at
		FROM dimension_texts dt
		JOIN dimensions d ON d.id = dt.dimension_id
		WHERE d.edition_id = ?
		ORDER BY dt.model_id, dt.dimension_id`, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []DimensionText
	for rows.Next() {
		var text DimensionText
		var updated string
		if err := rows.Scan(&text.ModelID, &text.DimensionID, &text.Content, &updated); err != nil {
			return nil, err
		}
		if text.UpdatedAt, err = parseStamp(updated); err != nil {
			return nil, err
		}
		out = append(out, text)
	}
	return out, rows.Err()
}

// SetDimensionText writes a model's text for a text dimension. Empty content
// removes the record. Archived models, dimensions, numeric dimensions and
// non-participating models are rejected.
func (s *Store) SetDimensionText(ctx context.Context, modelSlug string, dimensionID int64, content string) error {
	var modelID int64
	err := s.db.QueryRowContext(ctx, `SELECT id FROM models WHERE slug = ? COLLATE NOCASE AND archived_at IS NULL`, modelSlug).Scan(&modelID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}

	var editionID int64
	var archived sql.NullString
	var textMode bool
	err = s.db.QueryRowContext(ctx, `SELECT edition_id, archived_at, text_mode FROM dimensions WHERE id = ?`, dimensionID).Scan(&editionID, &archived, &textMode)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	// Archived dimensions are treated as missing by the text endpoint so a
	// stale editor cannot resurrect text on a retired dimension.
	if archived.Valid {
		return ErrNotFound
	}
	if !textMode {
		return ErrNumericDimension
	}
	var joined int
	err = s.db.QueryRowContext(ctx, `SELECT 1 FROM edition_models WHERE edition_id = ? AND model_id = ?`, editionID, modelID).Scan(&joined)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotInEdition
	}
	if err != nil {
		return err
	}

	if content == "" {
		_, err = s.db.ExecContext(ctx, `DELETE FROM dimension_texts WHERE model_id = ? AND dimension_id = ?`, modelID, dimensionID)
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO dimension_texts (model_id, dimension_id, content, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(model_id, dimension_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
		modelID, dimensionID, content, nowStamp())
	return err
}
