package store

import (
	"context"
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

// AllTexts returns every dimension text grouped by edition ID, for bulk export.
func (s *Store) AllTexts(ctx context.Context) (map[int64][]DimensionText, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT d.edition_id, dt.model_id, dt.dimension_id, dt.content, dt.updated_at
		FROM dimension_texts dt
		JOIN dimensions d ON d.id = dt.dimension_id
		ORDER BY d.edition_id, dt.model_id, dt.dimension_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]DimensionText{}
	for rows.Next() {
		var editionID int64
		var text DimensionText
		var updated string
		if err := rows.Scan(&editionID, &text.ModelID, &text.DimensionID, &text.Content, &updated); err != nil {
			return nil, err
		}
		if text.UpdatedAt, err = parseStamp(updated); err != nil {
			return nil, err
		}
		out[editionID] = append(out[editionID], text)
	}
	return out, rows.Err()
}

// removes the record. Archived models, dimensions, numeric dimensions and
// non-participating models are rejected.
func (s *Store) SetDimensionText(ctx context.Context, modelSlug string, dimensionID int64, content string) error {
	modelID, err := s.resolveWriteTarget(ctx, modelSlug, dimensionID, true)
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
