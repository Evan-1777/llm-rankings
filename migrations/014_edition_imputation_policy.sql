ALTER TABLE editions ADD COLUMN skip_policy TEXT NOT NULL DEFAULT 'median_pct' CHECK (skip_policy IN ('exclude', 'median_pct', 'mean_pct'));
ALTER TABLE editions ADD COLUMN skip_percent REAL NOT NULL DEFAULT 60 CHECK (skip_percent >= 0 AND skip_percent <= 100);
ALTER TABLE editions ADD COLUMN unrated_policy TEXT NOT NULL DEFAULT 'exclude' CHECK (unrated_policy IN ('exclude', 'median_pct', 'mean_pct'));
ALTER TABLE editions ADD COLUMN unrated_percent REAL NOT NULL DEFAULT 0 CHECK (unrated_percent >= 0 AND unrated_percent <= 100);
