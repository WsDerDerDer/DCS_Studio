// =============================================================================
// Rust Wire DTOs (strictly matching src-tauri & crates/novel-core/novel-agent)
// =============================================================================

export type RustProjectStatus = "ACTIVE" | "COMPLETED" | "ARCHIVED" | "TRASHED";
export type RustChapterNodeType = "VOLUME" | "CHAPTER";

export interface WorkspaceProjectRecord {
  id: string;
  title: string;
  description: string;
  genre: string;
  status: RustProjectStatus | string;
  deleted_at: number | null;
  schema_version: number;
  compaction_epoch: number;
  min_supported_hlc: string | null;
  last_applied_hlc: string | null;
  settings_json: string;
  total_word_count: number;
  chapter_count: number;
  created_at: number;
  updated_at: number;
}

export interface WorkspaceChapterRecord {
  id: string;
  project_id: string;
  parent_id: string | null;
  node_type: RustChapterNodeType | string;
  sort_key: string;
  title: string;
  summary: string;
  import_origin: string;
  is_pinned: boolean;
  target_word_count: number | null;
  word_count: number;
  state_hash: string | null;
  deleted_at: number | null;
  updated_hlc: string;
  created_at: number;
  updated_at: number;
}

export interface WorkspaceBeatRecord {
  id: string;
  project_id: string;
  chapter_id: string;
  sort_key: string;
  title: string;
  outline: string;
  content: string;
  content_hash: string;
  word_count: number;
  continuity_mode: string;
  is_flashback: boolean;
  pov_entity_id: string | null;
  location_entity_id: string | null;
  meta_status: string;
  content_status: string;
  review_status: string;
  settlement_status: string;
  dirty_flags: number;
  is_pinned: boolean;
  conflict_state: string;
  source_beat_id: string | null;
  deleted_at: number | null;
  updated_hlc: string;
  created_at: number;
  updated_at: number;
}

export interface BeatDraftRecord {
  beat_id: string;
  draft_content: string;
  draft_hash: string;
  base_beat_hash: string;
  updated_at: number;
}

export interface FtsSearchHit {
  beat_id: string;
  chapter_id: string;
  rank: number;
}

export interface DailyWordStatRecord {
  project_id: string;
  stat_date: string;
  net_words_delta: number;
  gross_words_added: number;
  writing_seconds: number;
  updated_at: number;
}

export type ProviderProtocolFamily =
  | "OPEN_AI_COMPAT"
  | "ANTHROPIC_MESSAGES"
  | "GOOGLE_GEMINI";

export type ModelSlot = "WRITING_PRO" | "LOGIC_FAST" | "UTILITY_LITE";

export interface UsageTelemetry {
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number | null;
}

export interface ModelEndpointConfig {
  protocol: ProviderProtocolFamily;
  base_url: string;
  model_id: string;
  input_usd_per_1m: number;
  output_usd_per_1m: number;
  max_output_tokens: number;
}

export interface ProbeResult {
  cache_key: string;
  supports_json_schema: boolean;
  evidence_faithful: boolean;
  modality_accurate: boolean;
  supports_cache_telemetry: boolean;
  recommended_slots: ModelSlot[];
  usage: UsageTelemetry;
  error_detail: string | null;
}

/** Wire DTO matching `crates/novel-core/src/crud.rs::BeatRecord` (no pov/location fields). */
export type CrudBeatRecord = Omit<
  WorkspaceBeatRecord,
  "pov_entity_id" | "location_entity_id"
> & {
  pov_entity_id?: string | null;
  location_entity_id?: string | null;
};

export interface SplitBeatResult {
  original_beat_id: string;
  left_beat: CrudBeatRecord;
  right_beat: CrudBeatRecord;
}

export interface MergeBeatResult {
  merged_beat: CrudBeatRecord;
  removed_beat_id: string;
  migrated_refs: number;
}

