// Package store owns the SQLite schema, queries and transaction boundaries.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"sort"
	"strings"
	"time"

	"llmrank/migrations"

	_ "modernc.org/sqlite"
)

// Sentinel errors mapped to HTTP responses by the api package.
var (
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("conflict")
	ErrArchived = errors.New("dimension is archived")
	ErrInvalid  = errors.New("invalid value")
	// ErrTextDimension means a numeric score was sent to a text dimension.
	ErrTextDimension = errors.New("dimension stores text")
	// ErrNumericDimension means text was sent to a numeric dimension.
	ErrNumericDimension = errors.New("dimension stores numeric scores")
	// ErrOrderMismatch means a reorder payload is not the current dimension or edition set.
	ErrOrderMismatch = errors.New("order mismatch")
	// ErrNotInEdition means a model does not participate in the target dimension's edition.
	ErrNotInEdition = errors.New("model is not in edition")
)

const timeLayout = "2006-01-02T15:04:05.000000000Z07:00"

// Store is a handle to the SQLite database.
type Store struct {
	db *sql.DB
}

// Open opens the database, applies pending migrations and returns a store.
func Open(path string) (*Store, error) {
	// ponytail: WAL + NORMAL is crash-safe for a single-process personal VPS;
	// only OS power loss can drop the very last committed transaction.
	dsn := "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=temp_store(MEMORY)&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	// ponytail: one connection keeps SQLite write contention out of the picture;
	// a pool only matters if this personal service ever needs concurrent writers.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	if err := db.Ping(); err != nil {
		db.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	if err := migrate(context.Background(), db); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

// Close closes the underlying database.
func (s *Store) Close() error { return s.db.Close() }

func migrate(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
		version TEXT PRIMARY KEY,
		applied_at TEXT NOT NULL
	)`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		return fmt.Errorf("read migrations: %w", err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".sql") {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)

	var pending []string
	for _, name := range names {
		var applied int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM schema_migrations WHERE version = ?`, name).Scan(&applied); err != nil {
			return fmt.Errorf("check migration %s: %w", name, err)
		}
		if applied == 0 {
			pending = append(pending, name)
		}
	}
	if len(pending) == 0 {
		return nil
	}

	if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
		return fmt.Errorf("disable foreign keys for migration: %w", err)
	}
	defer func() {
		_, _ = db.ExecContext(context.Background(), `PRAGMA foreign_keys = ON`)
	}()

	for _, name := range pending {
		body, err := migrations.FS.ReadFile(name)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", name, err)
		}
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("begin migration %s: %w", name, err)
		}
		if _, err := tx.ExecContext(ctx, string(body)); err != nil {
			tx.Rollback()
			return fmt.Errorf("apply migration %s: %w", name, err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`, name, nowStamp()); err != nil {
			tx.Rollback()
			return fmt.Errorf("record migration %s: %w", name, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %s: %w", name, err)
		}
	}

	if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys = ON`); err != nil {
		return fmt.Errorf("enable foreign keys after migration: %w", err)
	}
	rows, err := db.QueryContext(ctx, `PRAGMA foreign_key_check`)
	if err != nil {
		return fmt.Errorf("check foreign keys after migration: %w", err)
	}
	defer rows.Close()
	if rows.Next() {
		var table, parent string
		var rowid sql.NullInt64
		var fkid int
		if err := rows.Scan(&table, &rowid, &parent, &fkid); err != nil {
			return fmt.Errorf("scan foreign key violation: %w", err)
		}
		return fmt.Errorf("foreign key violation after migration: table=%s rowid=%d parent=%s fkid=%d", table, rowid.Int64, parent, fkid)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate foreign key check: %w", err)
	}
	return nil
}

func nowStamp() string { return time.Now().UTC().Format(timeLayout) }

func parseStamp(raw string) (time.Time, error) {
	return time.Parse(time.RFC3339Nano, raw)
}

func stampOrNil(raw sql.NullString) (*time.Time, error) {
	if !raw.Valid || raw.String == "" {
		return nil, nil
	}
	t, err := parseStamp(raw.String)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func isUnique(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "unique constraint")
}

func isForeignKey(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "foreign key constraint")
}

type rowScanner interface {
	Scan(dest ...any) error
}

// Counts is the small summary used by the bootstrap response.
type Counts struct {
	Models       int
	Dimensions   int
	ScoredModels int
}

// MaxUpdatedAtForEdition returns the newest timestamp across edition metadata,
// edition participants, scores, skips, dimensions and dimension texts for editionID,
// or nil when no timestamps apply.
func (s *Store) MaxUpdatedAtForEdition(ctx context.Context, editionID int64) (*time.Time, error) {
	var raw sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT MAX(updated_at) FROM (
		SELECT updated_at FROM editions WHERE id = ?
		UNION ALL SELECT updated_at FROM edition_models WHERE edition_id = ?
		UNION ALL SELECT m.updated_at FROM models m JOIN edition_models em ON em.model_id = m.id WHERE em.edition_id = ?
		UNION ALL SELECT sc.updated_at FROM scores sc JOIN dimensions d ON d.id = sc.dimension_id WHERE d.edition_id = ?
		UNION ALL SELECT sk.created_at AS updated_at FROM score_skips sk JOIN dimensions d ON d.id = sk.dimension_id WHERE d.edition_id = ?
		UNION ALL SELECT updated_at FROM dimensions WHERE edition_id = ?
		UNION ALL SELECT dt.updated_at FROM dimension_texts dt JOIN dimensions d ON d.id = dt.dimension_id WHERE d.edition_id = ?
	)`, editionID, editionID, editionID, editionID, editionID, editionID, editionID).Scan(&raw)
	if err != nil {
		return nil, err
	}
	return stampOrNil(raw)
}

// CountsForEdition returns visible participating model, enabled-dimension and
// scored-model counts for one edition in a single query.
func (s *Store) CountsForEdition(ctx context.Context, editionID int64) (Counts, error) {
	var c Counts
	err := s.db.QueryRowContext(ctx, `SELECT
		(SELECT COUNT(*)
			FROM edition_models em
			JOIN models m ON m.id = em.model_id
			WHERE em.edition_id = ? AND m.archived_at IS NULL AND em.hidden = 0),
		(SELECT COUNT(*) FROM dimensions WHERE edition_id = ? AND archived_at IS NULL),
		(SELECT COUNT(DISTINCT sc.model_id)
			FROM scores sc
			JOIN dimensions d ON d.id = sc.dimension_id
			JOIN edition_models em ON em.edition_id = d.edition_id AND em.model_id = sc.model_id
			JOIN models m ON m.id = sc.model_id
			WHERE d.edition_id = ? AND d.archived_at IS NULL AND d.weight > 0 AND m.archived_at IS NULL AND em.hidden = 0
				AND NOT EXISTS (SELECT 1 FROM score_skips sk WHERE sk.model_id = sc.model_id AND sk.dimension_id = sc.dimension_id))`,
		editionID, editionID, editionID).Scan(&c.Models, &c.Dimensions, &c.ScoredModels)
	return c, err
}
