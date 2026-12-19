package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Model is a global model profile. Notes are private to the administrator;
// commentary is public only when CommentaryPublic is set. Visibility within a
// specific edition lives in edition_models.
type Model struct {
	ID               int64
	Slug             string
	Name             string
	Vendor           string
	Notes            string
	ArchivedAt       *time.Time
	Commentary       string
	CommentaryPublic bool
	CommentaryAt     string
	CreatedAt        time.Time
	UpdatedAt        time.Time
}

// ModelSummary adds edition participation counts and stored score totals for
// edition and global management lists. ScoreCount includes archived dimensions;
// ScoredDimensions only counts enabled, positively weighted dimensions the model
// has not skipped in the relevant scope.
type ModelSummary struct {
	Model
	Hidden           bool
	EditionCount     int
	ScoreCount       int
	ScoredDimensions int
}

// modelColumns is the shared SELECT and Scan order for every model read.
const modelColumns = "id, slug, name, vendor, notes, archived_at, commentary, commentary_public, commentary_at, created_at, updated_at"

func applyModelTimestamps(m *Model, archived sql.NullString, created, updated string) error {
	var err error
	if m.ArchivedAt, err = stampOrNil(archived); err != nil {
		return err
	}
	if m.CreatedAt, err = parseStamp(created); err != nil {
		return err
	}
	if m.UpdatedAt, err = parseStamp(updated); err != nil {
		return err
	}
	return nil
}

func scanModel(row rowScanner) (Model, error) {
	var m Model
	var archived sql.NullString
	var created, updated string
	if err := row.Scan(&m.ID, &m.Slug, &m.Name, &m.Vendor, &m.Notes, &archived, &m.Commentary, &m.CommentaryPublic, &m.CommentaryAt, &created, &updated); err != nil {
		return m, err
	}
	if err := applyModelTimestamps(&m, archived, created, updated); err != nil {
		return m, err
	}
	return m, nil
}

