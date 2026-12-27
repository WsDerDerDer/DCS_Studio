-- DCS v2.2 Research Vault Migration
-- Idempotent: all statements use IF NOT EXISTS; zero destructive ALTERs.

-- 1. 资料卡片主表
-- project_id IS NULL 表示「全书库通用（跨书复用）」；非空表示「绑定当前书籍」。
CREATE TABLE IF NOT EXISTS research_notes (
    id              TEXT PRIMARY KEY,                -- UUIDv7
    project_id      TEXT REFERENCES projects(id) ON DELETE CASCADE,
    scope           TEXT NOT NULL DEFAULT 'BOOK'
                    CHECK (scope IN ('GLOBAL','BOOK')),
    title           TEXT NOT NULL,
    category        TEXT NOT NULL DEFAULT 'OTHER'
                    CHECK (category IN (
                        'HISTORY','SCIENCE','MEDICINE','MILITARY',
                        'GEOGRAPHY','CULTURE','LAW','SLANG','OTHER'
                    )),
    tags_json       TEXT NOT NULL DEFAULT '[]',      -- JSON string array
    summary         TEXT NOT NULL DEFAULT '',        -- 核心要点摘要（≤ 350 字，供卡片预览与 AI 注入）
    key_points_json TEXT NOT NULL DEFAULT '[]',      -- JSON string array: 提炼的结构化要点
    excerpts_json   TEXT NOT NULL DEFAULT '[]',      -- JSON array: [{"quote":"...","note":"..."}]
    body_md         TEXT NOT NULL DEFAULT '',        -- 完整正文/原始摘录 Markdown
    source_kind     TEXT NOT NULL DEFAULT 'MANUAL'
                    CHECK (source_kind IN ('MANUAL','PASTED','WEB_FETCH','AI_DRAFT')),
    source_url      TEXT,                            -- 仅 WEB_FETCH 或手动填写时有值；AI_DRAFT 强制为 NULL
    source_title    TEXT,                            -- 网页 <title> 或来源书名
    credibility     TEXT NOT NULL DEFAULT 'NOTE'
                    CHECK (credibility IN ('VERIFIED','UNVERIFIED','AI_DRAFT','NOTE')),
    fetched_at      INTEGER,                         -- 抓取时间戳（ms）
    is_starred      INTEGER NOT NULL DEFAULT 0,      -- 收藏置顶
    deleted_at      INTEGER,                         -- 软删时间戳（回收站可恢复）
    updated_hlc     TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    -- 作用域与 project_id 一致性约束
    CHECK (
        (scope = 'GLOBAL' AND project_id IS NULL)
        OR (scope = 'BOOK' AND project_id IS NOT NULL)
    ),
    -- 防幻觉硬约束：AI 无源草稿严禁携带 source_url
    CHECK (source_kind != 'AI_DRAFT' OR source_url IS NULL)
);

CREATE INDEX IF NOT EXISTS idx_rn_scope_proj_cat
    ON research_notes(scope, project_id, category, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_rn_starred
    ON research_notes(is_starred DESC, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_rn_deleted
    ON research_notes(deleted_at DESC)
    WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rn_source_url
    ON research_notes(source_url)
    WHERE source_url IS NOT NULL AND deleted_at IS NULL;

-- 2. 资料关联表（关联到章节 / 场景 Beat / 设定集条目，支持钉选到上下文）
CREATE TABLE IF NOT EXISTS research_links (
    id              TEXT PRIMARY KEY,                -- UUIDv7
    note_id         TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    target_kind     TEXT NOT NULL CHECK (target_kind IN ('CHAPTER','BEAT','ENTITY')),
    target_id       TEXT NOT NULL,
    is_pinned       INTEGER NOT NULL DEFAULT 0,      -- 1 = 钉选到该目标（AI 写作优先注入）
    sort_order      INTEGER NOT NULL DEFAULT 0,
    note            TEXT NOT NULL DEFAULT '',        -- 可选关联备注
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE(note_id, target_kind, target_id)
);

CREATE INDEX IF NOT EXISTS idx_rl_target_pin
    ON research_links(project_id, target_kind, target_id, is_pinned DESC, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_rl_note
    ON research_links(note_id);

-- 3. FTS5 中文全文检索虚拟表（复用 novel-core/src/fts.rs 的 Bigram 预分词）
CREATE VIRTUAL TABLE IF NOT EXISTS research_notes_fts USING fts5(
    note_id UNINDEXED,
    scope UNINDEXED,
    project_id UNINDEXED,
    title_tokens,
    meta_tokens,
    body_tokens,
    tokenize = 'unicode61 remove_diacritics 0'
);
