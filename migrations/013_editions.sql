CREATE TABLE editions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL COLLATE NOCASE UNIQUE,
    name TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    position INTEGER NOT NULL,
    ranking_notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_editions_single_default ON editions(is_default) WHERE is_default = 1;

INSERT INTO editions (slug, name, published, is_default, position, ranking_notes, created_at, updated_at)
SELECT
    'v1',
    '第 1 期',
    1,
    1,
    1,
    COALESCE((SELECT ranking_notes FROM display_settings WHERE id = 1), ''),
    COALESCE(
        (SELECT MIN(ts) FROM (
            SELECT created_at AS ts FROM dimensions
            UNION ALL SELECT created_at AS ts FROM models
        )),
        strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000000Z'
    ),
    COALESCE(
        (SELECT MAX(ts) FROM (
            SELECT updated_at AS ts FROM dimensions
            UNION ALL SELECT updated_at AS ts FROM models
            UNION ALL SELECT updated_at AS ts FROM scores
            UNION ALL SELECT updated_at AS ts FROM dimension_texts
        )),
        strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000000Z'
    )
WHERE EXISTS (SELECT 1 FROM dimensions)
   OR EXISTS (SELECT 1 FROM models)
   OR EXISTS (SELECT 1 FROM scores)
   OR EXISTS (SELECT 1 FROM display_settings WHERE ranking_notes != '');

CREATE TABLE edition_models (
    edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    model_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (edition_id, model_id)
);

CREATE INDEX idx_edition_models_model_id ON edition_models(model_id);

INSERT INTO edition_models (edition_id, model_id, hidden, created_at, updated_at)
SELECT e.id, m.id, m.hidden, m.created_at, m.updated_at
FROM models m
JOIN editions e ON e.slug = 'v1';

CREATE TABLE _mig_scores AS SELECT model_id, dimension_id, value, note, updated_at FROM scores;
CREATE TABLE _mig_score_skips AS SELECT model_id, dimension_id, created_at FROM score_skips;
CREATE TABLE _mig_dimension_texts AS SELECT model_id, dimension_id, content, updated_at FROM dimension_texts;

DROP TABLE scores;
DROP TABLE score_skips;
DROP TABLE dimension_texts;

ALTER TABLE dimensions RENAME TO _mig_dimensions;

CREATE TABLE dimensions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    weight INTEGER NOT NULL CHECK (weight BETWEEN 0 AND 100),
    text_mode INTEGER NOT NULL DEFAULT 0 CHECK (text_mode IN (0, 1)),
    baseline_max REAL CHECK (baseline_max IS NULL OR baseline_max > 0),
    group_name TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (edition_id, name COLLATE NOCASE)
);

CREATE INDEX idx_dimensions_edition_pos ON dimensions(edition_id, position, id);

INSERT INTO dimensions (id, edition_id, name, description, weight, text_mode, baseline_max, group_name, position, archived_at, created_at, updated_at)
SELECT d.id, e.id, d.name, d.description, d.weight, d.text_mode, d.baseline_max, d.group_name, d.position, d.archived_at, d.created_at, d.updated_at
FROM _mig_dimensions d
JOIN editions e ON e.slug = 'v1';

DROP TABLE _mig_dimensions;

CREATE TABLE scores (
    model_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    dimension_id INTEGER NOT NULL REFERENCES dimensions(id) ON DELETE CASCADE,
    value REAL NOT NULL CHECK (value >= 0),
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (model_id, dimension_id)
);

CREATE INDEX idx_scores_dimension_id ON scores(dimension_id);

INSERT INTO scores (model_id, dimension_id, value, note, updated_at)
SELECT model_id, dimension_id, value, note, updated_at FROM _mig_scores;

DROP TABLE _mig_scores;

CREATE TABLE score_skips (
    model_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    dimension_id INTEGER NOT NULL REFERENCES dimensions(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (model_id, dimension_id)
);

CREATE INDEX idx_score_skips_dimension_id ON score_skips(dimension_id);

INSERT INTO score_skips (model_id, dimension_id, created_at)
SELECT model_id, dimension_id, created_at FROM _mig_score_skips;

DROP TABLE _mig_score_skips;

CREATE TABLE dimension_texts (
    model_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    dimension_id INTEGER NOT NULL REFERENCES dimensions(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (model_id, dimension_id)
);

CREATE INDEX idx_dimension_texts_dimension_id ON dimension_texts(dimension_id);

INSERT INTO dimension_texts (model_id, dimension_id, content, updated_at)
SELECT model_id, dimension_id, content, updated_at FROM _mig_dimension_texts;

DROP TABLE _mig_dimension_texts;