// =============================================================================
// UI Models (adapted cleanly inside src/services/ipc/workspace.ts)
// =============================================================================

export type ProjectStatus = "ongoing" | "completed" | "archived";
export type CoverTone = "paper" | "chalk" | "stone" | "ink";

export interface ProjectSettings {
  pov?: string;
  target_chapter_words?: number;
  cover_tone?: CoverTone;
}

export interface ProjectRecord {
  id: string;
  title: string;
  genre: string;
  summary: string;
  pov: string;
  status: ProjectStatus;
  target_chapter_words: number;
  cover_tone: CoverTone;
  chapter_count: number;
  word_count: number;
  settings_json: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface CreateProjectInput {
  title: string;
  genre?: string;
  summary?: string;
  pov?: string;
  target_chapter_words?: number;
  cover_tone?: CoverTone;
  init_first_chapter?: boolean;
}

export interface UpdateProjectInput {
  id: string;
  title?: string;
  genre?: string;
  summary?: string;
  pov?: string;
  status?: ProjectStatus;
  target_chapter_words?: number;
  cover_tone?: CoverTone;
}

export interface ChapterRecord {
  id: string;
  project_id: string;
  parent_id: string | null;
  node_type: RustChapterNodeType;
  volume_name: string;
  title: string;
  sort_key: string;
  target_word_count: number;
  word_count: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface CreateChapterInput {
  project_id: string;
  volume_name?: string;
  parent_id?: string | null;
  node_type?: RustChapterNodeType;
  title: string;
  sort_key?: string;
  target_word_count?: number;
}

export interface UpdateChapterInput {
  id: string;
  title?: string;
  target_word_count?: number;
}

export type SceneContinuity =
  | "CONTINUE_SCENE"
  | "SOFT_TIME_SKIP"
  | "HARD_CUT"
  | "POV_SWITCH";

export const DEFAULT_SCENE_CONTINUITY: SceneContinuity = "CONTINUE_SCENE";

export const SCENE_CONTINUITY_LABELS: Record<SceneContinuity, string> = {
  CONTINUE_SCENE: "紧接上场",
  SOFT_TIME_SKIP: "时间略过",
  HARD_CUT: "切换场景",
  POV_SWITCH: "切换视角",
};

export interface BeatRecord {
  id: string;
  project_id: string;
  chapter_id: string;
  title: string;
  intent: string;
  content: string;
  content_hash: string;
  word_count: number;
  sort_key: string;
  continuity_mode: SceneContinuity;
  is_flashback: boolean;
  pov_entity_id: string | null;
  location_entity_id: string | null;
  updated_at: number;
  deleted_at: number | null;
}

export interface CreateBeatInput {
  chapter_id: string;
  title?: string;
  intent?: string;
  sort_key?: string;
  continuity_mode?: SceneContinuity;
  is_flashback?: boolean;
}

export interface UpdateBeatMetaInput {
  beat_id: string;
  title?: string;
  intent?: string;
  pov_entity_id?: string | null;
  location_entity_id?: string | null;
  continuity_mode?: SceneContinuity;
  is_flashback?: boolean;
}

export interface ExportProjectOptions {
  projectId: string;
  scopeChapterId?: string | null;
  scopeVolumeId?: string | null;
  format?: "markdown" | "txt";
  includeTitles?: boolean;
  indentParagraphs?: boolean;
  sceneBreak?: string;
}

// =============================================================================
// Phase 2 Wire DTOs (strictly matching Rust crud.rs / workspace_crud.rs)
// =============================================================================

export type EntityType =
  | "CHARACTER"
  | "LOCATION"
  | "FACTION"
  | "ITEM"
  | "SYSTEM"
  | "RULE"
  | "OTHER";

export interface EntityRecord {
  id: string;
  project_id: string;
  entity_type: EntityType | string;
  name: string;
  aliases_json: string;
  summary: string;
  base_attrs_json: string;
  tags_json: string;
  deleted_at: number | null;
  updated_hlc: string;
  created_at: number;
  updated_at: number;
}

export interface UpsertEntityInput {
  id?: string | null;
  project_id: string;
  entity_type: EntityType | string;
  name: string;
  aliases_json?: string | null;
  summary: string;
  base_attrs_json?: string | null;
  tags_json?: string | null;
}

export type ForeshadowingStatus =
  | "OPEN"
  | "HINTED"
  | "RESOLVED"
  | "ABANDONED"
  | "BROKEN"
  | "SUPPRESSED";

export interface ForeshadowingRecord {
  id: string;
  project_id: string;
  title: string;
  description: string;
  planted_chapter_id: string | null;
  planted_beat_id: string | null;
  target_chapter_id: string | null;
  resolved_chapter_id: string | null;
  resolved_beat_id: string | null;
  entity_ids_json: string;
  evidence_beat_id: string | null;
  evidence_start_cp: number | null;
  evidence_end_cp: number | null;
  evidence_hash: string | null;
  status: ForeshadowingStatus | string;
  suppress_reason: string | null;
  priority: number;
  deleted_at: number | null;
  updated_hlc: string;
  created_at: number;
  updated_at: number;
}

export interface UpsertForeshadowingInput {
  id?: string | null;
  project_id: string;
  title: string;
  description: string;
  planted_chapter_id?: string | null;
  planted_beat_id?: string | null;
  target_chapter_id?: string | null;
  resolved_chapter_id?: string | null;
  resolved_beat_id?: string | null;
  entity_ids_json?: string | null;
  status?: ForeshadowingStatus | string | null;
  suppress_reason?: string | null;
  priority?: number | null;
}

// =============================================================================
// Phase 3 Wire DTOs (strictly matching Rust workspace_crud.rs / orchestrator.rs)
// =============================================================================

export type BeatRevisionSourceKind =
  | "BEFORE_AI"
  | "MANUAL"
  | "AUTO_SNAPSHOT";

export interface BeatRevisionRecord {
  id: string;
  beat_id: string;
  source_kind: BeatRevisionSourceKind | string;
  label: string | null;
  content: string;
  word_count: number;
  content_hash: string;
  created_at: number;
}

export interface StreamBatch {
  seq: number;
  text: string;
  is_final: boolean;
}

export type PolishDriftKind =
  | "NUMBER_OR_QUANTIFIER_DRIFT"
  | "REALM_RANK_DRIFT"
  | "ENTITY_NAME_DRIFT";

export interface PolishDriftViolation {
  kind: PolishDriftKind | string;
  missing_from_polished: string[];
  added_in_polished: string[];
}

export interface BeatAssemblyInput {
  style_anchor: string;
  entity_snapshots_text: string;
  continuity_mode: SceneContinuity;
  beat_intent: string;
  next_beat_intent: string | null;
  prev_beat_tail_500: string;
  prev_transition_hook: string | null;
  same_branch_fallback_tail: string | null;
  target_words: number;
  research_context_text?: string | null;
}

export interface BeatWriteOutcome {
  prose: string;
  writer_usage: UsageTelemetry;
  hook_candidate: Record<string, unknown> | null;
  meta_status: "READY" | "FALLBACK_PENDING" | string;
}

export interface ReviewHunkRecord {
  id: string;
  project_id: string;
  beat_id: string;
  base_hash: string;
  start_cp: number;
  end_cp: number;
  old_text_hash: string;
  prefix_ctx: string;
  suffix_ctx: string;
  old_text: string;
  new_text: string;
  guard_flags: string;
  hunk_status: string;
  deleted_at: number | null;
  updated_hlc: string;
  created_at: number;
}

export interface LintIssueRecord {
  id: string;
  project_id: string;
  chapter_id: string | null;
  beat_id: string | null;
  rule_code: string;
  severity: "INFO" | "WARN" | "ERROR" | string;
  message: string;
  evidence_beat_id: string | null;
  evidence_start_cp: number | null;
  evidence_end_cp: number | null;
  evidence_hash: string | null;
  evidence_json: string;
  status: string;
  suppress_reason: string | null;
  detector_kind: string;
  created_at: number;
  updated_at: number;
}

export interface UsageRoleBucket {
  task_role: string;
  call_count: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cost_usd: number;
}

export interface UsageSummary {
  project_id: string;
  days: number;
  total_calls: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cached_tokens: number;
  total_cost_usd: number;
  by_role: UsageRoleBucket[];
}

export interface SavedFileResult {
  saved_path: string;
  bytes: number;
}

// =============================================================================
// Phase 4 / v2.2 Wire DTOs (Research Vault)
// =============================================================================

export type ResearchScope = "GLOBAL" | "BOOK";

export type ResearchSourceKind =
  | "MANUAL"
  | "PASTED"
  | "WEB_FETCH"
  | "AI_DRAFT";

export type ResearchCredibility =
  | "VERIFIED"
  | "UNVERIFIED"
  | "AI_DRAFT"
  | "NOTE";

export type ResearchLinkTargetKind = "CHAPTER" | "BEAT" | "ENTITY";

export type ResearchCategory =
  | "HISTORY"
  | "SCIENCE"
  | "MEDICINE"
  | "MILITARY"
  | "GEOGRAPHY"
  | "CULTURE"
  | "LAW"
  | "SLANG"
  | "OTHER";

export interface ResearchExcerpt {
  quote: string;
  note: string;
}

export interface ResearchNoteRecord {
  id: string;
  project_id: string | null;
  scope: ResearchScope;
  title: string;
  category: ResearchCategory | string;
  tags_json: string;
  summary: string;
  key_points_json: string;
  excerpts_json: string;
  body_md: string;
  source_kind: ResearchSourceKind;
  source_url: string | null;
  source_title: string | null;
  credibility: ResearchCredibility;
  fetched_at: number | null;
  is_starred: boolean;
  deleted_at: number | null;
  updated_hlc: string;
  created_at: number;
  updated_at: number;
  link_count?: number;
}

export interface UpsertResearchNoteInput {
  id?: string | null;
  project_id?: string | null;
  scope: ResearchScope;
  title: string;
  category?: ResearchCategory | string;
  tags_json?: string;
  summary?: string;
  key_points_json?: string;
  excerpts_json?: string;
  body_md?: string;
  source_kind?: ResearchSourceKind;
  source_url?: string | null;
  source_title?: string | null;
  credibility?: ResearchCredibility;
  fetched_at?: number | null;
  is_starred?: boolean;
}

export interface ResearchLinkRecord {
  id: string;
  note_id: string;
  project_id: string;
  target_kind: ResearchLinkTargetKind;
  target_id: string;
  is_pinned: boolean;
  sort_order: number;
  note: string;
  created_at: number;
  updated_at: number;
  target_title?: string | null;
}

export interface LinkedResearchNoteRecord {
  link: ResearchLinkRecord;
  note: ResearchNoteRecord;
  pin_source: string;
}

export interface ResearchSearchHit {
  note: ResearchNoteRecord;
  rank: number;
  match_mode?: "EXACT" | "BROAD" | string;
}

export interface WebExtractResult {
  url: string;
  final_url: string;
  domain: string;
  title: string;
  clean_text: string;
  fetched_at: number;
  truncated: boolean;
}

export interface PublicRefHit {
  title: string;
  snippet: string;
  url: string;
  source_domain: string;
  source_name?: string;
}

export interface OrganizedResearchDraft {
  title: string;
  category: ResearchCategory | string;
  tags: string[];
  summary: string;
  key_points: string[];
  excerpts: ResearchExcerpt[];
  source_kind: ResearchSourceKind;
  source_url: string | null;
  source_title: string | null;
  credibility: ResearchCredibility;
  usage?: UsageTelemetry;
}


