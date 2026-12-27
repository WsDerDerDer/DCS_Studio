-- DCS v2.0 Workspace Minimal Migration (Strictly 3 increments)
-- Note: db.rs checks PRAGMA table_info(chapters) before executing the ALTER TABLE below
-- so upgrading existing databases and repeated opens are 100% idempotent.

-- 1. Optional chapter target word count
ALTER TABLE chapters ADD COLUMN target_word_count INTEGER;

-- 2. Daily word count & writing duration stats per project
CREATE TABLE IF NOT EXISTS daily_word_stats (
    project_id        TEXT NOT NULL,
    stat_date         TEXT NOT NULL,
    net_words_delta   INTEGER NOT NULL DEFAULT 0,
    gross_words_added INTEGER NOT NULL DEFAULT 0,
    writing_seconds   INTEGER NOT NULL DEFAULT 0,
    updated_at        INTEGER NOT NULL,
    PRIMARY KEY (project_id, stat_date),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

-- 3. Beat revision snapshots (auto / before AI / manual)
CREATE TABLE IF NOT EXISTS beat_revisions (
    id           TEXT PRIMARY KEY,
    beat_id      TEXT NOT NULL,
    source_kind  TEXT NOT NULL CHECK (source_kind IN ('AUTO_SNAPSHOT','BEFORE_AI','MANUAL')),
    label        TEXT,
    content      TEXT NOT NULL,
    word_count   INTEGER NOT NULL DEFAULT 0,
    content_hash TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    FOREIGN KEY (beat_id) REFERENCES beats(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_beat_revisions_beat_time
    ON beat_revisions(beat_id, created_at DESC);