// ListRankingModelsForEdition returns the lightweight identity and hidden state
// of unarchived models participating in editionID, avoiding score aggregations.
func (s *Store) ListRankingModelsForEdition(ctx context.Context, editionID int64) ([]ModelSummary, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT m.id, m.slug, m.name, m.vendor, em.hidden
		FROM edition_models em
		JOIN models m ON m.id = em.model_id
		WHERE em.edition_id = ? AND m.archived_at IS NULL
		ORDER BY m.name COLLATE NOCASE, m.slug`, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []ModelSummary
	for rows.Next() {
		var m ModelSummary
		if err := rows.Scan(&m.ID, &m.Slug, &m.Name, &m.Vendor, &m.Hidden); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ListModelsForEdition returns unarchived models participating in editionID ordered
// by name, with per-edition Hidden state and edition-scoped score counts.
func (s *Store) ListModelsForEdition(ctx context.Context, editionID int64) ([]ModelSummary, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT m.id, m.slug, m.name, m.vendor, m.notes, em.hidden, m.archived_at, m.commentary, m.commentary_public, m.commentary_at, m.created_at, m.updated_at,
		COUNT(sc.model_id),
		COUNT(CASE WHEN sc.archived_at IS NULL AND sc.weight > 0
			AND NOT EXISTS (SELECT 1 FROM score_skips sk WHERE sk.model_id = m.id AND sk.dimension_id = sc.dimension_id) THEN 1 END)
		FROM edition_models em
		JOIN models m ON m.id = em.model_id
		LEFT JOIN (
			SELECT s.model_id, s.dimension_id, d.archived_at, d.weight
			FROM scores s
			JOIN dimensions d ON d.id = s.dimension_id
			WHERE d.edition_id = ?
		) sc ON sc.model_id = m.id
		WHERE em.edition_id = ? AND m.archived_at IS NULL
		GROUP BY m.id
		ORDER BY m.name COLLATE NOCASE, m.slug`, editionID, editionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []ModelSummary
	for rows.Next() {
		var m ModelSummary
		var archived sql.NullString
		var created, updated string
		if err := rows.Scan(&m.ID, &m.Slug, &m.Name, &m.Vendor, &m.Notes, &m.Hidden, &archived, &m.Commentary, &m.CommentaryPublic, &m.CommentaryAt, &created, &updated, &m.ScoreCount, &m.ScoredDimensions); err != nil {
			return nil, err
		}
		if err := applyModelTimestamps(&m.Model, archived, created, updated); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ListGlobalModels returns all global models ordered by name with edition participation
// counts and global score counts, optionally including archived models.
func (s *Store) ListGlobalModels(ctx context.Context, includeArchived bool) ([]ModelSummary, error) {
	query := `SELECT m.id, m.slug, m.name, m.vendor, m.notes, m.archived_at, m.commentary, m.commentary_public, m.commentary_at, m.created_at, m.updated_at,
		(SELECT COUNT(*) FROM edition_models em WHERE em.model_id = m.id) AS edition_count,
		(SELECT COUNT(*) FROM scores sc WHERE sc.model_id = m.id) AS score_count
		FROM models m`
	if !includeArchived {
		query += ` WHERE m.archived_at IS NULL`
	}
	query += ` ORDER BY m.name COLLATE NOCASE, m.slug`
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []ModelSummary
	for rows.Next() {
		var m ModelSummary
		var archived sql.NullString
		var created, updated string
		if err := rows.Scan(&m.ID, &m.Slug, &m.Name, &m.Vendor, &m.Notes, &archived, &m.Commentary, &m.CommentaryPublic, &m.CommentaryAt, &created, &updated, &m.EditionCount, &m.ScoreCount); err != nil {
			return nil, err
		}
		if err := applyModelTimestamps(&m.Model, archived, created, updated); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ModelBySlug looks up a model case-insensitively, including archived rows.
func (s *Store) ModelBySlug(ctx context.Context, slug string) (Model, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+modelColumns+` FROM models WHERE slug = ? COLLATE NOCASE`, slug)
	m, err := scanModel(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Model{}, ErrNotFound
	}
	return m, err
}

func (s *Store) modelByID(ctx context.Context, id int64) (Model, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+modelColumns+` FROM models WHERE id = ?`, id)
	m, err := scanModel(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Model{}, ErrNotFound
	}
	return m, err
}

// CreateModel inserts a global model profile and optionally joins it to editionID.
func (s *Store) CreateModel(ctx context.Context, slug, name, vendor, notes string, editionID *int64) (Model, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Model{}, err
	}
	defer tx.Rollback()

	now := nowStamp()
	res, err := tx.ExecContext(ctx, `INSERT INTO models (slug, name, vendor, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
		slug, name, vendor, notes, now, now)
	if err != nil {
		if isUnique(err) {
			return Model{}, ErrConflict
		}
		return Model{}, err
	}
	modelID, err := res.LastInsertId()
	if err != nil {
		return Model{}, err
	}
	if editionID != nil {
		if _, err := tx.ExecContext(ctx, `INSERT INTO edition_models (edition_id, model_id, hidden, created_at, updated_at) VALUES (?, ?, 0, ?, ?)`,
			*editionID, modelID, now, now); err != nil {
			if isForeignKey(err) {
				return Model{}, ErrNotFound
			}
			return Model{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return Model{}, err
	}
	return s.modelByID(ctx, modelID)
}

// ModelUpdate carries every mutable global model field in one write.
type ModelUpdate struct {
	Name             string
	Vendor           string
	Notes            string
	Commentary       string
	CommentaryPublic bool
	CommentaryAt     string
}

// UpdateModel writes every mutable global model field in one statement. Slugs are
// immutable; callers merge partial patches with the current row first.
func (s *Store) UpdateModel(ctx context.Context, id int64, update ModelUpdate) (Model, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE models SET name = ?, vendor = ?, notes = ?, commentary = ?, commentary_public = ?, commentary_at = ?, updated_at = ? WHERE id = ?`,
		update.Name, update.Vendor, update.Notes, update.Commentary, update.CommentaryPublic, update.CommentaryAt, nowStamp(), id)
	if err != nil {
		return Model{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return Model{}, err
	}
	if affected == 0 {
		return Model{}, ErrNotFound
	}
	return s.modelByID(ctx, id)
}

// SetModelArchived archives or restores a model.
func (s *Store) SetModelArchived(ctx context.Context, id int64, archived bool) (Model, error) {
	var archivedAt sql.NullString
	if archived {
		archivedAt = sql.NullString{String: nowStamp(), Valid: true}
	}
	res, err := s.db.ExecContext(ctx, `UPDATE models SET archived_at = ?, updated_at = ? WHERE id = ?`,
		archivedAt, nowStamp(), id)
	if err != nil {
		return Model{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return Model{}, err
	}
	if affected == 0 {
		return Model{}, ErrNotFound
	}
	return s.modelByID(ctx, id)
}

// DeleteModel permanently removes a model and cascades its scores and texts.
func (s *Store) DeleteModel(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM models WHERE id = ?`, id)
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
