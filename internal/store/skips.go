package store

import (
	"context"
)

// Skip records that a dimension does not apply to a model. The composite score
// imputes the dimension's 60th-percentile value instead of a stored rating.
type Skip struct {
	ModelID     int64
	DimensionID int64
}

// SetSkip marks a dimension as skipped for a model. Repeating it is a no-op.
func (s *Store) SetSkip(ctx context.Context, modelSlug string, dimensionID int64) error {
	modelID, err := s.resolveRatingTarget(ctx, modelSlug, dimensionID)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO score_skips (model_id, dimension_id, created_at)
		VALUES (?, ?, ?)
		ON CONFLICT(model_id, dimension_id) DO NOTHING`, modelID, dimensionID, nowStamp())
	if err != nil && isForeignKey(err) {
		return ErrNotFound
	}
	return err
}

// DeleteSkip clears a model's skip. A missing skip is not an error so retried
// saves can converge.
func (s *Store) DeleteSkip(ctx context.Context, modelSlug string, dimensionID int64) error {
	modelID, err := s.activeModelID(ctx, modelSlug)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `DELETE FROM score_skips WHERE model_id = ? AND dimension_id = ?`, modelID, dimensionID)
	return err
}

// AllSkips returns every skip grouped by edition ID, for bulk export.
func (s *Store) AllSkips(ctx context.Context) (map[int64][]Skip, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT d.edition_id, sk.model_id, sk.dimension_id
		FROM score_skips sk
		JOIN dimensions d ON d.id = sk.dimension_id
		ORDER BY d.edition_id, sk.model_id, sk.dimension_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]Skip{}
	for rows.Next() {
		var editionID int64
		var skip Skip
		if err := rows.Scan(&editionID, &skip.ModelID, &skip.DimensionID); err != nil {
			return nil, err
		}
		out[editionID] = append(out[editionID], skip)
	}
	return out, rows.Err()
}

// SkipsForEdition returns every skip recorded on dimensions belonging to editionID.
func (s *Store) SkipsForEdition(ctx context.Context, editionID int64) ([]Skip, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT sk.model_id, sk.dimension_id
		FROM score_skips sk
		JOIN dimensions d ON d.id = sk.dimension_id
		WHERE d.edition_id = ?
		ORDER BY sk.model_id, sk.dimension_id`, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Skip{}
	for rows.Next() {
		var skip Skip
		if err := rows.Scan(&skip.ModelID, &skip.DimensionID); err != nil {
			return nil, err
		}
		out = append(out, skip)
	}
	return out, rows.Err()
}

// SkipsForModelInEdition returns the skipped dimension ids of one model within editionID.
func (s *Store) SkipsForModelInEdition(ctx context.Context, modelID, editionID int64) ([]int64, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT sk.dimension_id
		FROM score_skips sk
		JOIN dimensions d ON d.id = sk.dimension_id
		WHERE sk.model_id = ? AND d.edition_id = ?
		ORDER BY sk.dimension_id`, modelID, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
