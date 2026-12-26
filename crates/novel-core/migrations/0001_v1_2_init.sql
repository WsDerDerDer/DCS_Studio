-- DCS v1.2 Frozen SQLite Schema (16 Tables + 2 Views + 1 FTS5)
-- Must be executed on every connection open:
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;

-- 1. 工程元信息（严禁存 API Key）
CREATE TABLE IF NOT EXISTS projects (
    id                TEXT PRIMARY KEY,              -- UUIDv7
    title             TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    genre             TEXT NOT NULL DEFAULT '',
    schema_version    INTEGER NOT NULL DEFAULT 1,
    compaction_epoch  INTEGER NOT NULL DEFAULT 1,
    min_supported_hlc TEXT,
    last_applied_hlc  TEXT,
    settings_json     TEXT NOT NULL DEFAULT '{}',
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
);

-- 2. 卷/章表（物理删除冗余四维状态列，状态完全由 v_chapter_status_summary 从 beats 投影）
-- 语义约定：chapters.is_pinned = 1 等效于该章所有子 Beat 隐式 Pin（上游变更统一打 0x10 BLOCKED_BY_PIN）
CREATE TABLE IF NOT EXISTS chapters (
    id                TEXT PRIMARY KEY,              -- UUIDv7
    project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id         TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    node_type         TEXT NOT NULL CHECK (node_type IN ('VOLUME','CHAPTER')),
    sort_key          TEXT NOT NULL,                 -- Fractional Indexing
    title             TEXT NOT NULL,
    summary           TEXT NOT NULL DEFAULT '',
    import_origin     TEXT NOT NULL DEFAULT 'NATIVE'
                      CHECK (import_origin IN ('NATIVE','LEGACY_UNEXTRACTED','LEGACY_EXTRACTED')),
    is_pinned         INTEGER NOT NULL DEFAULT 0,
    state_hash        TEXT,                          -- 完整 64 位 SHA-256
    deleted_at        INTEGER,
    updated_hlc       TEXT NOT NULL,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chapters_proj_sort
    ON chapters(project_id, sort_key) WHERE deleted_at IS NULL;

-- 3. Beat 表（四维状态唯一 SSOT + 细纲与正文最小同步锚点）
CREATE TABLE IF NOT EXISTS beats (
    id                TEXT PRIMARY KEY,              -- UUIDv7
    project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    chapter_id        TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    sort_key          TEXT NOT NULL,                 -- Fractional Indexing
    title             TEXT NOT NULL DEFAULT '',
    outline           TEXT NOT NULL DEFAULT '',
    content           TEXT NOT NULL DEFAULT '',      -- Canonical 规范化正文（NFC + \n，剔除 \u200B/\uFEFF）
    content_hash      TEXT NOT NULL DEFAULT '',      -- 完整 64 位 SHA-256 hex
    word_count        INTEGER NOT NULL DEFAULT 0,    -- CONFLICT_COPY 时强制 0
    continuity_mode   TEXT NOT NULL DEFAULT 'CONTINUE_SCENE'
                      CHECK (continuity_mode IN ('CONTINUE_SCENE','SOFT_TIME_SKIP','HARD_CUT','POV_SWITCH')),
    is_flashback      INTEGER NOT NULL DEFAULT 0,    -- 1 = 回忆/插叙，Layer A 免报生死/时序倒流
    meta_status       TEXT NOT NULL DEFAULT 'READY'
                      CHECK (meta_status IN ('READY','FALLBACK_PENDING','MANUAL')),
    content_status    TEXT NOT NULL DEFAULT 'DRAFT'
                      CHECK (content_status IN ('OUTLINE_ONLY','DRAFT','MANUAL_EDITED','FINALIZED')),
    review_status     TEXT NOT NULL DEFAULT 'NONE'
                      CHECK (review_status IN ('NONE','STREAMING','IN_REVIEW','STALE')),
    settlement_status TEXT NOT NULL DEFAULT 'UNSETTLED'
                      CHECK (settlement_status IN ('UNSETTLED','STAGING','COMMITTED','SKIPPED')),
    dirty_flags       INTEGER NOT NULL DEFAULT 0,    -- 0x01 DIRTY_STATE, 0x02 STALE_REVIEW, 0x04 DIRTY_SUMMARY, 0x08 DIRTY_FTS, 0x10 BLOCKED_BY_PIN, 0x20 TRUNCATED_PENDING
    is_pinned         INTEGER NOT NULL DEFAULT 0,
    conflict_state    TEXT NOT NULL DEFAULT 'NONE'
                      CHECK (conflict_state IN ('NONE','NEEDS_MERGE','CONFLICT_COPY')),
    source_beat_id    TEXT REFERENCES beats(id) ON DELETE SET NULL,
    deleted_at        INTEGER,
    updated_hlc       TEXT NOT NULL,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_beats_chap_sort
    ON beats(chapter_id, sort_key) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_beats_active_dirty
    ON beats(project_id, dirty_flags)
    WHERE deleted_at IS NULL AND conflict_state != 'CONFLICT_COPY' AND dirty_flags > 0;

-- 视图 1：安全读视图（所有 Agent、统计、DAG、FTS 强制查此视图，物理屏蔽软删与 CONFLICT_COPY）
CREATE VIEW IF NOT EXISTS v_active_beats AS
SELECT * FROM beats WHERE deleted_at IS NULL AND conflict_state != 'CONFLICT_COPY';

-- 视图 2：章节状态唯一只读聚合视图（杜绝章/Beat 状态双写脑裂，并透出未决冲突副本数）
CREATE VIEW IF NOT EXISTS v_chapter_status_summary AS
SELECT
    c.id AS chapter_id,
    c.project_id,
    COUNT(b.id) AS active_beat_count,
    COALESCE(SUM(b.word_count), 0) AS total_word_count,
    SUM(CASE WHEN b.dirty_flags > 0 THEN 1 ELSE 0 END) AS dirty_beat_count,
    SUM(CASE WHEN (b.dirty_flags & 16) != 0 THEN 1 ELSE 0 END) AS blocked_by_pin_count,
    SUM(CASE WHEN (b.dirty_flags & 32) != 0 THEN 1 ELSE 0 END) AS truncated_pending_count,
    SUM(CASE WHEN b.review_status IN ('STREAMING','IN_REVIEW') THEN 1 ELSE 0 END) AS reviewing_beat_count,
    SUM(CASE WHEN b.settlement_status = 'STAGING' THEN 1 ELSE 0 END) AS staging_beat_count,
    SUM(CASE WHEN b.settlement_status = 'COMMITTED' THEN 1 ELSE 0 END) AS committed_beat_count,
    (SELECT COUNT(*) FROM beats cb
      WHERE cb.chapter_id = c.id AND cb.deleted_at IS NULL AND cb.conflict_state = 'CONFLICT_COPY') AS conflict_copy_count,
    MAX(b.updated_hlc) AS max_beat_hlc
FROM chapters c
LEFT JOIN v_active_beats b ON b.chapter_id = c.id
WHERE c.deleted_at IS NULL
GROUP BY c.id;

-- 4. 逐 Hunk 审阅暂存表（Unicode 标量半开区间 + 完整 64 位 SHA-256 + 16cp 上下文）
CREATE TABLE IF NOT EXISTS review_hunks (
    id              TEXT PRIMARY KEY,                -- UUIDv7
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    beat_id         TEXT NOT NULL REFERENCES beats(id) ON DELETE CASCADE,
    base_hash       TEXT NOT NULL,                   -- 完整 64 位 SHA-256
    start_cp        INTEGER NOT NULL CHECK (start_cp >= 0),
    end_cp          INTEGER NOT NULL CHECK (end_cp >= start_cp),
    old_text_hash   TEXT NOT NULL,                   -- 完整 64 位 SHA-256(old_text)
    prefix_ctx      TEXT NOT NULL DEFAULT '',        -- 前 16 Unicode code points
    suffix_ctx      TEXT NOT NULL DEFAULT '',        -- 后 16 Unicode code points
    old_text        TEXT NOT NULL,
    new_text        TEXT NOT NULL,
    guard_flags     TEXT NOT NULL DEFAULT '[]',      -- 如 ["FACT_DRIFT_BLOCKED"]
    hunk_status     TEXT NOT NULL DEFAULT 'STAGED'
                    CHECK (hunk_status IN ('STAGED','ACCEPTED','REJECTED','STALE','DISCARDED')),
    deleted_at      INTEGER,
    updated_hlc     TEXT NOT NULL,
    created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rh_beat_status
    ON review_hunks(beat_id, hunk_status) WHERE deleted_at IS NULL;

-- 5. 实体设定表（角色/物品/地点/势力/体系/规则）
CREATE TABLE IF NOT EXISTS entities (
    id              TEXT PRIMARY KEY,                -- UUIDv7
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    entity_type     TEXT NOT NULL CHECK (entity_type IN ('CHARACTER','ITEM','LOCATION','FACTION','SYSTEM','RULE','OTHER')),
    name            TEXT NOT NULL,
    aliases_json    TEXT NOT NULL DEFAULT '[]',
    summary         TEXT NOT NULL DEFAULT '',
    base_attrs_json TEXT NOT NULL DEFAULT '{}',
    tags_json       TEXT NOT NULL DEFAULT '[]',
    deleted_at      INTEGER,
    updated_hlc     TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entities_proj_type
    ON entities(project_id, entity_type) WHERE deleted_at IS NULL;

-- 6. Append-only 状态变更事件账本（叙事全序 event_seq + 幂等键 + [R2A-V12-P1-01] tx_id 覆写审计）
CREATE TABLE IF NOT EXISTS state_events (
    id                  TEXT PRIMARY KEY,            -- UUIDv7
    project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    tx_id               TEXT NOT NULL,               -- 单次逻辑提取/编辑事务组 ID（重试必须复用原 tx_id）
    superseded_by_tx_id TEXT,                        -- 同 Beat 重抽被新 tx_id 取代时的审计指针
    chapter_id          TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    beat_id             TEXT NOT NULL REFERENCES beats(id) ON DELETE CASCADE,
    event_seq           INTEGER NOT NULL,            -- 同 tx_id 下 Beat 内严格单调递增 1,2,3...
    idempotency_key     TEXT NOT NULL UNIQUE,        -- SHA-256(tx_id|beat_id|event_seq|entity_id|field_path|op_kind)
    entity_id           TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    event_type          TEXT NOT NULL,               -- EXPLICIT_DELTA|TIME_SKIP|RESOURCE_EXHAUSTION|LOCATION_CHANGE|ITEM_TRANSFER|MANUAL
    field_path          TEXT NOT NULL,
    op_kind             TEXT NOT NULL CHECK (op_kind IN ('SET','INC','DEC','ADD_SET','REMOVE_SET','DELETE')),
    modality            TEXT NOT NULL DEFAULT 'FACT'
                        CHECK (modality IN ('FACT','DIALOGUE_CLAIM','HYPOTHETICAL','DREAM_OR_ILLUSION','NEGATED')),
    prev_value_json     TEXT,
    new_value_json      TEXT NOT NULL,
    commit_status       TEXT NOT NULL DEFAULT 'PROPOSED'
                        CHECK (commit_status IN ('PROPOSED','STAGING','COMMITTED','REJECTED','SUPERSEDED','INVALIDATED','SKIPPED')),
    confidence          REAL NOT NULL DEFAULT 1.0,
    source_kind         TEXT NOT NULL DEFAULT 'HUMAN'
                        CHECK (source_kind IN ('HUMAN','AI_EXTRACTED','RECOMPUTED','HUMAN_PIN_CUTOFF')),
    reason              TEXT NOT NULL DEFAULT '',
    hlc_ts              TEXT NOT NULL,               -- 仅用于跨端同步仲裁，严禁作剧情序！
    created_at          INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_se_beat_tx_seq
    ON state_events(beat_id, tx_id, event_seq);
CREATE INDEX IF NOT EXISTS idx_se_replay
    ON state_events(project_id, chapter_id, commit_status, modality);

-- 7. 章节级状态快照（Checkpoint）
CREATE TABLE IF NOT EXISTS state_snapshots (
    id              TEXT PRIMARY KEY,                -- UUIDv7
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    chapter_id      TEXT NOT NULL UNIQUE REFERENCES chapters(id) ON DELETE CASCADE,
    snapshot_hash   TEXT NOT NULL,                   -- 完整 64 位 SHA-256
    state_blob_zst  BLOB NOT NULL,
    event_count     INTEGER NOT NULL DEFAULT 0,
    is_pinned       INTEGER NOT NULL DEFAULT 0,
    valid_status    TEXT NOT NULL DEFAULT 'VALID' CHECK (valid_status IN ('VALID','STALE','RECOMPUTING')),
    built_from_hlc  TEXT NOT NULL,
    created_at      INTEGER NOT NULL
);

-- 8. 伏笔账本
CREATE TABLE IF NOT EXISTS foreshadowings (
    id                  TEXT PRIMARY KEY,            -- UUIDv7
    project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title               TEXT NOT NULL,
    description         TEXT NOT NULL DEFAULT '',
    planted_chapter_id  TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    planted_beat_id     TEXT REFERENCES beats(id) ON DELETE SET NULL,
    target_chapter_id   TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    resolved_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    resolved_beat_id    TEXT REFERENCES beats(id) ON DELETE SET NULL,
    entity_ids_json     TEXT NOT NULL DEFAULT '[]',
    evidence_beat_id    TEXT REFERENCES beats(id) ON DELETE SET NULL,
    evidence_start_cp   INTEGER CHECK (evidence_start_cp IS NULL OR evidence_start_cp >= 0),
    evidence_end_cp     INTEGER CHECK (evidence_end_cp IS NULL OR evidence_end_cp >= evidence_start_cp),
    evidence_hash       TEXT,                        -- 完整 64 位 SHA-256
    status              TEXT NOT NULL DEFAULT 'OPEN'
                        CHECK (status IN ('OPEN','HINTED','RESOLVED','ABANDONED','BROKEN','SUPPRESSED')),
    suppress_reason     TEXT,
    priority            INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 5),
    deleted_at          INTEGER,
    updated_hlc         TEXT NOT NULL,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fs_proj_status
    ON foreshadowings(project_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fs_target
    ON foreshadowings(target_chapter_id, status) WHERE deleted_at IS NULL;

-- 9. 剧情时间线（含显式数值坐标供 Layer A 倒流检测）
CREATE TABLE IF NOT EXISTS timeline_events (
    id                   TEXT PRIMARY KEY,           -- UUIDv7
    project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    world_seq            INTEGER,
    day_index            INTEGER,
    story_time_label     TEXT NOT NULL DEFAULT '',
    chapter_id           TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    beat_id              TEXT REFERENCES beats(id) ON DELETE SET NULL,
    location_id          TEXT REFERENCES entities(id) ON DELETE SET NULL,
    participant_ids_json TEXT NOT NULL DEFAULT '[]',
    title                TEXT NOT NULL,
    detail               TEXT NOT NULL DEFAULT '',
    is_flashback         INTEGER NOT NULL DEFAULT 0,
    deleted_at           INTEGER,
    updated_hlc          TEXT NOT NULL,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tl_proj_world
    ON timeline_events(project_id, world_seq, day_index) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tl_beat
    ON timeline_events(beat_id) WHERE deleted_at IS NULL;

-- 10. 影响面依赖图（DAG）
CREATE TABLE IF NOT EXISTS dependency_edges (
    id              TEXT PRIMARY KEY,                -- UUIDv7
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_kind     TEXT NOT NULL CHECK (source_kind IN ('CHAPTER','BEAT','ENTITY','STATE_FIELD','FORESHADOW')),
    source_id       TEXT NOT NULL,
    source_field    TEXT NOT NULL DEFAULT '',
    target_kind     TEXT NOT NULL CHECK (target_kind IN ('CHAPTER','BEAT','FORESHADOW','TIMELINE','LINT')),
    target_id       TEXT NOT NULL,
    edge_kind       TEXT NOT NULL CHECK (edge_kind IN ('READS_STATE','MENTIONS','CONTAINS_EVENT','RESOLVES','REQUIRES')),
    weight          REAL NOT NULL DEFAULT 1.0,
    deleted_at      INTEGER,
    updated_hlc     TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    UNIQUE(source_kind, source_id, source_field, target_kind, target_id, edge_kind)
);
CREATE INDEX IF NOT EXISTS idx_dep_src
    ON dependency_edges(project_id, source_kind, source_id, source_field) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dep_tgt
    ON dependency_edges(project_id, target_kind, target_id) WHERE deleted_at IS NULL;

-- 11. 一致性审阅/监工问题表
CREATE TABLE IF NOT EXISTS lint_issues (
    id                TEXT PRIMARY KEY,              -- UUIDv7
    project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    chapter_id        TEXT REFERENCES chapters(id) ON DELETE CASCADE,
    beat_id           TEXT REFERENCES beats(id) ON DELETE CASCADE,
    rule_code         TEXT NOT NULL,
    severity          TEXT NOT NULL CHECK (severity IN ('INFO','WARN','ERROR')),
    message           TEXT NOT NULL,
    evidence_beat_id  TEXT REFERENCES beats(id) ON DELETE SET NULL,
    evidence_start_cp INTEGER CHECK (evidence_start_cp IS NULL OR evidence_start_cp >= 0),
    evidence_end_cp   INTEGER CHECK (evidence_end_cp IS NULL OR evidence_end_cp >= evidence_start_cp),
    evidence_hash     TEXT,                          -- 完整 64 位 SHA-256
    evidence_json     TEXT NOT NULL DEFAULT '{}',
    status            TEXT NOT NULL DEFAULT 'OPEN'
                      CHECK (status IN ('OPEN','ACCEPTED','IGNORED','FIXED','STALE','RESOLVED_BY_DELETE')),
    suppress_reason   TEXT,
    detector_kind     TEXT NOT NULL CHECK (detector_kind IN ('RULE_ENGINE','LLM_AUDITOR')),
    deleted_at        INTEGER,
    updated_hlc       TEXT NOT NULL,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lint_proj_open
    ON lint_issues(project_id, status, severity) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_lint_beat
    ON lint_issues(beat_id, status) WHERE deleted_at IS NULL;

-- 12. 本地无日志高频崩溃保护草稿表（800ms 停顿写入，严禁写入 sync_ops）
CREATE TABLE IF NOT EXISTS beat_drafts (
    beat_id         TEXT PRIMARY KEY REFERENCES beats(id) ON DELETE CASCADE,
    draft_content   TEXT NOT NULL,
    draft_hash      TEXT NOT NULL,                   -- 完整 64 位 SHA-256
    base_beat_hash  TEXT NOT NULL,
    updated_at      INTEGER NOT NULL
);

-- 13. 外置 zstd 快照 BLOB 表（严禁塞进 sync_ops.payload_json）
CREATE TABLE IF NOT EXISTS snapshot_blobs (
    blob_hash       TEXT PRIMARY KEY,                -- 完整 64 位 SHA-256(明文)
    codec           TEXT NOT NULL CHECK (codec IN ('zstd')),
    raw_bytes       INTEGER NOT NULL,
    compressed_blob BLOB NOT NULL,
    created_at      INTEGER NOT NULL
);

-- 14. 增量同步操作日志（Append-only OpLog，含 schema_ver 前向保护）
CREATE TABLE IF NOT EXISTS sync_ops (
    op_id           TEXT PRIMARY KEY,                -- UUIDv7
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    schema_ver      INTEGER NOT NULL DEFAULT 1,
    hlc_ts          TEXT NOT NULL,
    device_id       TEXT NOT NULL,
    device_seq      INTEGER NOT NULL,
    entity_table    TEXT NOT NULL,
    record_id       TEXT NOT NULL,
    op_type         TEXT NOT NULL,
    payload_json    TEXT NOT NULL,
    base_hlc        TEXT,
    applied_local   INTEGER NOT NULL DEFAULT 1,
    exported_seg    TEXT,
    created_at      INTEGER NOT NULL,
    UNIQUE(device_id, device_seq)
);

-- 15. LLM 调用账本（严格白名单，彻底清除 OUTLINER）
CREATE TABLE IF NOT EXISTS llm_usage_logs (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    chapter_id      TEXT REFERENCES chapters(id) ON DELETE SET NULL,
    beat_id         TEXT REFERENCES beats(id) ON DELETE SET NULL,
    task_role       TEXT NOT NULL CHECK (task_role IN ('WRITER','EXTRACTOR','LINTER','POLISHER','RESEARCHER','HOOK_UTILITY')),
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    input_tokens    INTEGER NOT NULL DEFAULT 0,
    output_tokens   INTEGER NOT NULL DEFAULT 0,
    cached_tokens   INTEGER,                         -- NULL 表示网关未返回 Cache 遥测（绝不误杀）
    cost_usd        REAL NOT NULL DEFAULT 0.0,
    latency_ms      INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL CHECK (status IN ('OK','ERROR','CANCELLED')),
    error_code      TEXT,
    created_at      INTEGER NOT NULL
);

-- 16. 本地运行观测指标聚合表（全本地 SQLite，零遥测外传）
CREATE TABLE IF NOT EXISTS local_telemetry_metrics (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    metric_name     TEXT NOT NULL CHECK (metric_name IN (
                        'meta_parse_fail_rate',
                        'state_false_downgrade_rate',
                        'cache_telemetry_missing_rate',
                        'shadow_accept_all_rate'
                    )),
    numerator       INTEGER NOT NULL DEFAULT 0,
    denominator     INTEGER NOT NULL DEFAULT 0,
    window_date     TEXT NOT NULL,                   -- YYYY-MM-DD
    updated_at      INTEGER NOT NULL,
    UNIQUE(project_id, metric_name, window_date)
);

-- 17. FTS5 中文预分词索引表（Bigram + 实体精确词典注入）
CREATE VIRTUAL TABLE IF NOT EXISTS beats_fts USING fts5(
    beat_id UNINDEXED,
    chapter_id UNINDEXED,
    tokens_text,
    tokenize = 'unicode61 remove_diacritics 0'
);
